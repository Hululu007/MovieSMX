/**
 * 弹幕：对接本机的弹幕聚合服务（默认 127.0.0.1:9321，兼容 DanDanPlay 那套 v2 接口）。
 * 主进程里抓，渲染进程只负责画，省得踩跨域。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DanmakuHit, DanmakuItem, DanmakuResult, DanmakuSourceStat } from '@shared/types'
import { dataDir } from './store'
import { getSettings } from './service'

export type { DanmakuItem, DanmakuResult, DanmakuSourceStat }

/** 多弹幕源：最多 8 个地址，按设置里的优先顺序依次尝试 */
const MAX_BASES = 8
let lastGood = ''

function normalizeBase(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/\/+$/, '')
}

export function danmakuBases(): string[] {
  const envBase = normalizeBase(process.env['SMX_DANMAKU_BASE'] ?? '')
  const fromSet = (getSettings().danmakuBases ?? []).map(normalizeBase).filter(Boolean)
  const all = [envBase, ...fromSet].filter(Boolean)
  const uniq: string[] = []
  for (const b of all) {
    if (!/^https?:\/\//i.test(b)) continue
    if (uniq.includes(b)) continue
    uniq.push(b)
    if (uniq.length >= MAX_BASES) break
  }
  return uniq.length ? uniq : ['http://127.0.0.1:9321']
}

/** 给数据源健康检查用：当前配置的弹幕节点和上一次成功的节点 */
export function danmakuState(): { bases: string[]; lastGood: string } {
  return { bases: danmakuBases(), lastGood }
}

/**
 * 多源合并时服务端要挨个去各平台把这一集的弹幕都拉一遍再合，
 * 冷缓存第一次经常要 40 秒上下，超时给足；命中缓存就几百毫秒。
 */
const TIMEOUT = 70000
/** 不是最后一个源时的单源超时：连不上就快点换下一个，别在死地址上干等 */
const HOP_TIMEOUT = 8000

async function getJsonOnce<T>(base: string, path: string, timeoutMs: number): Promise<T> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(`${base}${path}`, {
      signal: ctl.signal,
      headers: { Accept: 'application/json' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(timer)
  }
}

/** 挨个弹幕源问，谁先给出合法 JSON 就用谁；上次成功的源排最前面 */
async function getJson<T>(path: string): Promise<T> {
  const all = danmakuBases()
  const ordered = lastGood && all.includes(lastGood) ? [lastGood, ...all.filter((b) => b !== lastGood)] : all
  let lastErr: unknown = null
  for (let i = 0; i < ordered.length; i++) {
    const base = ordered[i] as string
    const timeout = i === ordered.length - 1 ? TIMEOUT : HOP_TIMEOUT
    try {
      const data = await getJsonOnce<T>(base, path, timeout)
      lastGood = base
      return data
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('所有弹幕源都没响应')
}

/** 「迷宫饭(2023)【日番】from bilibili」→「迷宫饭」 */
function normalTitle(raw: string): string {
  return raw
    .replace(/from\s+\S+$/i, '')
    .replace(/[（(][^)）]*[)）]/g, '')
    .replace(/【[^】]*】/g, '')
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’]/g, '')
    .toLowerCase()
    .trim()
}

interface AnimeHit {
  animeId: number
  animeTitle: string
  typeDescription?: string
  episodeCount?: number
  source?: string
}

interface EpisodeHit {
  episodeId: number
  episodeTitle?: string
  episodeNumber?: string
}

interface CommentRaw {
  p?: string
  m?: string
  t?: number
}

function toHex(color: string | undefined): string {
  const n = Number(color ?? 16777215)
  if (!Number.isFinite(n) || n === 16777215) return ''
  return `#${n.toString(16).padStart(6, '0')}`
}

/** 把 p 字段（time,mode,color,[source]）拆开 */
function toItem(raw: CommentRaw): DanmakuItem | null {
  const text = (raw.m ?? '').trim()
  if (!text) return null
  const parts = (raw.p ?? '').split(',')
  const time = Number(raw.t ?? parts[0] ?? 0)
  if (!Number.isFinite(time) || time < 0) return null
  const mode = Number(parts[1] ?? 1) || 1
  // 第 4 段是来源标记，合并弹幕会出现 [tencent＆youku] 这种，取主源
  const src = (parts[3] ?? '')
    .replace(/[[\]]/g, '')
    .split(/[&＆]/)[0]
    .trim()
  return { time, text, color: toHex(parts[2]), mode, ...(src ? { src } : {}) }
}

/**
 * 一集弹幕少于这个数就算「太冷清」，去别的平台把同集弹幕捞来补上。
 * 超过这个数已经足够热闹，再合并只是多等几十秒、还容易错位。
 */
const LOW_DANMAKU = 1500

/** 源字段 → 界面上给人看的名字 */
const SRC_CN: Record<string, string> = {
  tencent: '腾讯',
  qq: '腾讯',
  youku: '优酷',
  iqiyi: '爱奇艺',
  qiyi: '爱奇艺',
  bilibili: 'B站',
  bilibili1: 'B站',
  dandan: '弹弹play',
  sohu: '搜狐',
  imgo: '芒果',
  migo: '咪咕',
  renren: '人人',
  hanjutv: '韩剧TV',
  bahamut: '巴哈',
  animeko: 'Ani',
  hongguo: '红果',
  aiyifan: '爱壹帆',
  xigua: '西瓜',
  maiduidui: '埋堆堆',
  leshi: '乐视',
  kan360: '360'
}

function srcName(key: string): string {
  return SRC_CN[key] ?? key
}

/** 从「【qiyi】 复仇者联盟4」这种集标题里抠出源字段 */
function epSource(epTitle?: string): string {
  const m = /【([^】]+)】/.exec(epTitle ?? '')
  return m ? m[1].split(/[&＆]/)[0].trim() : 'unknown'
}

/** 一份弹幕里各源各多少条 */
function statOf(list: DanmakuItem[]): DanmakuSourceStat[] {
  const m = new Map<string, number>()
  for (const c of list) {
    const k = c.src ?? 'unknown'
    m.set(k, (m.get(k) ?? 0) + 1)
  }
  return [...m.entries()]
    .map(([key, count]) => ({ key, name: srcName(key), count }))
    .sort((a, b) => b.count - a.count)
}

/** 弹幕时间轴总长：最后一条的时间，用来判断两个源的版本长短是否一致 */
function spanOf(list: DanmakuItem[]): number {
  let max = 0
  for (const c of list) if (c.time > max) max = c.time
  return max
}

/**
 * 把多个源的弹幕并成一份。
 * 不同平台同一部片的版本长短常常差几十秒（片头/片尾/花絮），直接叠会整体错位，
 * 所以副源按「主源时长 / 副源时长」的比例缩放时间轴再合并，近似对齐。
 * 同一句话在多个平台都有的，按「时间(0.1s 精度) + 文字」去重。
 */
function mergeLists(
  base: DanmakuItem[],
  extras: { name: string; list: DanmakuItem[] }[]
): { list: DanmakuItem[]; sources: DanmakuSourceStat[] } {
  const baseSpan = spanOf(base)
  const seen = new Set<string>()
  const out: DanmakuItem[] = []
  const stat = new Map<string, number>()

  const push = (item: DanmakuItem, scale: number): void => {
    const t = Math.max(0, item.time * scale)
    const key = `${Math.round(t * 10)}|${item.text}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ ...item, time: t })
    const k = item.src ?? 'unknown'
    stat.set(k, (stat.get(k) ?? 0) + 1)
  }

  for (const item of base) push(item, 1)

  for (const ex of extras) {
    const span = spanOf(ex.list)
    // 差 2% 以内当作同一版本，不缩放；差的多了就按比例对齐
    const scale = baseSpan > 60 && span > 60 ? baseSpan / span : 1
    for (const item of ex.list) push(item, scale)
  }

  out.sort((a, b) => a.time - b.time)
  const sources: DanmakuSourceStat[] = [...stat.entries()]
    .map(([key, count]) => ({ key, name: srcName(key), count }))
    .sort((a, b) => b.count - a.count)
  return { list: out, sources }
}

/** 一部片第几集：优先从「第3集 / HD中字 / 正片」这种标签里抠数字，抠不到就按索引 */
function episodeNo(epLabel: string, epIndex: number): number {
  return Number(/(\d+)/.exec(epLabel)?.[1] ?? epIndex + 1) || epIndex + 1
}

/** 拉某一集的弹幕并按时间排好 */
async function loadComments(episodeId: number): Promise<DanmakuItem[]> {
  const data = await getJson<{ comments?: CommentRaw[] }>(
    `/api/v2/comment/${episodeId}?withRelated=true&chConvert=1`
  )
  return (data.comments ?? [])
    .map(toItem)
    .filter((c): c is DanmakuItem => Boolean(c))
    .sort((a, b) => a.time - b.time)
}

/* ------------------------------------------------------------ 手动指定 */

const cache = new Map<string, { at: number; result: DanmakuResult }>()

/**
 * 用户自己挑过的条目：片名 → 弹幕库的 animeId。
 * 片名有错别字、或者国配/港译对不上时，自动匹配基本没救，
 * 让他自己搜一次、选一次，之后这部片就一直用这个条目，不用每次再点。
 */
interface Pick {
  animeId: number
  animeTitle: string
  at: number
}

const pickCache = new Map<string, Pick>()
let pickLoaded = false

function pickFile(): string {
  return join(dataDir(), 'danmaku-pick.json')
}

function loadPicks(): void {
  if (pickLoaded) return
  pickLoaded = true
  try {
    const raw = readFileSync(pickFile(), 'utf8')
    const obj = JSON.parse(raw) as Record<string, Pick>
    for (const [k, v] of Object.entries(obj ?? {})) {
      if (v && typeof v.animeId === 'number') pickCache.set(k, v)
    }
  } catch {
    /* 还没挑过就没有这个文件 */
  }
}

function savePick(key: string, animeId: number, animeTitle: string): void {
  pickCache.set(key, { animeId, animeTitle, at: Date.now() })
  try {
    mkdirSync(dataDir(), { recursive: true })
    const obj: Record<string, Pick> = {}
    for (const [k, v] of pickCache) obj[k] = v
    writeFileSync(pickFile(), JSON.stringify(obj, null, 1), 'utf8')
  } catch {
    /* 写不进去也不影响这次播放 */
  }
}

/** 弹幕库同步（31）用：把用户挑过的映射整份交出去 */
export function getAllPicks(): Record<string, Pick> {
  loadPicks()
  const out: Record<string, Pick> = {}
  for (const [k, v] of pickCache) out[k] = v
  return out
}

/** 云同步合并回来的映射整份写回来，同时落盘 */
export function applyPicks(map: Record<string, Pick>): number {
  loadPicks()
  let added = 0
  for (const [k, v] of Object.entries(map ?? {})) {
    if (!k || !v || typeof v.animeId !== 'number') continue
    const old = pickCache.get(k)
    if (!old) added += 1
    if (!old || (v.at ?? 0) > (old.at ?? 0)) pickCache.set(k, v)
  }
  try {
    mkdirSync(dataDir(), { recursive: true })
    const obj: Record<string, Pick> = {}
    for (const [k, v] of pickCache) obj[k] = v
    writeFileSync(pickFile(), JSON.stringify(obj, null, 1), 'utf8')
  } catch {
    /* 写不进去也不影响这次播放 */
  }
  return added
}

/** 撤销手动指定：这部片回到自动匹配 */
export function forgetPick(name: string): boolean {
  loadPicks()
  const key = normalTitle(name)
  const had = pickCache.delete(key)
  if (!had) return false
  try {
    const obj: Record<string, Pick> = {}
    for (const [k, v] of pickCache) obj[k] = v
    writeFileSync(pickFile(), JSON.stringify(obj, null, 1), 'utf8')
  } catch {
    /* 删不掉文件也不要紧，内存里已经放掉了 */
  }
  // 顺手把这部片的缓存结果清掉，下次重新按片名自动匹配
  for (const k of [...cache.keys()]) {
    if (k.startsWith(`${key}|`)) cache.delete(k)
  }
  return true
}

/** 手动搜索：把候选列表原样交给界面挑 */
export async function searchDanmaku(keyword: string): Promise<DanmakuHit[]> {
  const kw = keyword.trim()
  if (!kw) return []
  const r = await getJson<{ animes?: AnimeHit[] }>(
    `/api/v2/search/anime?keyword=${encodeURIComponent(kw)}`
  )
  return (r.animes ?? []).map((a) => ({
    animeId: a.animeId,
    animeTitle: a.animeTitle,
    typeDescription: a.typeDescription,
    episodeCount: a.episodeCount,
    source: a.source
  }))
}

/** 从指定条目取某一集的弹幕（手动挑完、以及之后自动复用都走这里） */
export async function fetchDanmakuFrom(
  animeId: number,
  epLabel: string,
  epIndex: number,
  remember?: { name: string; animeTitle: string }
): Promise<DanmakuResult> {
  const epNo = episodeNo(epLabel, epIndex)
  try {
    const detail = await getJson<{ bangumi?: { animeTitle?: string; episodes?: EpisodeHit[] } }>(
      `/api/v2/bangumi/${animeId}`
    )
    const eps = detail.bangumi?.episodes ?? []
    if (!eps.length) return { ok: false, count: 0, comments: [], error: '这个条目下面没有剧集' }

    // 先按集号对上，对不上就按顺序取，最后兜第一集
    const ep =
      eps.find((e) => Number(e.episodeNumber) === epNo) ??
      eps[Math.min(epIndex, eps.length - 1)] ??
      (eps[0] as EpisodeHit)

    const list = await loadComments(ep.episodeId)
    if (!list.length) {
      return { ok: false, count: 0, comments: [], error: `这个条目的第 ${epNo} 集还没有弹幕` }
    }

    if (remember?.name) {
      savePick(normalTitle(remember.name), animeId, remember.animeTitle)
    }
    const result: DanmakuResult = {
      ok: true,
      count: list.length,
      comments: list,
      episodeTitle: ep.episodeTitle,
      animeTitle: detail.bangumi?.animeTitle ?? remember?.animeTitle,
      sources: statOf(list),
      ...(remember?.name ? { picked: remember.animeTitle } : {})
    }
    // 同一部片的自动匹配也直接命中，省掉一次搜索
    cache.set(`${normalTitle(remember?.name ?? '')}|${epNo}`, { at: Date.now(), result })
    return result
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹幕服务没响应：${(err as Error).message}` }
  }
}

