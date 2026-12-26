import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import type { FollowItem, FollowSyncResult, FollowSyncStatus, HistoryItem, Subscription } from '@shared/types'
import { dataDir } from './store'
import {
  applyFollowSyncState,
  applyLibrary,
  applySubSyncState,
  followKeyOf,
  getFollowTombs,
  getFollowsRaw,
  getLibrary,
  getSettings,
  getSubsRaw,
  getSubTombs,
  setSettings,
  subUrlKey,
  type Library
} from './service'

/**
 * 追剧 / 进度 / 订阅源跨设备同步：
 * 手机 / 平板 / PC 都填同一个「同步服务地址 + 同步码」，
 * 每次上传本地列表 + 删除墓碑，服务端返回合并后的全量结果。
 *
 * 不在本机直接删掉别人的记录：删除靠墓碑（follow-tombs.json / library.tombstones / sub-tombs.json），
 * 否则 A 端删了，B 端的旧列表下一次同步又会被加回来。
 */

const TOMB_TTL = 90 * 24 * 60 * 60 * 1000
let running: Promise<FollowSyncResult> | null = null
let applyingRemote = false
let dirty = false
let changeTimer: NodeJS.Timeout | null = null
let lastAttempt = 0

let deviceIdCache = ''
function deviceId(): string {
  if (deviceIdCache) return deviceIdCache
  try {
    const file = join(dataDir(), 'follow-device-id.txt')
    if (existsSync(file)) {
      const v = readFileSync(file, 'utf8').trim()
      if (v) {
        deviceIdCache = v
        return v
      }
    }
    const next = randomUUID()
    writeFileSync(file, next, 'utf8')
    deviceIdCache = next
    return next
  } catch {
    deviceIdCache = randomUUID()
    return deviceIdCache
  }
}

function endpointOf(rawUrl: string): string {
  const base = rawUrl.trim().replace(/\/+$/, '')
  if (!base) return ''
  if (base.endsWith('/api/follow/sync')) return base
  return `${base}/api/follow/sync`
}

function mergeFollows(
  localItems: FollowItem[],
  localTombs: Record<string, number>,
  remoteItems: FollowItem[],
  remoteTombs: Record<string, number>,
  now: number
): { items: FollowItem[]; tombs: Record<string, number> } {
  const tombs: Record<string, number> = {}
  const addTombs = (src: Record<string, number>): void => {
    for (const [k, v] of Object.entries(src || {})) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue
      if (v <= now - TOMB_TTL) continue
      tombs[k] = Math.max(tombs[k] || 0, v)
    }
  }
  addTombs(localTombs)
  addTombs(remoteTombs)

  const map = new Map<string, FollowItem>()
  for (const item of [...localItems, ...remoteItems]) {
    if (!item || !item.siteId || !item.vodId) continue
    const k = followKeyOf(item.siteId, item.vodId)
    if ((tombs[k] || 0) >= (item.updatedAt || 0)) continue
    const old = map.get(k)
    if (!old || (item.updatedAt || 0) >= (old.updatedAt || 0)) map.set(k, item)
  }

  for (const [k, item] of map) {
    const tombAt = tombs[k] || 0
    if (tombAt >= (item.updatedAt || 0)) map.delete(k)
    else if (tombAt) delete tombs[k]
  }

  return {
    items: [...map.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)),
    tombs
  }
}

const histKey = (h: HistoryItem): string =>
  `h|${h.siteId}|${h.vodId}|${h.lineIndex}|${h.epIndex}`

