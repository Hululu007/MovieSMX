import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { titleKey } from '@shared/metakey'
import type {
  DoubanCardRef,
  DoubanCardStatusResult,
  DoubanInterest,
  DoubanInterestPage,
  DoubanStatus,
  DoubanStatusResult,
  DoubanWatchedItem,
  DoubanWatchedResult
} from '@shared/types'
import { metaCached, metaDetail } from './meta'
import { dataDir } from './store'

/**
 * 豆瓣「想看 / 在看 / 看过」：
 * - 列表走手机版 rexxar 接口，带登录 Cookie 返回干净的 JSON；
 * - 写状态走网页版 /j/subject/{id}/interest（需要 ck），取消标记走 /subject/{id}/remove；
 * - 所有请求只用用户在软件里登录后存下来的本机 Cookie，只发往 douban.com。
 */

const UA_PC =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const TTL = 30 * 60_000
/** 服务端一次最多回 50 条，多的一页页接着要 */
const PAGE = 50
/** 上限 2000 部，够用又不至于把人家的接口敲穿 */
const MAX_PAGES = 40

type StatusValue = DoubanStatus | 'none'

class DoubanAuthError extends Error {}

interface Cached {
  /** 豆瓣那条标记的状态：done / mark / doing */
  st: DoubanStatus
  it: DoubanInterest
  /** 标记记录自己的 id，网页版删除时当 sid 兜底用 */
  interestId?: string
}

interface Cache {
  at: number
  uid: string
  total: number
  all: Cached[]
}

interface CurrentInterest {
  status: StatusValue
  id?: string
  rating: number
  comment: string
  tags: string[]
  private: boolean
}

let cache: Cache | null = null
let allInflight: Promise<{ total: number; rows: Cached[] }> | null = null
let ckCache: { source: string; ck: string; at: number } | null = null

function file(): string {
  return join(dataDir(), 'douban-user.json')
}

function load(): Cache {
  if (cache) return cache
  try {
    if (existsSync(file())) {
      const o = JSON.parse(readFileSync(file(), 'utf8')) as Partial<Cache>
      // 老版本存的是按栏分开的两个桶，格式不对就丢掉重拉
      if (Array.isArray(o.all)) cache = o as Cache
    }
  } catch {
    cache = null
  }
  if (!cache) cache = { at: 0, uid: '', total: 0, all: [] }
  return cache
}

function save(): void {
  try {
    writeFileSync(file(), JSON.stringify(load()), 'utf8')
  } catch {
    /* 写不进去就下次再说 */
  }
}

function settingsFile(): string {
  return join(dataDir(), 'settings.json')
}

/** 设置里的 Cookie（用户点「登录豆瓣」自动存进来的那串） */
function cookie(): string {
  try {
    const raw = readFileSync(settingsFile(), 'utf8')
    return String((JSON.parse(raw) as { doubanCookie?: string }).doubanCookie ?? '').trim()
  } catch {
    return ''
  }
}

/** dbcl2="133196290:Q08UoAHkP94" 里就是 uid */
function uidOf(c: string): string {
  const m = /dbcl2="?(\d+):/.exec(c) ?? /dbcl2=(\d+):/.exec(c)
  return m ? m[1] : ''
}

