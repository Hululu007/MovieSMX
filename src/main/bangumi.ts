import { session } from 'electron'
import type {
  BangumiCardRef,
  BangumiCardStatusResult,
  BangumiEvent,
  BangumiItem,
  BangumiListResult,
  BangumiStatus,
  BangumiSyncPriority,
  BangumiSyncProgress,
  BangumiSyncResult,
  BangumiSyncState,
  BangumiTokenResult
} from '@shared/types'
import { JsonFile } from './store'
import { getSettings, setSettings } from './service'

const API = 'https://api.bgm.tv'
const UA = 'MovieSMX/1.3.2 (https://github.com/sunmanxu/MovieSMX)'

const STATUS_TO_API: Record<BangumiStatus, number> = {
  want: 1,
  done: 2,
  doing: 3,
  hold: 4,
  drop: 5
}

const STATUS_LABEL: Record<BangumiStatus, string> = {
  want: '想看',
  doing: '在看',
  done: '看过',
  hold: '搁置',
  drop: '抛弃'
}

const API_TO_STATUS: Record<number, BangumiStatus> = {
  1: 'want',
  2: 'done',
  3: 'doing',
  4: 'hold',
  5: 'drop'
}

export interface BangumiLocalStore {
  items: BangumiItem[]
}

const bgmStore = new JsonFile<BangumiLocalStore>('bangumi.json', { items: [] })

/** 已经面向用户整理好的错误文案，不再被外层包装成网络失败 */
class BangumiError extends Error {}

let syncing = false
let progress: BangumiSyncProgress | undefined
let lastError = ''
let sink: ((event: BangumiEvent) => void) | null = null
let lastRemoteAt = 0
let lastWriteAt = 0

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function pace(ms: number, write = false): Promise<void> {
  const now = Date.now()
  const last = write ? lastWriteAt : lastRemoteAt
  const gap = ms - (now - last)
  if (gap > 0) await wait(gap)
  if (write) lastWriteAt = Date.now()
  else lastRemoteAt = Date.now()
}

function normalizePriority(value: unknown): BangumiSyncPriority {
  const n = Number(value)
  return n === 1 || n === 2 ? n : 0
}

function errorMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = String((err as { message?: unknown }).message || '').trim()
    if (msg) return msg
  }
  return 'Bangumi 操作失败，请稍后重试'
}

function statusMessage(status: number): string {
  if (status === 401) return 'Access Token 无效或已过期，请在「Bangumi 同步」中更换'
  if (403 === status) return 'Bangumi 拒绝访问，请检查 Token 权限或稍后重试'
  if (status === 429) return 'Bangumi 请求过于频繁，请稍后重试'
  if (status === 404) return 'Bangumi 条目不存在，或当前账号无权访问'
  if (status === 400) return 'Bangumi 参数校验失败，请稍后重试'
  return `Bangumi 请求失败（HTTP ${status}），请稍后重试`
}

async function bgmFetch(path: string, init: RequestInit = {}, token = '', timeout = 15000): Promise<any> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeout)
  const headers: Record<string, string> = {
    'User-Agent': UA,
    Accept: 'application/json',
    ...((init.headers as Record<string, string> | undefined) ?? {})
  }
  if (token) headers.Authorization = `Bearer ${token}`
  try {
    const res = await session.defaultSession.fetch(`${API}${path}`, {
      ...init,
      headers,
      signal: ctl.signal
    })
    if (!res.ok) {
      throw new BangumiError(statusMessage(res.status))
    }
    const text = await res.text()
    if (!text.trim()) return null
    try {
      return JSON.parse(text)
    } catch {
      throw new BangumiError('Bangumi 返回内容格式异常，请稍后重试')
    }
  } catch (err) {
    if (err instanceof BangumiError) throw err
    if (err instanceof Error && err.name === 'AbortError') {
      throw new BangumiError('Bangumi 请求超时，请检查网络后重试')
    }
    throw new BangumiError('Bangumi 网络请求失败，请检查网络或系统代理后重试')
  } finally {
    clearTimeout(timer)
  }
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function picOf(images: unknown): string {
  const obj = (images && typeof images === 'object' ? images : {}) as Record<string, unknown>
  const raw =
    textOf(obj.large) ||
    textOf(obj.common) ||
    textOf(obj.medium) ||
    textOf(obj.small) ||
    textOf(obj.grid)
  if (!raw) return ''
  return raw.startsWith('//') ? `https:${raw}` : raw
}