function mergeHistory(
  local: Library,
  remoteHistory: HistoryItem[],
  remoteTombs: Record<string, number>,
  now: number
): Pick<Library, 'history' | 'tombstones'> {
  const tombs: Record<string, number> = { ...(local.tombstones ?? {}) }
  for (const [k, v] of Object.entries(remoteTombs || {})) {
    if (!k.startsWith('h|') || typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue
    if (v <= now - TOMB_TTL) continue
    tombs[k] = Math.max(tombs[k] || 0, v)
  }
  const map = new Map<string, HistoryItem>()
  for (const item of [...(local.history ?? []), ...(remoteHistory ?? [])]) {
    if (!item || !item.siteId || !item.vodId) continue
    const k = histKey(item)
    if ((tombs[k] || 0) >= (item.updatedAt || 0)) continue
    const old = map.get(k)
    if (!old || (item.updatedAt || 0) > (old.updatedAt || 0)) map.set(k, item)
  }
  for (const [k, item] of map) {
    const tombAt = tombs[k] || 0
    if (tombAt >= (item.updatedAt || 0)) map.delete(k)
    else if (tombAt) delete tombs[k]
  }
  return {
    history: [...map.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 300),
    tombstones: tombs
  }
}

const SUB_TOMB_TTL = 90 * 24 * 60 * 60 * 1000
/** 只有 http(s) 订阅地址才参与跨设备同步：本机文件路径（预置 JSON 等）和内置源各端自己维护 */
const isSyncedSubUrl = (url?: string): boolean => /^https?:\/\//i.test(String(url ?? '').trim())

function mergeSubs(
  localSubs: Subscription[],
  localTombs: Record<string, number>,
  remoteSubs: Subscription[],
  remoteTombs: Record<string, number>,
  now: number
): { subs: Subscription[]; tombs: Record<string, number> } {
  const tombs: Record<string, number> = {}
  const addTombs = (src: Record<string, number>): void => {
    for (const [k, v] of Object.entries(src || {})) {
      if (!k.startsWith('s|')) continue
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue
      if (v <= now - SUB_TOMB_TTL) continue
      tombs[k] = Math.max(tombs[k] || 0, v)
    }
  }
  addTombs(localTombs)
  addTombs(remoteTombs)

  // 空 URL（内置源）、本地文件路径和隐私空间隐藏订阅只在本地维护，不参与跨设备同步
  const untouched = localSubs.filter((s) => !s || !isSyncedSubUrl(s.url) || s.hidden === true)
  const map = new Map<string, Subscription>()
  for (const s of localSubs) {
    if (!s || !isSyncedSubUrl(s.url) || s.hidden === true) continue
    map.set(subUrlKey(s.url), s)
  }
  for (const s of remoteSubs) {
    if (!s || !isSyncedSubUrl(s.url) || s.hidden === true) continue
    const k = subUrlKey(s.url)
    if ((tombs[k] || 0) >= (s.syncedAt || 0)) continue
    const old = map.get(k)
    if (!old) {
      map.set(k, { ...s })
      continue
    }
    // 同 URL 内容取 syncedAt 较新的那份，但保留本机的开关状态、隐私标记和 id
    if ((s.syncedAt || 0) > (old.syncedAt || 0)) {
      map.set(k, { ...s, id: old.id, enabled: old.enabled, hidden: old.hidden })
    }
  }
  for (const [k, s] of map) {
    const tombAt = tombs[k] || 0
    if (tombAt >= (s.syncedAt || 0)) map.delete(k)
    else if (tombAt) delete tombs[k]
  }
  return {
    subs: [...untouched, ...map.values()],
    tombs
  }
}

export function followSyncStatus(): FollowSyncStatus {
  const st = getSettings()
  const user = String(st.followSyncUser ?? '').trim()
  return {
    enabled: st.followSyncOn !== false,
    configured: Boolean(
      String(st.followSyncUrl ?? '').trim() && user && String(st.followSyncCode ?? '').trim()
    ),
    url: String(st.followSyncUrl ?? '').trim(),
    user,
    hasUser: Boolean(user),
    hasCode: Boolean(String(st.followSyncCode ?? '').trim()),
    at: st.followSyncAt ?? 0,
    error: st.followSyncError || undefined
  }
}

export function setFollowSyncConfig(patch: {
  url?: string
  user?: string
  code?: string
  on?: boolean
}): FollowSyncStatus {
  const next: Record<string, unknown> = {}
  if (patch.url !== undefined) next.followSyncUrl = String(patch.url).trim().replace(/\/+$/, '')
  if (patch.user !== undefined) next.followSyncUser = String(patch.user).trim().toLowerCase()
  if (patch.code !== undefined) next.followSyncCode = String(patch.code).trim()
  if (patch.on !== undefined) next.followSyncOn = Boolean(patch.on)
  setSettings(next)
  // 配置一改就清掉旧的报错，避免界面上一行旧错误误导
  setSettings({ followSyncError: '' })
  return followSyncStatus()
}

export function followSyncNow(manual = true): Promise<FollowSyncResult> {
  if (running) return running
  const st = getSettings()
  if (!manual && st.followSyncOn === false) return Promise.resolve({ ok: true })
  const url = String(st.followSyncUrl ?? '').trim()
  const user = String(st.followSyncUser ?? '').trim().toLowerCase()
  const code = String(st.followSyncCode ?? '').trim()
  if (!url || !user || !code) {
    return Promise.resolve({ ok: false, error: '还没填同步服务地址、用户名或同步码' })
  }
  if (!manual) {
    const now = Date.now()
    if (now - lastAttempt < 4 * 60_000) return Promise.resolve({ ok: true })
    lastAttempt = now
  }
  const endpoint = endpointOf(url)
  const localItems = getFollowsRaw()
  const localTombs = getFollowTombs()
  const localLib = getLibrary()
  const historyTombs: Record<string, number> = {}
  for (const [k, v] of Object.entries(localLib.tombstones ?? {})) {
    if (k.startsWith('h|')) historyTombs[k] = v
  }
  const localSubs = getSubsRaw()
  const localSubTombs = getSubTombs()
  // 只上传 http(s) 订阅：内置源、本机文件路径各端自己维护，隐藏订阅属于隐私空间
  const subsUpload = localSubs.filter((s) => s && isSyncedSubUrl(s.url) && s.hidden !== true)
  const startedAt = Date.now()

  running = (async (): Promise<FollowSyncResult> => {
    try {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 15000)
      let res: Response
      try {
        res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Sync-User': user,
            'X-Sync-Code': code
          },
          body: JSON.stringify({
            username: user,
            deviceId: deviceId(),
            deviceName: hostname(),
            items: localItems,
            tombs: localTombs,
            history: localLib.history ?? [],
            historyTombs,
            subs: subsUpload,
            subsTombs: localSubTombs,
            at: startedAt
          }),
          signal: ctrl.signal
        })
      } finally {
        clearTimeout(timer)
      }
      if (!res.ok) {
        const txt = await res.text().catch(() => '')
        let reason = txt.slice(0, 120)
        try {
          const parsed = JSON.parse(txt) as { error?: string }
          if (parsed?.error) reason = parsed.error
        } catch {
          /* 非 JSON 错误就保留原文 */
        }
        throw new Error(reason || `同步服务返回 ${res.status}`)
      }
      const data = (await res.json()) as {
        ok?: boolean
        items?: FollowItem[]
        tombs?: Record<string, number>
        history?: HistoryItem[]
        historyTombs?: Record<string, number>
        subs?: Subscription[]
        subsTombs?: Record<string, number>
        at?: number
        error?: string
      }
      if (!data || data.ok === false) throw new Error(data?.error || '同步服务返回异常')

      const now = Date.now()
      // 请求期间本地可能又改了，拿当前本地状态再合并一次，避免覆盖刚做的改动
      const curItems = getFollowsRaw()
      const curTombs = getFollowTombs()
      const merged = mergeFollows(
        curItems,
        curTombs,
        Array.isArray(data.items) ? data.items : [],
        data.tombs && typeof data.tombs === 'object' ? data.tombs : {},
        now
      )
      const beforeKeys = new Set(curItems.map((x) => followKeyOf(x.siteId, x.vodId)))
      const pulled = merged.items.filter((x) => {
        const k = followKeyOf(x.siteId, x.vodId)
        const old = curItems.find((o) => followKeyOf(o.siteId, o.vodId) === k)
        return !old || (x.updatedAt || 0) > (old.updatedAt || 0) || !beforeKeys.has(k)
      }).length

      const curLib = getLibrary()
      const mergedHistory = mergeHistory(
        curLib,
        Array.isArray(data.history) ? data.history : [],
        data.historyTombs && typeof data.historyTombs === 'object' ? data.historyTombs : {},
        now
      )
      const beforeHistKeys = new Set((curLib.history ?? []).map(histKey))
      const pulledHistory = mergedHistory.history.filter((x) => !beforeHistKeys.has(histKey(x))).length

      const curSubs = getSubsRaw()
      const curSubTombs = getSubTombs()
      const mergedSubs = mergeSubs(
        curSubs,
        curSubTombs,
        Array.isArray(data.subs) ? data.subs : [],
        data.subsTombs && typeof data.subsTombs === 'object' ? data.subsTombs : {},
        now
      )
      const beforeSubKeys = new Set(curSubs.filter((s) => isSyncedSubUrl(s.url)).map((s) => subUrlKey(s.url)))
      const pulledSubs = mergedSubs.subs.filter(
        (s) => isSyncedSubUrl(s.url) && s.hidden !== true && !beforeSubKeys.has(subUrlKey(s.url))
      ).length
      const syncableSubCount = mergedSubs.subs.filter((s) => isSyncedSubUrl(s.url) && s.hidden !== true).length

      applyingRemote = true
      try {
        applyFollowSyncState(merged.items, merged.tombs)
        applyLibrary({ ...curLib, history: mergedHistory.history, tombstones: mergedHistory.tombstones })
        applySubSyncState(mergedSubs.subs, mergedSubs.tombs)
      } finally {
        applyingRemote = false
      }
      setSettings({ followSyncAt: now, followSyncError: '' })
      return {
        ok: true,
        at: now,
        pulled: pulled + pulledHistory + pulledSubs,
        pushed: merged.items.length + mergedHistory.history.length + syncableSubCount,
        total: merged.items.length + mergedHistory.history.length + syncableSubCount
      }
    } catch (err) {
      const msg =
        (err as Error)?.name === 'AbortError'
          ? '同步超时（15 秒），稍后再试'
          : String((err as Error)?.message || '同步失败')
      setSettings({ followSyncError: msg })
      return { ok: false, error: msg }
    } finally {
      running = null
      if (dirty) {
        dirty = false
        scheduleSync(1200)
      }
    }
  })()
  return running
}

/** 本地追剧列表发生变化时调用：防抖后自动同步，正在同步中则标记一次补同步 */
export function notifyLocalFollowChange(): void {
  if (applyingRemote) return
  if (running) {
    dirty = true
    return
  }
  const st = getSettings()
  if (st.followSyncOn === false) return
  if (
    !String(st.followSyncUrl ?? '').trim() ||
    !String(st.followSyncUser ?? '').trim() ||
    !String(st.followSyncCode ?? '').trim()
  )
    return
  scheduleSync(1200)
}

function scheduleSync(delay: number): void {
  if (changeTimer) clearTimeout(changeTimer)
  changeTimer = setTimeout(() => {
    changeTimer = null
    void followSyncNow(false)
  }, delay)
}

export function stopFollowSyncTimers(): void {
  if (changeTimer) {
    clearTimeout(changeTimer)
    changeTimer = null
  }
}