function cookieVal(c: string, name: string): string {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`, 'i').exec(c)
  return m ? m[1].trim().replace(/^"|"$/g, '') : ''
}

function withCookie(c: string, name: string, value: string): string {
  if (!value) return c
  if (cookieVal(c, name)) return c
  return `${c}; ${name}=${value}`
}

function normStatus(raw: string | undefined | null): DoubanStatus {
  const s = String(raw ?? '').toLowerCase()
  if (s === 'doing' || s === 'do') return 'doing'
  if (s === 'mark' || s === 'wish') return 'mark'
  return 'done'
}

function webStatusOf(status: DoubanStatus): 'wish' | 'do' | 'collect' {
  if (status === 'mark') return 'wish'
  if (status === 'doing') return 'do'
  return 'collect'
}

function statusFromWeb(raw: string | undefined | null): StatusValue {
  const s = String(raw ?? '').toLowerCase()
  if (!s) return 'none'
  if (s === 'wish' || s === 'mark') return 'mark'
  if (s === 'do' || s === 'doing') return 'doing'
  return 'done'
}

interface RawInterest {
  id?: string | number
  status?: string
  create_time?: string
  comment?: string
  tags?: string[]
  private?: boolean
  rating?: { value?: number } | null
  subject?: {
    id?: string | number
    title?: string
    year?: string
    pic?: { normal?: string; large?: string }
    rating?: { value?: number } | null
    url?: string
  }
}

function parse(json: unknown): { total: number; rows: Cached[] } {
  const o = json as { total?: number; interests?: RawInterest[] }
  const arr = Array.isArray(o?.interests) ? o.interests : []
  const rows: Cached[] = []
  for (const it of arr) {
    const s = it.subject
    if (!s?.title) continue
    const st = normStatus(it.status)
    rows.push({
      st,
      interestId: it.id !== undefined ? String(it.id) : undefined,
      it: {
        id: String(s.id ?? ''),
        title: s.title,
        year: String(s.year ?? ''),
        pic: s.pic?.large || s.pic?.normal || '',
        rating: Number(s.rating?.value ?? 0) || 0,
        myRating: Number(it.rating?.value ?? 0) || 0,
        url: s.url || (s.id ? `https://movie.douban.com/subject/${s.id}/` : ''),
        status: st,
        createTime: it.create_time
      }
    })
  }
  return { total: Number(o?.total ?? rows.length) || rows.length, rows }
}

async function fetchPage(c: string, uid: string, start: number): Promise<{ total: number; rows: Cached[] }> {
  const url =
    `https://m.douban.com/rexxar/api/v2/user/${uid}/interests` +
    `?type=movie&count=${PAGE}&start=${start}&ck=&for_mobile=1`
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 15000)
  try {
    const res = await fetch(url, {
      headers: {
        'user-agent': UA_PC,
        referer: `https://m.douban.com/people/${uid}/`,
        accept: 'application/json, text/plain, */*',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        cookie: c
      },
      signal: ctl.signal
    })
    if (res.status === 403 || res.status === 401) {
      throw new DoubanAuthError('豆瓣登录过期了，重新登录一次')
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = (await res.json()) as { code?: number; msg?: string }
    if (data?.code === 1000 || data?.msg === 'need_permission') {
      throw new DoubanAuthError('豆瓣登录过期了，重新登录一次')
    }
    return parse(data)
  } finally {
    clearTimeout(timer)
  }
}

/** 整个片单一次拉齐（含看过和想看），拿够 total 就停 */
async function fetchAll(c: string, uid: string): Promise<{ total: number; rows: Cached[] }> {
  const first = await fetchPage(c, uid, 0)
  const rows = [...first.rows]
  let total = first.total
  let page = 1
  while (rows.length < total && first.rows.length >= PAGE && page < MAX_PAGES) {
    const next = await fetchPage(c, uid, page * PAGE)
    if (!next.rows.length) break
    rows.push(...next.rows)
    total = next.total || total
    page++
  }
  return { total: Math.max(total, rows.length), rows }
}

async function getAll(force = false): Promise<{ total: number; rows: Cached[] }> {
  const c = cookie()
  if (!c) throw new DoubanAuthError('还没登录豆瓣')
  const uid = uidOf(c)
  if (!uid) throw new DoubanAuthError('Cookie 里没有账号信息，重新登录一次')
  const db = load()
  const fresh = db.uid === uid && Date.now() - db.at < TTL && db.all.length >= db.total
  if (!force && fresh) return { total: db.total, rows: db.all }
  if (allInflight) return allInflight
  allInflight = fetchAll(c, uid)
    .then((r) => {
      cache = { at: Date.now(), uid, total: r.total, all: r.rows }
      save()
      return r
    })
    .finally(() => {
      allInflight = null
    })
  return allInflight
}

function bucket(rows: Cached[], status: DoubanStatus): DoubanInterest[] {
  return rows.filter((x) => x.st === status).map((x) => ({ ...x.it, status }))
}

