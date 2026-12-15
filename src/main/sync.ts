import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import type { FavoriteItem, HistoryItem, Subscription, SyncResult } from '@shared/types'
import {
  applyLibrary,
  applySubs,
  getLibrary,
  getSettings,
  getSubsRaw,
  setSettings,
  type Library
} from './service'
import { applyPicks, getAllPicks } from './danmaku'

/**
 * 云同步：把「进度 / 收藏 / 订阅 / 弹幕映射」这四样小 JSON
 * 放到一个跟着网盘走的本地文件夹里（百度同步盘、OneDrive、坚果云都行）。
 *
 * 不做谁覆盖谁，一律双向合并：
 *  - 同一个片 / 同一集，取 updatedAt、addedAt 更新的那份
 *  - 删掉的记一条墓碑（tombstones），否则「这台删的会被那台的旧数据复活」
 *  - 订阅按接口地址去重，本机的开关状态优先（开关是人的选择，不该被覆盖）
 *  - 弹幕映射按片名去重，取 at 更新的
 *
 * 目录里的文件名固定，别的设备认的就是这几个名字。
 */

const LIB_FILE = 'library.json'
const SUBS_FILE = 'subs.json'
const PICKS_FILE = 'danmaku-pick.json'
/** 写云目录前先留一份上一次的，网盘冲突时不至于啥都没有 */
const BAK_KEEP = 3

function readJson<T>(file: string): T | null {
  try {
    if (!existsSync(file)) return null
    const raw = readFileSync(file, 'utf8').trim()
    if (!raw) return null
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function backupOnce(file: string): void {
  try {
    if (!existsSync(file)) return
    const stamp = new Date()
    const p = (n: number): string => String(n).padStart(2, '0')
    const tag = `${stamp.getFullYear()}${p(stamp.getMonth() + 1)}${p(stamp.getDate())}-${p(stamp.getHours())}${p(stamp.getMinutes())}`
    copyFileSync(file, `${file}.${tag}.bak`)
  } catch {
    /* 备份失败不影响主流程 */
  }
}

function writeJson(file: string, value: unknown): void {
  backupOnce(file)
  writeFileSync(file, JSON.stringify(value, null, 1), 'utf8')
}

/* ------------------------------------------------------------------ 合并 */

const histKey = (h: HistoryItem): string => `h|${h.siteId}|${h.vodId}|${h.lineIndex}|${h.epIndex}`
const favKey = (f: FavoriteItem): string => `f|${f.siteId}|${f.vodId}`

function mergedTombs(a: Library, b: Library): Record<string, number> {
  const out: Record<string, number> = { ...(a.tombstones ?? {}) }
  for (const [k, v] of Object.entries(b.tombstones ?? {})) {
    if (typeof v !== 'number') continue
    out[k] = Math.max(out[k] ?? 0, v)
  }
  return out
}

export function mergeLibrary(local: Library, remote: Library | null): Library {
  if (!remote) return local
  const tombs = mergedTombs(local, remote)

  const hist = new Map<string, HistoryItem>()
  for (const h of [...(local.history ?? []), ...(remote.history ?? [])]) {
    if (!h || !h.siteId) continue
    const k = histKey(h)
    if ((tombs[k] ?? 0) >= (h.updatedAt ?? 0)) continue
    const old = hist.get(k)
    if (!old || (h.updatedAt ?? 0) > (old.updatedAt ?? 0)) hist.set(k, h)
  }

  const favs = new Map<string, FavoriteItem>()
  for (const f of [...(local.favorites ?? []), ...(remote.favorites ?? [])]) {
    if (!f || !f.siteId) continue
    const k = favKey(f)
    if ((tombs[k] ?? 0) >= (f.addedAt ?? 0)) continue
    const old = favs.get(k)
    if (!old || (f.addedAt ?? 0) > (old.addedAt ?? 0)) favs.set(k, f)
  }

  return {
    ...local,
    tombstones: tombs,
    history: [...hist.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).slice(0, 300),
    favorites: [...favs.values()].sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0))
  }
}

const subKey = (s: Subscription): string => String(s.url ?? '').trim().toLowerCase()

export function mergeSubs(local: Subscription[], remote: Subscription[] | null): Subscription[] {
  if (!remote?.length) return local
  const out = [...local]
  const seen = new Set(out.map(subKey).filter(Boolean))
  for (const s of remote) {
    const k = subKey(s)
    if (!k || seen.has(k)) continue
    // 别把坏数据带进来：没地址的订阅本来也同步不了
    if (!s.url) continue
    seen.add(k)
    out.push(s)
  }
  return out
}