export async function fetchDanmaku(
  name: string,
  epLabel: string,
  epIndex: number,
  mergeOn = true
): Promise<DanmakuResult> {
  const title = name.trim()
  if (!title) return { ok: false, count: 0, comments: [], error: '没有片名，找不到弹幕' }
  const epNo = episodeNo(epLabel, epIndex)
  const key = `${normalTitle(title)}|${epNo}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < 20 * 60_000) return hit.result

  // 用户手动指定过的，直接用他挑的那个条目
  loadPicks()
  const picked = pickCache.get(normalTitle(title))
  if (picked) {
    const fromPick = await fetchDanmakuFrom(picked.animeId, epLabel, epIndex)
    // 告诉界面这条是手动指定的，好让弹窗里能撤销
    if (fromPick.ok) return { ...fromPick, picked: picked.animeTitle }
    /* 挑过的条目这集没弹幕，退回自动匹配再试一次 */
  }

  try {
    const search = await getJson<{ animes?: AnimeHit[] }>(
      `/api/v2/search/anime?keyword=${encodeURIComponent(title)}`
    )
    const target = normalTitle(title)
    const list = search.animes ?? []
    const best =
      list.find((a) => normalTitle(a.animeTitle) === target) ??
      list.find((a) => normalTitle(a.animeTitle).includes(target) || target.includes(normalTitle(a.animeTitle))) ??
      list[0]
    if (!best) return { ok: false, count: 0, comments: [], error: '弹幕库里没有这部' }

    const eps = await getJson<{ animes?: (AnimeHit & { episodes?: EpisodeHit[] })[] }>(
      `/api/v2/search/episodes?anime=${encodeURIComponent(normalTitle(best.animeTitle))}&episode=${epNo}`
    )
    /*
     * 这个接口按片名搜「第几集」，同名不同片会一起回来（美国队长 会带出 2/3/4 和动画版）。
     * 不筛就会把续集、动画版的弹幕并进来 —— 时间轴完全对不上，看着像满屏乱码。
     * 所以只认「去掉修饰后片名一致 + 类型一致」的，筛完一个不剩再退回原始候选。
     */
    const targetName = normalTitle(best.animeTitle)
    const targetType = best.typeDescription ?? ''
    const allAnimes = eps.animes ?? []
    const matchedAnimes = allAnimes.filter(
      (a) =>
        normalTitle(a.animeTitle) === targetName &&
        (!targetType || a.animeTitle.includes(`【${targetType}】`))
    )
    const candidates = (matchedAnimes.length ? matchedAnimes : allAnimes).flatMap(
      (a) => a.episodes ?? []
    )
    if (!candidates.length) return { ok: false, count: 0, comments: [], error: `没找到第 ${epNo} 集的弹幕` }

    /*
     * 弹幕库里同名条目经常有好几个（真人版/电影版/续集/不同字幕组），
     * 搜索接口给的第一个不一定是这部的这一集 —— 罗小黑战记就被匹到
     * 《罗小黑战记2》。所以几个候选一起问，谁先拿到弹幕就用谁，不再傻等。
     *
     * 合并多源生效时，弹幕服务会先给出一个 episodeTitle 里带「【qq&youku&…】」的
     * 合并集，这一集本身就含多个平台的弹幕，直接用它、不再叠加别的单源条目；
     * 没有合并集就自己把时长接近的几个源合起来。
     */
    const pool = candidates.slice(0, 5)
    const lists = await Promise.all(
      pool.map((ep) => loadComments(ep.episodeId).catch((): DanmakuItem[] => []))
    )
    const filled = pool
      .map((ep, i) => ({ ep, list: lists[i] ?? [] }))
      .filter((x) => x.list.length > 0)

    if (!filled.length) {
      return { ok: false, count: 0, comments: [], error: `弹幕库里第 ${epNo} 集还没有人发弹幕` }
    }

    // 条数最多的那个当主源；带 & 标记的合并集一定是最多的，优先认它
    filled.sort((a, b) => b.list.length - a.list.length)
    const mergedEp = filled.find((x) => /[&＆]/.test(x.ep.episodeTitle ?? ''))
    const base = mergedEp ?? filled[0]
    /*
     * 只有这一集弹幕偏少时才去别的平台补源。
     * 单纯一部片单源就有上万条的时候再合，除了等更久、时间轴更容易错位，没别的好处。
     */
    const extras =
      mergeOn && !mergedEp && base.list.length < LOW_DANMAKU
        ? filled.filter((x) => x !== base).slice(0, 2)
        : []

    const { list: mergedList, sources } = mergeLists(
      base.list,
      extras.map((x) => ({ name: epSource(x.ep.episodeTitle), list: x.list }))
    )

    const result: DanmakuResult = {
      ok: true,
      count: mergedList.length,
      comments: mergedList,
      episodeTitle: base.ep.episodeTitle,
      animeTitle: best.animeTitle,
      sources
    }
    cache.set(key, { at: Date.now(), result })
    return result
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹幕服务没响应：${(err as Error).message}` }
  }
}