export async function doubanInterests(
  status: DoubanStatus,
  force = false
): Promise<DoubanInterestPage> {
  const c = cookie()
  if (!c) return { ok: false, total: 0, items: [], error: '还没登录豆瓣', needLogin: true }
  const uid = uidOf(c)
  if (!uid) {
    return { ok: false, total: 0, items: [], error: 'Cookie 里没有账号信息，重新登录一次', needLogin: true }
  }
  const wanted: DoubanStatus =
    status === 'doing' || status === 'mark' || status === 'done' ? status : 'done'
  try {
    const r = await getAll(force)
    const items = bucket(r.rows, wanted)
    return { ok: true, total: items.length, items }
  } catch (e) {
    // 拉不动就退回旧缓存，总比空页面强
    const db = load()
    if (db.all.length && db.uid === uid) {
      const items = bucket(db.all, wanted)
      return { ok: true, total: items.length, items }
    }
    const auth = e instanceof DoubanAuthError
    return {
      ok: false,
      total: 0,
      items: [],
      error: e instanceof Error ? e.message : '请求失败',
      needLogin: auth
    }
  }
}

/** 查当前用户对某条豆瓣条目的标记状态 */
export async function doubanStatusOf(id: string): Promise<DoubanStatusResult> {
  const sid = String(id || '').trim()
  if (!/^\d+$/.test(sid)) return { ok: false, status: 'none', error: '豆瓣条目 ID 无效' }
  const c = cookie()
  if (!c) return { ok: false, status: 'none', error: '还没登录豆瓣', needLogin: true }
  if (!uidOf(c)) {
    return { ok: false, status: 'none', error: 'Cookie 里没有账号信息，重新登录一次', needLogin: true }
  }
  try {
    const { rows } = await getAll(false)
    const hit = rows.find((x) => x.it.id === sid)
    return { ok: true, status: hit ? hit.st : 'none' }
  } catch (e) {
    return {
      ok: false,
      status: 'none',
      error: e instanceof Error ? e.message : '读取豆瓣状态失败',
      needLogin: e instanceof DoubanAuthError
    }
  }
}

/* ---------------------------------------------------- 卡片右键：解析 + 标记 */

function shortYear(y?: string): string {
  return String(y ?? '').trim().slice(0, 4)
}

function sameYear(a: string, b: string): boolean {
  return !a || !b || a === b
}

/** 先在用户豆瓣片单里按 ID 找；没有 ID 时按归一化片名 + 年份找 */
function pickInterestRow(rows: Cached[], ref: DoubanCardRef, id?: string): Cached | undefined {
  if (id) return rows.find((x) => x.it.id === id)
  const t = titleKey(ref.name || '')
  if (!t) return undefined
  const y = shortYear(ref.year)
  const sameTitle = rows.filter((x) => titleKey(x.it.title) === t)
  return sameTitle.find((x) => sameYear(shortYear(x.it.year), y))
}

function validDoubanId(raw?: string): string {
  const id = String(raw ?? '').trim()
  return /^\d+$/.test(id) ? id : ''
}

function authState(): { ok: true; cookie: string; uid: string } | { ok: false; error: string } {
  const c = cookie()
  if (!c) return { ok: false, error: '还没登录豆瓣' }
  const uid = uidOf(c)
  if (!uid) return { ok: false, error: 'Cookie 里没有账号信息，重新登录一次' }
  return { ok: true, cookie: c, uid }
}

interface RowLookup {
  rows: Cached[]
  error?: string
  needLogin?: boolean
}

/** 读取全部豆瓣片单；网络失败但有同账号本地缓存时退回缓存 */
async function rowsForCard(uid: string): Promise<RowLookup> {
  try {
    const r = await getAll(false)
    return { rows: r.rows }
  } catch (e) {
    const db = load()
    if (db.all.length && db.uid === uid) return { rows: db.all }
    return {
      rows: [],
      error: e instanceof Error ? e.message : '读取豆瓣状态失败',
      needLogin: e instanceof DoubanAuthError
    }
  }
}

/**
 * 卡片右键菜单打开时调用：只读缓存/片单，不主动搜豆瓣，避免菜单转圈。
 * 返回片单里已有的状态和解析到的条目 ID；不在片单里就是 none。
 */