function yearOf(date: unknown): string {
  const m = /^(\d{4})/.exec(textOf(date))
  return m?.[1] || ''
}

function parseSubject(raw: Record<string, unknown>): Omit<BangumiItem, 'status' | 'updatedAt'> {
  const id = Number(raw.id ?? 0)
  const name = textOf(raw.name)
  const nameCn = textOf(raw.name_cn)
  const rating = (raw.rating && typeof raw.rating === 'object' ? raw.rating : {}) as Record<string, unknown>
  const scoreRaw = Number(rating.score ?? raw.score ?? 0)
  return {
    id,
    title: nameCn || name || (id > 0 ? `#${id}` : ''),
    name,
    nameCn,
    year: yearOf(raw.date),
    pic: picOf(raw.images),
    score: Number.isFinite(scoreRaw) && scoreRaw > 0 ? scoreRaw : 0,
    eps: Math.max(0, Number(raw.eps ?? raw.total_episodes ?? 0) || 0),
    summary: textOf(raw.short_summary ?? raw.summary)
  }
}

function parseCollection(raw: Record<string, unknown>): BangumiItem | null {
  const subject =
    raw.subject && typeof raw.subject === 'object' ? (raw.subject as Record<string, unknown>) : {}
  const subjectId = Number(subject.id ?? raw.subject_id ?? 0)
  const apiType = Number(raw.type ?? 0)
  const status = API_TO_STATUS[apiType]
  if (!subjectId || !status) return null
  const base = parseSubject({ ...subject, id: subjectId })
  const updatedRaw = raw.updated_at
  let updatedAt = 0
  if (typeof updatedRaw === 'string') updatedAt = Date.parse(updatedRaw) || 0
  else if (typeof updatedRaw === 'number') updatedAt = updatedRaw > 1e12 ? updatedRaw : updatedRaw * 1000
  if (!updatedAt) updatedAt = Date.now()
  return { ...base, status, updatedAt }
}

function readLocal(): BangumiItem[] {
  const raw = bgmStore.get()
  const list = Array.isArray(raw?.items) ? raw.items : []
  const map = new Map<number, BangumiItem>()
  for (const it of list) {
    const id = Number(it?.id ?? 0)
    if (!id || !it?.status || !(it.status in STATUS_TO_API)) continue
    const prev = map.get(id)
    const next: BangumiItem = {
      id,
      title: textOf(it.title) || textOf(it.nameCn) || textOf(it.name) || `#${id}`,
      name: textOf(it.name),
      nameCn: textOf(it.nameCn),
      year: textOf(it.year),
      pic: textOf(it.pic),
      score: Number(it.score ?? 0) || 0,
      eps: Math.max(0, Number(it.eps ?? 0) || 0),
      status: it.status,
      updatedAt: Number(it.updatedAt ?? 0) || Date.now(),
      summary: textOf(it.summary)
    }
    if (!prev || next.updatedAt >= prev.updatedAt) map.set(id, next)
  }
  return [...map.values()]
}

function writeLocal(items: BangumiItem[]): void {
  bgmStore.set({ items })
  bgmStore.flush()
}

function upsertLocal(item: BangumiItem): void {
  const list = readLocal()
  const idx = list.findIndex((x) => x.id === item.id)
  if (idx >= 0) list[idx] = item
  else list.push(item)
  writeLocal(list)
}