type PickMap = Record<string, { animeId: number; animeTitle: string; at: number }>

export function mergePicks(local: PickMap, remote: PickMap | null): PickMap {
  if (!remote) return local
  const out: PickMap = { ...local }
  for (const [k, v] of Object.entries(remote)) {
    if (!v || typeof v.animeId !== 'number') continue
    const old = out[k]
    if (!old || (v.at ?? 0) > (old.at ?? 0)) out[k] = { ...v, animeTitle: v.animeTitle ?? old?.animeTitle ?? '' }
  }
  return out
}

/* ------------------------------------------------------------------ 同步 */

export function syncDirOf(): string {
  return String(getSettings().syncDir ?? '').trim()
}

/** 同步目录现在长什么样，设置页拿来显示 */
export function syncStatus(): SyncResult & { files?: string[] } {
  const dir = syncDirOf()
  const at = getSettings().syncAt ?? 0
  if (!dir) return { ok: false, at, error: '还没设同步目录' }
  if (!existsSync(dir)) return { ok: false, dir, at, error: '这个目录不存在（网盘没装？）' }
  const files = [LIB_FILE, SUBS_FILE, PICKS_FILE].filter((f) => existsSync(join(dir, f)))
  return { ok: true, dir, at, files }
}

let running = false
let last: SyncResult = { ok: false, error: '还没同步过' }
/** 同步完通知界面刷新片库（主进程 → 渲染层） */
let push: (() => void) | null = null

export function setSyncPush(fn: () => void): void {
  push = fn
}

export function lastSync(): SyncResult {
  return last
}

/**
 * 跑一次双向合并。running 是防抖的：定时器和手动点同时来只跑一次。
 */
export async function syncNow(): Promise<SyncResult> {
  if (running) return last
  const dir = syncDirOf()
  if (!dir) {
    last = { ok: false, error: '还没设同步目录' }
    return last
  }
  running = true
  try {
    mkdirSync(dir, { recursive: true })

    /* 片库 */
    const localLib = getLibrary()
    const remoteLib = readJson<Library>(join(dir, LIB_FILE))
    const lib = mergeLibrary(localLib, remoteLib)
    applyLibrary(lib)
    writeJson(join(dir, LIB_FILE), lib)

    /* 订阅 */
    const localSubs = getSubsRaw()
    const remoteSubs = readJson<Subscription[]>(join(dir, SUBS_FILE))
    const subs = mergeSubs(localSubs, remoteSubs)
    applySubs(subs)
    writeJson(join(dir, SUBS_FILE), subs)

    /* 弹幕库映射（31） */
    const localPicks = getAllPicks()
    const remotePicks = readJson<PickMap>(join(dir, PICKS_FILE))
    const picks = mergePicks(localPicks, remotePicks)
    applyPicks(picks)
    writeJson(join(dir, PICKS_FILE), picks)

    const at = Date.now()
    setSettings({ syncAt: at })

    const pulled =
      Math.max(0, lib.history.length - localLib.history.length) +
      Math.max(0, lib.favorites.length - localLib.favorites.length) +
      Math.max(0, subs.length - localSubs.length) +
      Math.max(0, Object.keys(picks).length - Object.keys(localPicks).length)

    last = { ok: true, dir, at, pulled, pushed: lib.history.length + lib.favorites.length + subs.length }
    tidyBackups(dir)
    try {
      push?.()
    } catch {
      /* 界面没起来也不影响写盘 */
    }
    return last
  } catch (err) {
    last = { ok: false, dir, error: (err as Error).message }
    return last
  } finally {
    running = false
  }
}

/** 设置页「选择目录」：把网盘里那个子文件夹指过来 */
export function setSyncDir(dir: string): SyncResult {
  const next = String(dir ?? '').trim()
  setSettings({ syncDir: next })
  return next ? { ok: true, dir: next } : { ok: false, error: '目录不能为空' }
}

/** 清掉过期的 .bak（只留最近 3 个），免得网盘里堆一堆 */
export function tidyBackups(dir: string): void {
  try {
    const list = readdirSync(dir)
      .filter((n) => n.endsWith('.bak'))
      .map((n) => ({ n, t: statSync(join(dir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
    for (const item of list.slice(BAK_KEEP)) {
      try {
        unlinkSync(join(dir, item.n))
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}