export async function doubanCardStatus(ref: DoubanCardRef): Promise<DoubanCardStatusResult> {
  const name = String(ref?.name ?? '').trim()
  if (!name) return { ok: false, status: 'none', error: '片名为空' }
  const auth = authState()
  if (!auth.ok) return { ok: false, status: 'none', error: auth.error, needLogin: true }
  const { rows, error, needLogin } = await rowsForCard(auth.uid)
  if (error) return { ok: false, status: 'none', error, needLogin }
  const explicit = validDoubanId(ref.doubanId)
  const metaId = validDoubanId(metaCached(name, shortYear(ref.year))?.douban?.id)
  const id = explicit || metaId
  const hit = pickInterestRow(rows, ref, id)
  return { ok: true, status: hit?.st ?? 'none', id: hit?.it.id || id || undefined }
}

/**
 * 卡片右键写回豆瓣状态。片单里没有、缓存里也没有豆瓣 ID 时，
 * 才去搜一次豆瓣补齐 ID，再走原来的 setDoubanStatus 写回。
 */
export async function doubanCardMark(
  ref: DoubanCardRef,
  status: StatusValue
): Promise<DoubanCardStatusResult> {
  const name = String(ref?.name ?? '').trim()
  if (!name) return { ok: false, status: 'none', error: '片名为空' }
  if (status !== 'doing' && status !== 'mark' && status !== 'done' && status !== 'none') {
    return { ok: false, status: 'none', error: '豆瓣状态无效' }
  }
  const auth = authState()
  if (!auth.ok) return { ok: false, status: 'none', error: auth.error, needLogin: true }
  const { rows, error, needLogin } = await rowsForCard(auth.uid)
  if (error) return { ok: false, status: 'none', error, needLogin }

  let id = validDoubanId(ref.doubanId) || validDoubanId(metaCached(name, shortYear(ref.year))?.douban?.id)
  let hit = pickInterestRow(rows, ref, id)
  if (!id) id = validDoubanId(hit?.it.id)
  if (!id && status !== 'none') {
    try {
      const m = await metaDetail(name, shortYear(ref.year))
      id = validDoubanId(m?.douban?.id)
      if (id) hit = rows.find((x) => x.it.id === id)
    } catch {
      /* 搜不到就下面统一报错 */
    }
  }
  if (!id) {
    if (status === 'none') return { ok: true, status: 'none' }
    return { ok: false, status: 'none', error: '没找到对应的豆瓣条目，暂时标不上' }
  }
  const res = await setDoubanStatus(id, status)
  return { ...res, id }
}

/** 首页自动隐藏用：所有标记为「看过」的条目，只带标题/年份/ID */
export async function doubanWatched(): Promise<DoubanWatchedResult> {
  const auth = authState()
  if (!auth.ok) return { ok: false, items: [], error: auth.error, needLogin: true }
  const { rows, error, needLogin } = await rowsForCard(auth.uid)
  if (error) return { ok: false, items: [], error, needLogin }
  const items: DoubanWatchedItem[] = rows
    .filter((x) => x.st === 'done' && x.it.id)
    .map((x) => ({ id: x.it.id, title: x.it.title, year: shortYear(x.it.year) }))
  return { ok: true, items }
}

/* ------------------------------------------------------------ 写回豆瓣 */

function isAuthBody(j: unknown): boolean {
  const o = j as { code?: number; msg?: string }
  return o?.code === 1000 || o?.msg === 'need_permission'
}