function normTitle(s: string): string {
  return s
    .replace(/[\s·・:：\-—()（）.\[\]【】!！?？,，'"“”‘’]/g, '')
    .toLowerCase()
}

function localMatch(ref: BangumiCardRef): BangumiItem | undefined {
  const list = readLocal()
  const id = Number(ref.bangumiId ?? 0)
  if (id) {
    const hit = list.find((x) => x.id === id)
    if (hit) return hit
  }
  const target = normTitle(String(ref.name ?? ''))
  if (!target) return undefined
  const year = String(ref.year ?? '').slice(0, 4)
  const nameHit = (x: BangumiItem): boolean => {
    const names = [x.title, x.nameCn, x.name].map(normTitle).filter(Boolean)
    return names.some((n) => n === target)
  }
  const looseHit = (x: BangumiItem): boolean => {
    if (target.length <= 2) return false
    const names = [x.title, x.nameCn, x.name].map(normTitle).filter(Boolean)
    return names.some((n) => n.length > 2 && (n.includes(target) || target.includes(n)))
  }
  const sameYear = (x: BangumiItem): boolean => !year || !x.year || x.year === year
  return (
    list.find((x) => nameHit(x) && sameYear(x)) ??
    list.find(nameHit) ??
    list.find((x) => looseHit(x) && sameYear(x)) ??
    list.find(looseHit)
  )
}

function chooseSearchHit(
  list: Array<Omit<BangumiItem, 'status' | 'updatedAt'>>,
  ref: BangumiCardRef
): Omit<BangumiItem, 'status' | 'updatedAt'> | null {
  const target = normTitle(String(ref.name ?? ''))
  if (!target) return null
  const year = String(ref.year ?? '').slice(0, 4)
  const exact = (x: Omit<BangumiItem, 'status' | 'updatedAt'>): boolean => {
    const names = [x.nameCn, x.name, x.title].map(normTitle).filter(Boolean)
    return names.some((n) => n === target)
  }
  const loose = (x: Omit<BangumiItem, 'status' | 'updatedAt'>): boolean => {
    if (target.length <= 2) return false
    const names = [x.nameCn, x.name, x.title].map(normTitle).filter(Boolean)
    return names.some((n) => n.length > 2 && (n.includes(target) || target.includes(n)))
  }
  const sameYear = (x: Omit<BangumiItem, 'status' | 'updatedAt'>): boolean =>
    !year || !x.year || x.year === year
  return (
    list.find((x) => exact(x) && sameYear(x)) ??
    list.find(exact) ??
    list.find((x) => loose(x) && sameYear(x)) ??
    list.find(loose) ??
    null
  )
}

function currentState(): BangumiSyncState {
  const s = getSettings()
  const token = (s.bangumiAccessToken ?? '').trim()
  return {
    connected: Boolean(token && (s.bangumiUsername ?? '').trim()),
    username: (s.bangumiUsername ?? '').trim(),
    enabled: s.bangumiSyncEnable === true,
    priority: normalizePriority(s.bangumiSyncPriority),
    syncing,
    lastSyncAt: Number(s.bangumiSyncAt ?? 0) || 0,
    lastError: lastError || undefined,
    progress
  }
}

function emit(): void {
  try {
    sink?.({ state: currentState() })
  } catch {
    /* 窗口已关闭时忽略推送失败 */
  }
}

export function setBangumiSink(fn: ((event: BangumiEvent) => void) | null): void {
  sink = fn
}

export function bangumiState(): BangumiSyncState {
  return currentState()
}

export async function getMe(token: string): Promise<{ id?: number; username: string }> {
  const data = await bgmFetch('/v0/me', {}, token)
  const username = textOf(data?.username)
  if (!username) throw new Error('Bangumi 用户信息不完整')
  return { id: Number(data?.id ?? 0) || undefined, username }
}

export async function saveBangumiToken(raw: string): Promise<BangumiTokenResult> {
  const token = String(raw ?? '').trim()
  if (!token) return logoutBangumi()
  try {
    await pace(150)
    const me = await getMe(token)
    setSettings({ bangumiAccessToken: token, bangumiUsername: me.username })
    lastError = ''
    emit()
    return { ok: true, username: me.username, state: currentState() }
  } catch (err) {
    return { ok: false, error: errorMessage(err), state: currentState() }
  }
}

export function logoutBangumi(): BangumiTokenResult {
  setSettings({ bangumiAccessToken: '', bangumiUsername: '', bangumiSyncEnable: false })
  lastError = ''
  emit()
  return { ok: true, state: currentState() }
}

export async function setBangumiEnabled(enabled: boolean): Promise<BangumiTokenResult> {
  const on = Boolean(enabled)
  const s = getSettings()
  const token = (s.bangumiAccessToken ?? '').trim()
  if (on) {
    if (!token) {
      return { ok: false, error: '请先填写并验证 Bangumi Access Token', state: currentState() }
    }
    try {
      await pace(150)
      const me = await getMe(token)
      setSettings({ bangumiUsername: me.username, bangumiSyncEnable: true })
      lastError = ''
      emit()
      return { ok: true, username: me.username, state: currentState() }
    } catch (err) {
      const msg = errorMessage(err)
      lastError = msg
      emit()
      return { ok: false, error: msg, state: currentState() }
    }
  }
  setSettings({ bangumiSyncEnable: false })
  emit()
  return { ok: true, state: currentState() }
}

export function setBangumiPriority(value: unknown): BangumiSyncState {
  setSettings({ bangumiSyncPriority: normalizePriority(value) })
  emit()
  return currentState()
}

export function bangumiList(): BangumiListResult {
  try {
    const items = readLocal().sort((a, b) => b.updatedAt - a.updatedAt)
    return { ok: true, items }
  } catch (err) {
    return { ok: false, items: [], error: errorMessage(err) }
  }
}

export function bangumiCardStatus(ref: BangumiCardRef): BangumiCardStatusResult {
  const name = String(ref?.name ?? '').trim()
  const refId = Number(ref?.bangumiId ?? 0) || undefined
  if (!name && !refId) return { ok: false, status: 'none', error: '片名为空' }
  const hit = localMatch(ref)
  return {
    ok: true,
    status: hit?.status ?? 'none',
    id: hit?.id ?? refId
  }
}

async function searchSubject(
  keyword: string,
  token = ''
): Promise<Array<Omit<BangumiItem, 'status' | 'updatedAt'>>> {
  if (!keyword.trim()) return []
  await pace(180)
  const body = {
    keyword: keyword.trim(),
    sort: 'heat',
    filter: { type: [2], nsfw: false }
  }
  const data = await bgmFetch(
    '/v0/search/subjects?limit=10&offset=0',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    },
    token
  )
  const list: unknown[] = Array.isArray(data?.data) ? data.data : []
  return list
    .filter((x: unknown): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map((x) => parseSubject(x))
    .filter((x) => x.id > 0 && Boolean(x.title))
}

async function getCollections(
  username: string,
  token: string,
  onProgress: (current: number, total: number) => void
): Promise<BangumiItem[]> {
  const limit = 50
  const path = (offset: number): string =>
    `/v0/users/${encodeURIComponent(username)}/collections?subject_type=2&limit=${limit}&offset=${offset}`
  await pace(200)
  const first = await bgmFetch(path(0), {}, token)
  const total = Math.max(0, Number(first?.total ?? 0) || 0)
  const firstData: unknown[] = Array.isArray(first?.data) ? first.data : []
  const serverLimit = Math.max(1, Number(first?.limit ?? limit) || limit)
  const out: BangumiItem[] = []
  const seen = new Set<number>()
  const append = (rows: unknown[]): void => {
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      const item = parseCollection(row as Record<string, unknown>)
      if (!item || seen.has(item.id)) continue
      seen.add(item.id)
      out.push(item)
    }
  }
  append(firstData)
  onProgress(Math.min(total || firstData.length, firstData.length), total || firstData.length)
  if (total <= firstData.length) return out

  let offset = serverLimit
  while (offset < total) {
    await pace(220)
    const page = await bgmFetch(path(offset), {}, token)
    const rows: unknown[] = Array.isArray(page?.data) ? page.data : []
    append(rows)
    offset += rows.length > 0 ? rows.length : serverLimit
    onProgress(Math.min(offset, total), total)
    if (!rows.length) break
  }
  return out
}

export async function updateCollection(subjectId: number, status: BangumiStatus, token: string): Promise<void> {
  const type = STATUS_TO_API[status]
  if (!subjectId || !type) throw new Error('Bangumi 追番状态无效')
  await pace(260, true)
  await bgmFetch(
    `/v0/users/-/collections/${subjectId}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type })
    },
    token
  )
}

export async function removeCollection(subjectId: number, token: string): Promise<void> {
  if (!subjectId) throw new Error('Bangumi 条目无效')
  await pace(260, true)
  // v0 没有删除收藏接口，旧版 /collection/{id} 支持 DELETE
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 15000)
  try {
    const res = await session.defaultSession.fetch(`${API}/collection/${subjectId}`, {
      method: 'DELETE',
      headers: {
        'User-Agent': UA,
        Accept: 'application/json',
        Authorization: `Bearer ${token}`
      },
      signal: ctl.signal
    })
    if (!res.ok) throw new BangumiError(statusMessage(res.status))
  } catch (err) {
    if (err instanceof BangumiError) throw err
    if (err instanceof Error && err.name === 'AbortError') {
      throw new BangumiError('Bangumi 请求超时，请检查网络后重试')
    }
    throw new BangumiError('Bangumi 网络请求失败，请检查网络或系统代理后重试')
  } finally {
    clearTimeout(timer)
  }
}

function removeLocal(id: number): void {
  const list = readLocal()
  const next = list.filter((x) => x.id !== id)
  if (next.length !== list.length) writeLocal(next)
}

export async function bangumiCardMark(
  ref: BangumiCardRef,
  status: BangumiStatus | 'none'
): Promise<BangumiCardStatusResult> {
  const name = String(ref?.name ?? '').trim()
  const refId = Number(ref?.bangumiId ?? 0) || undefined
  if (!name && !refId) return { ok: false, status: 'none', error: '片名为空' }

  const settings = getSettings()
  const token = (settings.bangumiAccessToken ?? '').trim()

  if (status === 'none') {
    const hit = localMatch(ref)
    const id = hit?.id ?? refId
    if (!id) return { ok: true, status: 'none' }
    removeLocal(id)
    if (settings.bangumiSyncEnable === true && token && !syncing) {
      try {
        await removeCollection(id, token)
      } catch (err) {
        return {
          ok: true,
          status: 'none',
          id,
          error: `已取消本地标记，Bangumi 同步取消失败：${errorMessage(err)}`
        }
      }
    }
    return { ok: true, status: 'none', id }
  }

  if (!(status in STATUS_TO_API)) return { ok: false, status: 'none', error: 'Bangumi 状态无效' }
  let item = localMatch(ref)
  if (!item) {
    let base: Omit<BangumiItem, 'status' | 'updatedAt'> | null = null
    if (refId) {
      const found = await searchSubjectById(refId, token)
      if (found) base = found
    }
    if (!base) {
      try {
        const list = await searchSubject(name, token)
        base = chooseSearchHit(list, ref)
      } catch (err) {
        return { ok: false, status: 'none', error: errorMessage(err) }
      }
    }
    if (!base) {
      return { ok: false, status: 'none', error: '没找到对应的 Bangumi 条目，暂时标不上' }
    }
    item = { ...base, status, updatedAt: Date.now() }
  } else {
    item = {
      ...item,
      title: item.title || name,
      year: item.year || String(ref.year ?? '').slice(0, 4),
      status,
      updatedAt: Date.now()
    }
  }
  upsertLocal(item)

  if (settings.bangumiSyncEnable === true && token && !syncing) {
    try {
      await updateCollection(item.id, item.status, token)
      return { ok: true, status: item.status, id: item.id }
    } catch (err) {
      return {
        ok: true,
        status: item.status,
        id: item.id,
        error: `已记到本地，Bangumi 同步失败：${errorMessage(err)}`
      }
    }
  }
  return { ok: true, status: item.status, id: item.id }
}

async function searchSubjectById(
  id: number,
  token: string
): Promise<Omit<BangumiItem, 'status' | 'updatedAt'> | null> {
  try {
    await pace(160)
    const raw = await bgmFetch(`/v0/subjects/${id}`, {}, token)
    if (!raw || typeof raw !== 'object') return null
    const parsed = parseSubject(raw as Record<string, unknown>)
    return parsed.id > 0 ? parsed : null
  } catch {
    return null
  }
}

interface MergePlan {
  uploads: { id: number; status: BangumiStatus }[]
  localPuts: BangumiItem[]
}

function planBangumi(
  local: BangumiItem[],
  remote: BangumiItem[],
  priority: BangumiSyncPriority
): MergePlan {
  const localMap = new Map<number, BangumiItem>()
  for (const it of local) localMap.set(it.id, it)
  const remoteMap = new Map<number, BangumiItem>()
  for (const it of remote) remoteMap.set(it.id, it)

  const uploads: { id: number; status: BangumiStatus }[] = []
  const localPuts: BangumiItem[] = []

  const localIds = [...localMap.keys()].sort((a, b) => a - b)
  const remoteIds = [...remoteMap.keys()].sort((a, b) => a - b)
  for (const id of localIds) {
    if (!remoteMap.has(id)) uploads.push({ id, status: localMap.get(id)!.status })
  }
  for (const id of remoteIds) {
    if (!localMap.has(id)) localPuts.push(remoteMap.get(id)!)
  }
  for (const id of localIds) {
    const remoteItem = remoteMap.get(id)
    if (!remoteItem) continue
    const localItem = localMap.get(id)!
    if (localItem.status === remoteItem.status) continue
    if (priority === 1) {
      localPuts.push(remoteItem)
    } else if (priority === 2) {
      if (localItem.updatedAt >= remoteItem.updatedAt) {
        uploads.push({ id, status: localItem.status })
      } else {
        localPuts.push(remoteItem)
      }
    } else {
      uploads.push({ id, status: localItem.status })
    }
  }
  return { uploads, localPuts }
}

export async function bangumiSyncNow(): Promise<BangumiSyncResult> {
  if (syncing) {
    return { ok: false, error: '正在同步中，请稍后', state: currentState() }
  }
  const settings = getSettings()
  const token = (settings.bangumiAccessToken ?? '').trim()
  if (!token) {
    const error = '请先填写并验证 Bangumi Access Token'
    lastError = error
    emit()
    return { ok: false, error, state: currentState() }
  }

  syncing = true
  lastError = ''
  progress = { message: '正在验证 Bangumi 账号', current: 0, total: 0 }
  emit()

  let uploaded = 0
  let downloaded = 0
  try {
    await pace(160)
    const me = await getMe(token)
    if (me.username !== settings.bangumiUsername) {
      setSettings({ bangumiUsername: me.username })
    }
    progress = { message: '正在拉取 Bangumi 收藏', current: 0, total: 0 }
    emit()
    const remote = await getCollections(me.username, token, (current, total) => {
      progress = { message: '正在拉取 Bangumi 收藏', current, total }
      emit()
    })
    const local = readLocal()
    const priority = normalizePriority(settings.bangumiSyncPriority)
    const plan = planBangumi(local, remote, priority)
    const totalOps = plan.uploads.length + plan.localPuts.length

    for (let i = 0; i < plan.uploads.length; i++) {
      const op = plan.uploads[i]
      progress = {
        message: `正在上传本地追番状态（${STATUS_LABEL[op.status]}）`,
        current: uploaded + downloaded,
        total: Math.max(totalOps, 1)
      }
      emit()
      await updateCollection(op.id, op.status, token)
      uploaded++
    }

    if (plan.localPuts.length) {
      const localMap = new Map<number, BangumiItem>()
      for (const it of local) localMap.set(it.id, it)
      for (let i = 0; i < plan.localPuts.length; i++) {
        const put = plan.localPuts[i]
        localMap.set(put.id, put)
        downloaded++
        progress = {
          message: '正在补全本地追番状态',
          current: uploaded + downloaded,
          total: Math.max(totalOps, 1)
        }
        emit()
      }
      writeLocal([...localMap.values()])
    }

    setSettings({ bangumiSyncAt: Date.now() })
    progress = undefined
    syncing = false
    emit()
    return { ok: true, uploaded, downloaded, total: totalOps, state: currentState() }
  } catch (err) {
    const msg = errorMessage(err)
    lastError = msg
    progress = undefined
    syncing = false
    emit()
    return { ok: false, error: msg, uploaded, downloaded, state: currentState() }
  }
}