async function ensureCk(sourceCookie: string): Promise<{ ck: string; cookie: string }> {
  if (ckCache && ckCache.source === sourceCookie && Date.now() - ckCache.at < 60 * 60_000) {
    return { ck: ckCache.ck, cookie: withCookie(sourceCookie, 'ck', ckCache.ck) }
  }
  let ck = cookieVal(sourceCookie, 'ck')
  if (!ck) {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 12000)
    try {
      const res = await fetch('https://www.douban.com/', {
        headers: {
          'user-agent': UA_PC,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'accept-language': 'zh-CN,zh;q=0.9',
          cookie: sourceCookie
        },
        redirect: 'follow',
        signal: ctl.signal
      })
      const list =
        typeof (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
          ? (res.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
          : [res.headers.get('set-cookie') || '']
      for (const line of list) {
        const m = /(?:^|,|;\s*)ck=([^;,\n]+)/i.exec(line)
        if (m?.[1] && m[1] !== 'deleted') {
          ck = decodeURIComponent(m[1]).replace(/^"|"$/g, '')
          break
        }
      }
    } catch {
      /* 下面统一报错 */
    } finally {
      clearTimeout(timer)
    }
  }
  if (!ck) throw new DoubanAuthError('豆瓣登录信息里没有 ck，重新登录一次豆瓣')
  ckCache = { source: sourceCookie, ck, at: Date.now() }
  return { ck, cookie: withCookie(sourceCookie, 'ck', ck) }
}

function parseHtmlNumber(html: string, id: string): number | undefined {
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const a = new RegExp(`id=["']${esc}["'][^>]*value=["'](\\d+)["']`, 'i').exec(html)
  const b = new RegExp(`value=["'](\\d+)["'][^>]*id=["']${esc}["']`, 'i').exec(html)
  const v = a?.[1] ?? b?.[1]
  return v === undefined ? undefined : Number(v)
}

function parseHtmlChecked(html: string, id: string): boolean | undefined {
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const tag = new RegExp(`<input[^>]*id=["']${esc}["'][^>]*>`, 'i').exec(html)?.[0]
  if (!tag) return undefined
  return /\bchecked\b/i.test(tag)
}

/** 读取豆瓣当前标记（优先移动端 JSON，失败时退回网页版快照） */
async function fetchCurrent(c: string, id: string): Promise<CurrentInterest | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12000)
  try {
    // 部分账号下移动端 interest 接口会返回 need_permission（即便已登录），
    // 所以移动端失败/鉴权失败时不直接判定掉登录，继续走网页版兜底。
    try {
      const res = await fetch(`https://m.douban.com/rexxar/api/v2/movie/${id}/interest`, {
        headers: {
          'user-agent': UA_PC,
          referer: `https://m.douban.com/movie/subject/${id}/`,
          accept: 'application/json, text/plain, */*',
          'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
          cookie: c
        },
        signal: controller.signal
      })
      if (res.ok) {
        const j = (await res.json()) as RawInterest & { code?: number; msg?: string }
        if (!isAuthBody(j)) {
          if (!j?.status) return { status: 'none', rating: 0, comment: '', tags: [], private: false }
          const rawTags = Array.isArray(j.tags) ? j.tags : []
          return {
            status: normStatus(j.status),
            id: j.id !== undefined ? String(j.id) : undefined,
            rating: Number(j.rating && typeof j.rating === 'object' ? j.rating.value : j.rating ?? 0) || 0,
            comment: String(j.comment ?? ''),
            tags: rawTags.map(String),
            private: Boolean(j.private)
          }
        }
      }
    } catch {
      /* 移动端接口抖动/拒绝时用网页版快照兜底 */
    }
    const res = await fetch(`https://movie.douban.com/j/subject/${id}/interest`, {
      headers: {
        'user-agent': UA_PC,
        referer: `https://movie.douban.com/subject/${id}/`,
        accept: 'application/json, text/javascript, */*; q=0.01',
        'x-requested-with': 'XMLHttpRequest',
        cookie: c
      },
      signal: controller.signal
    })
    if (res.status === 401 || res.status === 403) {
      throw new DoubanAuthError('豆瓣登录过期了，重新登录一次')
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const j = (await res.json()) as {
      interest_status?: string
      html?: string
      tags?: string[]
      my_tags?: string[]
      code?: number
      msg?: string
    }
    if (isAuthBody(j)) throw new DoubanAuthError('豆瓣登录过期了，重新登录一次')
    const st = statusFromWeb(j.interest_status)
    const html = String(j.html ?? '')
    return {
      status: st,
      rating: parseHtmlNumber(html, 'n_rating') ?? 0,
      comment: '',
      tags: Array.isArray(j.my_tags)
        ? j.my_tags.map(String)
        : Array.isArray(j.tags)
          ? j.tags.map(String)
          : [],
      private: parseHtmlChecked(html, 'inp-private') ?? false
    }
  } finally {
    clearTimeout(timer)
  }
}

async function postWebStatus(
  c: string,
  ck: string,
  id: string,
  status: DoubanStatus,
  cur: CurrentInterest | null
): Promise<{ ok: boolean; error?: string }> {
  const params = new URLSearchParams({
    ck,
    comment: cur?.comment ?? '',
    foldcollect: 'F',
    interest: webStatusOf(status),
    rating: cur?.rating ? String(cur.rating) : '',
    tags: (cur?.tags ?? []).join(' ')
  })
  if (cur?.private) params.set('private', 'on')
  const res = await fetch(`https://movie.douban.com/j/subject/${id}/interest`, {
    method: 'POST',
    headers: {
      'user-agent': UA_PC,
      referer: `https://movie.douban.com/subject/${id}/`,
      origin: 'https://movie.douban.com',
      accept: 'application/json, text/javascript, */*; q=0.01',
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'x-requested-with': 'XMLHttpRequest',
      cookie: c
    },
    body: params.toString()
  })
  if (res.status === 401 || res.status === 403) {
    throw new DoubanAuthError('豆瓣登录过期了，重新登录一次')
  }
  const text = await res.text()
  let data: { r?: unknown; msg?: string } | null = null
  try {
    data = JSON.parse(text) as { r?: unknown; msg?: string }
  } catch {
    /* 非 JSON 时交给下面的兜底核验 */
  }
  if (isAuthBody(data)) throw new DoubanAuthError('豆瓣登录过期了，重新登录一次')
  if (res.ok && data && data.r === 0) return { ok: true }
  return {
    ok: false,
    error: data?.msg || (res.ok ? '豆瓣没有返回确认' : `HTTP ${res.status}`)
  }
}

async function postMobileStatus(
  c: string,
  id: string,
  status: DoubanStatus,
  cur: CurrentInterest | null
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`https://m.douban.com/rexxar/api/v2/movie/${id}/interest`, {
    method: 'POST',
    headers: {
      'user-agent': UA_PC,
      referer: `https://m.douban.com/movie/subject/${id}/`,
      origin: 'https://m.douban.com',
      accept: 'application/json, text/plain, */*',
      'content-type': 'application/json',
      'x-requested-with': 'XMLHttpRequest',
      cookie: c
    },
    body: JSON.stringify({
      status,
      rating: cur?.rating || 0,
      comment: cur?.comment || '',
      tags: cur?.tags || [],
      privacy: cur?.private ?? false
    })
  })
  if (res.status === 401 || res.status === 403) {
    throw new DoubanAuthError('豆瓣登录过期了，重新登录一次')
  }
  const text = await res.text()
  type PostResult = { r?: unknown; msg?: string; code?: number; status?: string }
  let data: PostResult | null = null
  try {
    data = JSON.parse(text) as PostResult
  } catch {
    /* ignore */
  }
  if (isAuthBody(data)) throw new DoubanAuthError('豆瓣登录过期了，重新登录一次')
  if (res.ok && data && data.r !== false && !data.msg) return { ok: true }
  return { ok: false, error: data?.msg || (res.ok ? '豆瓣没有返回确认' : `HTTP ${res.status}`) }
}

async function removeWeb(c: string, ck: string, id: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`https://movie.douban.com/subject/${id}/remove`, {
    method: 'POST',
    headers: {
      'user-agent': UA_PC,
      referer: `https://movie.douban.com/subject/${id}/`,
      origin: 'https://movie.douban.com',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      cookie: c
    },
    body: new URLSearchParams({ ck }).toString()
  })
  if (res.status === 401 || res.status === 403) {
    throw new DoubanAuthError('豆瓣登录过期了，重新登录一次')
  }
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
  return { ok: true }
}

async function removeMobile(c: string, ck: string, id: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(
    `https://m.douban.com/rexxar/api/v2/movie/${id}/interest?ck=${encodeURIComponent(ck)}`,
    {
      method: 'DELETE',
      headers: {
        'user-agent': UA_PC,
        referer: `https://m.douban.com/movie/subject/${id}/`,
        accept: 'application/json, text/plain, */*',
        cookie: c
      }
    }
  )
  if (res.status === 401 || res.status === 403) {
    throw new DoubanAuthError('豆瓣登录过期了，重新登录一次')
  }
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
  const text = await res.text()
  if (text) {
    let j: { msg?: string; code?: number } | null = null
    try {
      j = JSON.parse(text) as { msg?: string; code?: number }
    } catch {
      /* 空响应或 HTML 视为成功 */
    }
    if (j) {
      if (isAuthBody(j)) throw new DoubanAuthError('豆瓣登录过期了，重新登录一次')
      if (j.msg) return { ok: false, error: j.msg }
    }
  }
  return { ok: true }
}

function applyLocalCache(id: string, status: StatusValue): void {
  const db = load()
  if (!db.uid) return
  if (status === 'none') {
    const before = db.all.length
    const all = db.all.filter((x) => x.it.id !== id)
    cache = {
      ...db,
      at: 0,
      total: before === all.length ? db.total : Math.max(0, db.total - 1),
      all
    }
    save()
    return
  }
  let hit = false
  const all = db.all.map((x) => {
    if (x.it.id !== id) return x
    hit = true
    return { ...x, st: status, it: { ...x.it, status } }
  })
  // 新标的条目标题/海报还不在本地缓存里，把缓存标记过期，下次进豆瓣页自然重拉
  cache = { ...db, at: hit ? db.at : 0, all }
  save()
}

export async function setDoubanStatus(id: string, status: StatusValue): Promise<DoubanStatusResult> {
  const sid = String(id || '').trim()
  if (!/^\d+$/.test(sid)) return { ok: false, status: 'none', error: '豆瓣条目 ID 无效' }
  if (status !== 'doing' && status !== 'mark' && status !== 'done' && status !== 'none') {
    return { ok: false, status: 'none', error: '豆瓣状态无效' }
  }
  const base = cookie()
  if (!base) return { ok: false, status: 'none', error: '还没登录豆瓣', needLogin: true }
  if (!uidOf(base)) {
    return { ok: false, status: 'none', error: 'Cookie 里没有账号信息，重新登录一次', needLogin: true }
  }
  try {
    const { ck, cookie: c } = await ensureCk(base)
    const cur = await fetchCurrent(c, sid)
    const current = cur?.status ?? 'none'

    if (status === 'none') {
      if (current === 'none') return { ok: true, status: 'none' }
      let lastErr = ''
      try {
        const r = await removeWeb(c, ck, sid)
        if (!r.ok) lastErr = r.error || lastErr
      } catch (e) {
        if (e instanceof DoubanAuthError) throw e
        lastErr = e instanceof Error ? e.message : lastErr
      }
      let after = await fetchCurrent(c, sid).catch(() => null)
      if (after && after.status !== 'none') {
        try {
          const r2 = await removeMobile(c, ck, sid)
          if (!r2.ok) lastErr = r2.error || lastErr
        } catch (e) {
          lastErr = e instanceof Error ? e.message : lastErr
        }
        after = await fetchCurrent(c, sid).catch(() => null)
      }
      if (after && after.status !== 'none') {
        return { ok: false, status: after.status, error: lastErr || '豆瓣没有确认取消标记' }
      }
      applyLocalCache(sid, 'none')
      return { ok: true, status: 'none' }
    }

    let posted = false
    let lastErr = ''
    try {
      const r = await postWebStatus(c, ck, sid, status, cur)
      posted = r.ok
      if (!r.ok) lastErr = r.error || lastErr
    } catch (e) {
      if (e instanceof DoubanAuthError) throw e
      lastErr = e instanceof Error ? e.message : lastErr
    }
    if (!posted) {
      try {
        const r2 = await postMobileStatus(c, sid, status, cur)
        posted = r2.ok
        if (!r2.ok) lastErr = r2.error || lastErr
      } catch (e) {
        lastErr = e instanceof Error ? e.message : lastErr
      }
    }
    if (!posted) {
      // 网络抖动时豆瓣可能其实已经保存，回读一次确认
      const after = await fetchCurrent(c, sid).catch(() => null)
      if (after?.status === status) posted = true
    }
    if (!posted) {
      return { ok: false, status: current, error: lastErr || '同步豆瓣失败' }
    }
    applyLocalCache(sid, status)
    return { ok: true, status }
  } catch (e) {
    const auth = e instanceof DoubanAuthError
    return {
      ok: false,
      status: 'none',
      error: e instanceof Error ? e.message : '同步豆瓣失败',
      needLogin: auth
    }
  }
}

export function resetDoubanUserCache(): void {
  cache = { at: 0, uid: '', total: 0, all: [] }
  allInflight = null
  ckCache = null
  try {
    writeFileSync(file(), JSON.stringify(cache), 'utf8')
  } catch {
    /* 忽略 */
  }
}