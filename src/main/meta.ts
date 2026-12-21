import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ActorInfo, ActorWork, Credit, DoubanComment, DoubanMeta, FilmMeta, RatingHint, TomatoMeta } from '@shared/types'
import { metaKey } from '@shared/metakey'
import { dataDir } from './store'
import { httpGetText } from './net'

/**
 * 影片资料：豆瓣（评分/简介/类型/短评）+ 烂番茄（新鲜度）。
 * 两边都没有公开 API：豆瓣走手机版 HTML（rexxar 的 JSON 接口对同一 IP 限流，
 * 一多就 subject_ip_rate_limit），烂番茄走搜索页。结果全量落盘缓存，
 * 一部片一辈子只查一次，请求串行限速，别把人家惹毛。
 */

const UA_PC =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

/**
 * 影片资料半年内直接读缓存：评分/简介/短评基本不会变，
 * 每次过期都去豆瓣重抓既慢又容易被 403，没必要。
 */
const TTL = 180 * 86400_000
const MAX_ENTRIES = 6000

interface Store {
  [key: string]: FilmMeta
}

let db: Store | null = null
let saveTimer: NodeJS.Timeout | undefined

function file(): string {
  return join(dataDir(), 'meta.json')
}

function load(): Store {
  if (db) return db
  try {
    if (existsSync(file())) db = JSON.parse(readFileSync(file(), 'utf8')) as Store
  } catch {
    db = null
  }
  if (!db) db = {}
  return db
}

function persist(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    const all = load()
    const keys = Object.keys(all)
    if (keys.length > MAX_ENTRIES) {
      keys
        .sort((a, b) => (all[a].at ?? 0) - (all[b].at ?? 0))
        .slice(0, keys.length - MAX_ENTRIES)
        .forEach((k) => delete all[k])
    }
    try {
      mkdirSync(dataDir(), { recursive: true })
      writeFileSync(file(), JSON.stringify(all))
    } catch {
      /* 写不进去就下次再说 */
    }
  }, 1500)
}

/* ------------------------------------------------------------ 豆瓣 Cookie */

let cookieCache: { v: string; at: number } | null = null

/** 豆瓣对未登录 IP 一律回 403 error 004，只有带登录 Cookie 才过得去；用户可在设置里贴 */
function doubanCookie(): string {
  if (cookieCache && Date.now() - cookieCache.at < 30_000) return cookieCache.v
  let v = ''
  try {
    const raw = readFileSync(join(dataDir(), 'settings.json'), 'utf8')
    v = String((JSON.parse(raw) as { doubanCookie?: string }).doubanCookie ?? '').trim()
  } catch {
    /* 没设置文件就当没填 */
  }
  cookieCache = { v, at: Date.now() }
  return v
}

/* ------------------------------------------------------------ 限速小队列 */
let running = 0
/** 详情页优先插队，海报角标慢慢排队，否则点开一部片要等 40 张卡查完 */
const qHigh: (() => void)[] = []
const qLow: (() => void)[] = []
/** 并发 2 条、间隔 900ms：豆瓣登录墙（error 004）一冲就封，宁可慢也别把 IP 打进黑屋 */
const GAP_MIN = 900
const GAP_MAX = 5000
let gap = GAP_MIN
let lastAt = 0
let okStreak = 0
const MAX_PARALLEL = 2

/** 被限流就把节奏放慢，连续成功再慢慢收回（自适应，不用人工盯） */
function noteResult(ok: boolean): void {
  if (!ok) {
    okStreak = 0
    gap = Math.min(GAP_MAX, Math.round(gap * 1.7))
    return
  }
  okStreak++
  if (okStreak >= 2) {
    okStreak = 0
    gap = Math.max(GAP_MIN, Math.round(gap * 0.9))
  }
}

async function slot(high = false): Promise<void> {
  // 低优先级（首页角标预热）最多占 1 条并发，始终给详情页留一条通道，避免详情等在慢请求后面
  const limit = high ? MAX_PARALLEL : MAX_PARALLEL - 1
  while (running >= limit) await new Promise<void>((r) => (high ? qHigh : qLow).push(r))
  running++
  const cap = high ? Math.min(gap, 1800) : Math.max(gap, 3500)
  const wait = cap - (Date.now() - lastAt)
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  lastAt = Date.now()
}

function free(): void {
  running--
  if (qHigh.length && running < MAX_PARALLEL) {
    qHigh.shift()!()
    return
  }
  if (qLow.length && running < MAX_PARALLEL - 1) qLow.shift()!()
}

async function getText(url: string, referer: string, mobile = false, timeout = 12000): Promise<string> {
  const cookie = url.includes('douban.com') ? doubanCookie() : ''
  try {
    const body = await httpGetText(url, {
      timeout,
      headers: {
        'user-agent': mobile ? UA_MOBILE : UA_PC,
        referer,
        accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...(cookie ? { cookie } : {})
      }
    })
    noteResult(true)
    return body
  } catch (e) {
    // 带 HTTP 状态码的失败上面已经记过一次，别重复翻倍；网络异常/超时在这里补记
    if (!(e instanceof Error) || !/^HTTP \d/.test(e.message)) noteResult(false)
    throw e
  }
}

/* ------------------------------------------------------------- HTML 小工具 */

function decode(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))
}

function text(html: string): string {
  return decode(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
  ).trim()
}

function normTitle(s: string): string {
  return s
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’()（）[\]【】]/g, '')
    .replace(/第[一二三四五六七八九十\d]+季/g, '')
    .toLowerCase()
}

/* ------------------------------------------------------------ 豆瓣：搜索 */

interface Cand {
  id: string
  title: string
  year: string
  score: number
  /** 搜索结果里就带着评分，拿角标不用再进详情页 */
  rating: number
  count: number
}

function yearOf(raw: string): number {
  const n = Number(raw) || 0
  const thisYear = new Date().getFullYear()
  // 采集站给的年份经常是抓取年份（今年），这种就别拿来比了
  return n >= 1900 && n <= thisYear ? n : 0
}

/** 手机版搜索结果页带 id + 标题；json 那个 suggest 接口现在对本机 IP 一律回空数组 */
/** 解析 rexxar 搜索 JSON：电影结果在 subjects.items，部分旧接口在 items */
function parseSearchCands(data: any, want: string): Cand[] {
  const items: any[] = []
  if (Array.isArray(data?.subjects?.items)) items.push(...data.subjects.items)
  if (Array.isArray(data?.items)) items.push(...data.items)
  if (Array.isArray(data?.contents?.items)) items.push(...data.contents.items)
  const out: Cand[] = []
  const seen = new Set<string>()
  for (const it of items) {
    const t = it?.target
    if (!t) continue
    const tt = String(it?.target_type ?? '')
    if (tt && tt !== 'movie') continue
    const uri = String(t.uri ?? '')
    if (!tt && uri && !uri.includes('/movie/')) continue
    const id = String(t.id ?? '')
    const title = String(t.title ?? '').trim()
    if (!/^\d+$/.test(id) || !title || seen.has(id)) continue
    seen.add(id)
    const nt = normTitle(title)
    let score = 0
    if (nt === want) score = 120
    else if (nt.startsWith(want) || want.startsWith(nt)) score = 85
    else if (nt.includes(want) || want.includes(nt)) score = 45
    if (!score) continue
    out.push({
      id,
      title,
      year: String(t.year ?? '').trim(),
      score,
      rating: Number(t?.rating?.value ?? 0) || 0,
      count: Number(t?.rating?.count ?? 0) || 0
    })
  }
  out.sort((a, b) => b.score - a.score || b.count - a.count)
  return out.slice(0, 4)
}

function doubanSearchCk(): string {
  const m = /(?:^|;\s*)ck=([^;]+)/i.exec(doubanCookie())
  return m ? m[1].trim().replace(/^"|"$/g, '') : ''
}

async function doubanSearch(name: string): Promise<Cand[]> {
  const want = normTitle(name)
  const q = encodeURIComponent(name)
  const ck = doubanSearchCk()
  const ckParam = ck ? `&ck=${encodeURIComponent(ck)}` : ''
  // 专用 /search/movie 近年频繁返回 need_login；通用搜索接口带上 Cookie 里的 ck 才放行
  const urls = [
    `https://m.douban.com/rexxar/api/v2/search?q=${q}&type=movie${ckParam}`,
    `https://m.douban.com/rexxar/api/v2/search/movie?q=${q}&for_mobile=1${ckParam}`
  ]
  let lastErr: unknown = null
  for (const url of urls) {
    try {
      const raw = await getText(url, 'https://m.douban.com/search/', true, 6000)
      const out = parseSearchCands(JSON.parse(raw), want)
      if (out.length) return out
    } catch (e) {
      lastErr = e
    }
  }
  if (lastErr) throw lastErr
  return []
}

/* --------------------------------------------------------- 豆瓣：详情页 */

const COUNTRY_RE =
  /^(中国大陆|中国|美国|日本|韩国|英国|法国|德国|中国香港|中国台湾|香港|台湾|印度|泰国|加拿大|澳大利亚|西班牙|意大利|俄罗斯|巴西|墨西哥|瑞典|丹麦|挪威|芬兰|荷兰|比利时|波兰|土耳其|伊朗|以色列|新西兰|阿根廷|智利|奥地利|瑞士|爱尔兰|葡萄牙|希腊|乌克兰|捷克|匈牙利|冰岛|南非|埃及|越南|新加坡|马来西亚|菲律宾|印度尼西亚|巴基斯坦|哥伦比亚|秘鲁|罗马尼亚|保加利亚|塞尔维亚|克罗地亚|斯洛文尼亚|斯洛伐克|立陶宛|拉脱维亚|爱沙尼亚|卢森堡|摩纳哥|冰岛)$/

export function parseSubject(html: string, id: string): DoubanMeta | null {
  const title = /<div class="sub-title">([^<]+)<\/div>/.exec(html)?.[1]
  if (!title) return null
  const titleText = decode(title.trim())
  const original = decode(/<div class="sub-original-title">([^<]+)<\/div>/.exec(html)?.[1]?.trim() ?? '')

  const metaRaw = /<div class="sub-meta">([\s\S]{0,400}?)<\/div>/.exec(html)?.[1] ?? ''
  const metaText = text(metaRaw)
  const parts = metaText
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)

  const countries: string[] = []
  const genres: string[] = []
  const durations: string[] = []
  let pubdate = ''
  let metaYear = ''
  for (const p of parts) {
    if (/^片长/.test(p)) durations.push(p.replace(/^片长/, '').trim())
    else if (/上映/.test(p)) {
      const d = (p.match(/\d{4}(-\d{2}(-\d{2})?)?/) ?? [])[0] ?? ''
      if (d) pubdate = d
      if (!metaYear && d.length >= 4) metaYear = d.slice(0, 4)
    } else if (/^\d{4}$/.test(p)) {
      if (!metaYear) metaYear = p
    } else if (COUNTRY_RE.test(p)) {
      countries.push(p)
    } else if (p.length <= 8) {
      genres.push(p)
    }
  }

  const rating = Number(/itemprop="ratingValue" content="([\d.]+)"/.exec(html)?.[1] ?? 0) || 0
  const count = Number(/itemprop="reviewCount" content="(\d+)"/.exec(html)?.[1] ?? 0) || 0
  const pic = decode(/itemprop="image" content="([^"]+)"/.exec(html)?.[1] ?? '')
  const introBlock = /<section class="subject-intro">[\s\S]*?<div class="bd">([\s\S]*?)<\/div>\s*<\/section>/.exec(
    html
  )?.[1]
  const intro = introBlock ? text(introBlock).replace(/\n+/g, '\n') : ''
  const origYear = /（(\d{4})）/.exec(original)?.[1] ?? ''

  return {
    id,
    title: titleText,
    year: origYear || metaYear,
    rating,
    ratingCount: count,
    stars: Math.round(rating / 2),
    genres,
    countries,
    durations,
    pubdate,
    languages: [],
    directors: [],
    actors: [],
    intro,
    aka: [],
    originalTitle: original.replace(/（\d{4}）$/, '').replace(titleText, '').trim(),
    isTv: /电视剧|剧集/.test(metaText) || /class="sub-title"[^>]*>.*(第.*季|全\d+集)/.test(html),
    url: `https://movie.douban.com/subject/${id}/`,
    pic
  }
}

/** rexxar v2 影片 JSON（m.douban.com 的 HTML 详情页现在对本机 IP 403，改走这个接口） */
function parseSubjectJson(j: any, id: string): DoubanMeta | null {
  if (!j || !j.title) return null
  const tv = Boolean(j.is_tv) || j.type === 'tv'
  const rawRating = Number(j?.rating?.value ?? 0) || 0
  const rating = Math.round(rawRating * 10) / 10
  const ratingCount = Number(j?.rating?.count ?? 0) || 0
  const pickPic = (v: any): string =>
    String(v?.large ?? v?.normal ?? v?.small ?? (typeof v === 'string' ? v : '')).replace(/^http:\/\//, 'https://')
  const creditOf = (raw: any, role: string): Credit => {
    const rawAvatar = raw?.avatar
    const avatar =
      typeof rawAvatar === 'string'
        ? rawAvatar
        : pickPic(rawAvatar?.large ? rawAvatar.large : rawAvatar?.normal ? rawAvatar.normal : rawAvatar?.small)
    const char = String(raw?.character ?? '').trim()
    return {
      name: String(raw?.name ?? '').trim(),
      avatar: avatar ? avatar.replace(/^http:\/\//, 'https://') : undefined,
      role: char ? char.replace(/^饰\s*/, '') : role,
      id: raw?.id !== undefined ? String(raw.id) : undefined,
      latin: String(raw?.latin_name ?? '').trim() || undefined
    }
  }
  const pubRaw = Array.isArray(j.pubdate) ? j.pubdate[0] : j.pubdate
  const pubdate = String(pubRaw ?? '')
  return {
    id: String(j.id ?? id),
    title: String(j.title).trim(),
    year: String(j.year ?? ''),
    rating,
    ratingCount,
    stars: Number(j?.rating?.star_count ?? 0) || Math.round(rating / 2),
    genres: Array.isArray(j.genres) ? j.genres.map(String) : [],
    countries: Array.isArray(j.countries) ? j.countries.map(String) : [],
    durations: Array.isArray(j.durations) ? j.durations.map(String) : [],
    pubdate,
    languages: Array.isArray(j.languages) ? j.languages.map(String) : [],
    directors: (Array.isArray(j.directors) ? j.directors : []).map((x: any) => creditOf(x, '导演')).filter((x: Credit) => x.name),
    actors: (Array.isArray(j.actors) ? j.actors : []).map((x: any) => creditOf(x, '演员')).filter((x: Credit) => x.name),
    intro: String(j.intro ?? ''),
    aka: Array.isArray(j.aka) ? j.aka.map(String) : [],
    originalTitle: String(j.original_title ?? ''),
    isTv: tv,
    url: `https://movie.douban.com/subject/${String(j.id ?? id)}/`,
    pic: pickPic(j.pic) || String(j.cover_url ?? '').replace(/^http:\/\//, 'https://')
  }
}

/** 热门短评：rexxar interests 接口（HTML 详情页 403 后的替代来源） */
async function fetchInterestsComments(id: string, limit = 12): Promise<DoubanComment[]> {
  try {
    const raw = await getText(
      `https://m.douban.com/rexxar/api/v2/movie/${id}/interests?count=${limit}&start=0&order_by=hot`,
      `https://m.douban.com/movie/subject/${id}/`,
      true,
      10000
    )
    const data = JSON.parse(raw) as any
    const list: any[] = Array.isArray(data?.interests) ? data.interests : []
    const out: DoubanComment[] = []
    for (const it of list) {
      const text = String(it?.comment ?? '').trim()
      if (!text) continue
      const u = it?.user ?? {}
      out.push({
        user: String(u?.name ?? '豆瓣用户').trim(),
        avatar: String(u?.avatar ?? '').replace(/^http:\/\//, 'https://'),
        rating: Number(it?.rating?.value ?? 0) || 0,
        text,
        votes: Number(it?.vote_count ?? 0) || 0,
        at: String(it?.create_time ?? '').slice(0, 10),
        source: '豆瓣'
      })
      if (out.length >= limit) break
    }
    return out
  } catch {
    return []
  }
}

/** 手机版页面里的影评/短评列表（热门在前） */
export function parseComments(html: string, limit = 12): DoubanComment[] {
  const out: DoubanComment[] = []
  const blocks = html.split('class="user-info"').slice(1)
  for (const b of blocks) {
    if (out.length >= limit) break
    const user = decode(/class="user-name">([^<]+)</.exec(b)?.[1] ?? '').trim()
    if (!user) continue
    const avatar = decode(/<img src="([^"]+)"/.exec(b)?.[1] ?? '')
    const rating = Math.round((Number(/data-rating="(\d+)"/.exec(b)?.[1] ?? 0) || 0) / 20)
    const at = (/class="date">([^<]+)</.exec(b)?.[1] ?? '').trim()
    const head = decode(/<h3>([\s\S]*?)<\/h3>/.exec(b)?.[1] ?? '').trim()
    const abs = text(/class="abstract[^"]*">([\s\S]*?)<\/p>/.exec(b)?.[1] ?? '')
    const infoRaw = /class="info">([^<]+)</.exec(b)?.[1] ?? ''
    const votes = Number((infoRaw.match(/(\d+)\s*有用/) ?? [])[1] ?? 0) || 0
    const body = [head, abs].filter(Boolean).join('　')
    if (!body) continue
    out.push({ user, avatar, rating, text: body, votes, at })
  }
  return out
}

/* ---------------------------------------------------------------- 烂番茄 */

function asciiCandidates(name: string, original: string, aka: string[]): string[] {
  const out: string[] = []
  if (/^[\x20-\x7e]+$/.test(original)) out.push(original)
  for (const a of aka) if (/^[\x20-\x7e]+$/.test(a)) out.push(a)
  if (/^[\x20-\x7e]+$/.test(name)) out.push(name)
  return [...new Set(out.map((s) => s.trim()).filter((s) => s.length > 1))]
}

async function tomatoLookup(queries: string[], year: string, timeout = 8000): Promise<TomatoMeta | null> {
  const wantYear = yearOf(year)
  for (const q of queries.slice(0, 2)) {
    try {
      const html = await getText(
        `https://www.rottentomatoes.com/search?search=${encodeURIComponent(q)}`,
        'https://www.rottentomatoes.com/',
        false,
        timeout
      )
      interface Row {
        score: number
        year: number
        slug: string
        title: string
      }
      const parsed: Row[] = []
      for (const row of html.split('search-page-media-row').slice(1)) {
        const score = /tomatometer-score="(\d+)"/.exec(row)?.[1]
        const yr = /release-year="(\d{4})"/.exec(row)?.[1] ?? ''
        const slug = /href="https:\/\/www\.rottentomatoes\.com(\/m\/[^"]+)"/.exec(row)?.[1] ?? ''
        const t = decode(/alt="([^"]+)"/.exec(row)?.[1] ?? '')
        if (!score || !slug) continue
        parsed.push({ score: Number(score), year: Number(yr) || 0, slug, title: t })
      }
      if (!parsed.length) continue
      const want = normTitle(q)
      const scored = parsed.map((r) => {
        const t = normTitle(r.title)
        let score = t === want ? 100 : t.includes(want) || want.includes(t) ? 55 : 0
        if (wantYear && r.year) score += r.year === wantYear ? 25 : Math.max(0, 12 - Math.abs(r.year - wantYear) * 4)
        return { r, score }
      })
      scored.sort((a, b) => b.score - a.score)
      const best = scored[0]
      // 名字对不上多半是别的片，宁可没有
      if (!best || best.score < 55 || best.r.score <= 0) continue
      return {
        title: best.r.title || q,
        year: String(best.r.year || ''),
        critics: best.r.score,
        url: `https://www.rottentomatoes.com${best.r.slug}`
      }
    } catch {
      /* 换下一个名字 */
    }
  }
  return null
}

/** 只查新鲜度：中文片名番茄搜不到，靠别名里的英文原名（采集站 vod_sub 里常带） */
async function tomatoScore(name: string, year: string, sub = ''): Promise<RatingHint | null> {
  const queries = enQueries(name, sub)
  if (!queries.length) return null
  const t = await tomatoLookup(queries, year)
  if (!t || !t.critics) return null
  return { key: metaKey(name, year), tomato: t.critics }
}

/** 从片名 + 别名里挑出可能被烂番茄认识的写法：带空格、有英文的优先，拼音串丢弃 */
function enQueries(name: string, sub: string): string[] {
  const out: string[] = []
  const push = (raw: string): void => {
    const t = raw.replace(/[（(][^）)]*[）)]/g, ' ').replace(/\s+/g, ' ').trim()
    if (t.length < 2) return
    if (!/[A-Za-z]{2,}/.test(t)) return
    // 纯拼音（yinghuochongzhihun 这种）番茄也认不出，别浪费请求
    if (!/\s/.test(t) && /^[a-z]{12,}$/.test(t)) return
    out.push(t)
  }
  // 按分号切开是理想情况；采集站经常直接空格串起来，英文原名就埋在中间
  for (const part of sub.split(/\s*[/|｜]\s*/)) push(part)
  for (const m of sub.match(/[A-Za-z][A-Za-z0-9'&!.:\-, ]{2,}/g) ?? []) push(m)
  for (const m of name.match(/[A-Za-z][A-Za-z0-9'&!.:\-, ]{2,}/g) ?? []) push(m)
  push(name)
  const uniq = [...new Set(out.map((s) => s.replace(/[,.\-:]+$/, '').trim()).filter(Boolean))]
  // 越像正式英文片名（词多、有大写开头）越靠前
  const rank = (s: string): number => s.split(' ').length * 10 + (/^[A-Z]/.test(s) ? 5 : 0)
  return uniq.sort((a, b) => rank(b) - rank(a)).slice(0, 3)
}

/* ------------------------------------------------------------------ 查询 */

const inflight = new Map<string, Promise<FilmMeta>>()

async function fetchMeta(name: string, year: string): Promise<FilmMeta> {
  const key = metaKey(name, year)
  const wantYear = yearOf(year)
  let douban: DoubanMeta | undefined
  let comments: DoubanComment[] = []
  let skipTomato = false
  try {
    const cands = await doubanSearch(name)
    // 精确同名优先，最多核对两部（同名不同年份的重拍片要挑对）
    const tries = cands.filter((c) => c.score >= 85).slice(0, 2)
    if (!tries.length && cands.length) tries.push(cands[0])
    let best: { meta: DoubanMeta; comments: DoubanComment[]; diff: number; partial: boolean } | null = null
    for (const c of tries) {
      let parsed: DoubanMeta | null = null
      let cmts: DoubanComment[] = []
      let partial = false
      // 首选 rexxar v2 JSON（HTML 详情页现在对本机 IP 403，不再花十几秒等它）
      try {
        const raw = await getText(
          `https://m.douban.com/rexxar/api/v2/movie/${c.id}`,
          `https://m.douban.com/movie/subject/${c.id}/`,
          true,
          10000
        )
        parsed = parseSubjectJson(JSON.parse(raw), c.id)
      } catch {
        /* 详情接口抖动时用搜索结果里的 id/评分兜底，至少评分和演职员入口还能用 */
      }
      if (parsed) {
        cmts = await fetchInterestsComments(c.id)
      } else {
        partial = true
        const stars = Math.round(c.rating)
        parsed = {
          id: c.id,
          title: c.title,
          year: c.year,
          rating: c.rating,
          ratingCount: c.count,
          stars,
          genres: [],
          countries: [],
          durations: [],
          pubdate: '',
          languages: [],
          directors: [],
          actors: [],
          intro: '',
          aka: [],
          originalTitle: '',
          isTv: false,
          url: `https://movie.douban.com/subject/${c.id}/`,
          pic: ''
        }
      }
      const py = Number(parsed.year) || 0
      const diff = wantYear && py ? Math.abs(py - wantYear) : 0
      if (!best || diff < best.diff) best = { meta: parsed, comments: cmts, diff, partial }
      if (diff <= 1) break
    }
    // 年份差太远说明是另一部同名片，宁可不给分
    if (best && (!wantYear || best.diff <= 3)) {
      douban = best.meta
      comments = best.comments
      if (best.partial) skipTomato = true
      // 详情页实测能通说明风控已解除，别让海报角标还继续等冷却
      if (doubanBlockedUntil) {
        doubanBlockedUntil = 0
        doubanStrikes = 0
        saveCool()
      }
    }
  } catch (e) {
    if (/HTTP 403|HTTP 429/.test(e instanceof Error ? e.message : String(e))) blockDouban()
    /* 豆瓣挂了就只留烂番茄 */
  }

  let tomato: TomatoMeta | undefined
  if (douban && !skipTomato) {
    const queries = asciiCandidates(name, douban.originalTitle, douban.aka)
    if (queries.length) {
      try {
        // 详情页不被烂番茄拖住：只试一个写法、最多等 3.5 秒，拿不到就先出豆瓣资料
        const t = await tomatoLookup(queries.slice(0, 1), douban.year || year, 3500)
        if (t) tomato = t
      } catch {
        /* ignore */
      }
    }
  }

  const meta: FilmMeta = {
    key,
    name,
    // 采集站的年份常是抓取年份，存豆瓣的年份更靠谱
    year: douban?.year || year,
    douban,
    tomato,
    comments: comments.length ? comments : undefined,
    at: Date.now()
  }
  load()[key] = meta
  persist()
  const h = hintOf(meta)
  if (h) putScore(h)
  return meta
}

/** 只读本地缓存，不发网络请求（卡片右键豆瓣标记先走它拿 douban id） */
export function metaCached(name: string, year: string): FilmMeta | null {
  return load()[metaKey(name, year)] ?? null
}

export async function metaDetail(name: string, year: string): Promise<FilmMeta | null> {
  const key = metaKey(name, year)
  const hit = load()[key]
  // 只有查到了实质资料的才走半年缓存；空结果（限流/瞬断）不直接返回，下次打开详情页还能重试补全
  if (hit && (hit.douban || hit.tomato) && Date.now() - hit.at < TTL) return hit
  const job = inflight.get(key)
  if (job) return job
  const p = (async (): Promise<FilmMeta> => {
    await slot(true)
    try {
      return await fetchMeta(name, year)
    } finally {
      free()
      inflight.delete(key)
    }
  })()
  inflight.set(key, p)
  return p
}

/**
 * 首页「今日精选」的横版剧照：
 * 豆瓣图片接口里同名条目既有竖版海报也有横版剧照，这里按宽高比筛横图，
 * 统一走带 Referer 的 /l/ 大图地址（实测横图多为 1200×796 / 1600×1080），
 * 查到后写回豆瓣元数据缓存，下一轮同片不用再查。
 */
export async function metaBackdrop(
  name: string,
  year: string
): Promise<{ id: string; still: string; rating: number; genres: string[] } | null> {
  const key = metaKey(name, year)
  const cached = load()[key]
  // 已经拿到过横图就直接用本地缓存，哪怕豆瓣正在风控冷却，也别让缓存图跟着一起消失
  if (cached?.douban?.still) {
    return {
      id: cached.douban.id,
      still: cached.douban.still,
      rating: cached.douban.rating,
      genres: cached.douban.genres ?? []
    }
  }
  // 整域风控冷却期间直接让位给采集站/TMDB/AniList/必应兜底，别继续撞豆瓣
  if (!doubanCookie() && Date.now() < doubanBlockedUntil) return null
  let meta: FilmMeta | null = cached?.douban ? cached : await metaDetail(name, year)
  if (!meta?.douban?.id) return null
  const id = String(meta.douban.id)
  const photoUrls = [
    `https://m.douban.com/rexxar/api/v2/movie/${id}/photos?type=R&count=40&start=0`,
    `https://m.douban.com/rexxar/api/v2/tv/${id}/photos?type=R&count=40&start=0`
  ]
  try {
    let best: { id: string; score: number } | null = null
    for (const url of photoUrls) {
      try {
        const raw = await getText(
          url,
          `https://m.douban.com/movie/subject/${id}/`,
          true,
          10000
        )
        const data = JSON.parse(raw) as { photos?: any[] }
        for (const p of data?.photos ?? []) {
          const pid = String(p?.id ?? '').trim()
          const large = p?.image?.large
          const w = Number(large?.width) || 0
          const h = Number(large?.height) || 0
          if (!pid || !w || !h) continue
          const ratio = w / h
          // 只要横图：明显宽于 4:3，太窄的横图铺满 Hero 会裁掉大半张脸
          if (ratio < 1.42 || h < 260) continue
          const score = w * h * (ratio >= 1.6 ? 1.35 : 1) * (p?.description ? 1.06 : 1)
          if (!best || score > best.score) best = { id: pid, score }
        }
        if (best) break
      } catch {
        /* 电影接口没数据时继续试剧集接口 */
      }
    }
    if (best) {
      const file = best.id.startsWith('p') ? best.id : `p${best.id}`
      const still = `https://img3.doubanio.com/view/photo/l/public/${file}.jpg`
      const db = load()
      const record = db[key] ?? meta
      record.douban = { ...(record.douban as DoubanMeta), still }
      db[key] = record
      persist()
      return {
        id,
        still,
        rating: record.douban.rating,
        genres: record.douban.genres ?? []
      }
    }
  } catch {
    /* 剧照拿不到就不垫横图，前端还有海报模糊兜底 */
  }
  return {
    id,
    still: '',
    rating: meta.douban.rating,
    genres: meta.douban.genres ?? []
  }
}

function hintOf(meta: FilmMeta): RatingHint | null {
  const out: RatingHint = { key: meta.key }
  if (meta.douban && meta.douban.rating > 0) {
    out.douban = meta.douban.rating
    out.doubanCount = meta.douban.ratingCount
  }
  if (meta.tomato && meta.tomato.critics > 0) out.tomato = meta.tomato.critics
  return out.douban || out.tomato ? out : null
}

/* ------------------------------------------------- 海报角标的轻量评分缓存 */

/** 搜索结果里就有分，海报墙靠这个，一次请求搞定一部片 */
interface ScoreStore {
  [key: string]: RatingHint & { at: number }
}
let sdb: ScoreStore | null = null
let sTimer: NodeJS.Timeout | undefined

function sfile(): string {
  return join(dataDir(), 'ratings.json')
}

function loadScores(): ScoreStore {
  if (sdb) return sdb
  try {
    if (existsSync(sfile())) sdb = JSON.parse(readFileSync(sfile(), 'utf8')) as ScoreStore
  } catch {
    sdb = null
  }
  if (!sdb) sdb = {}
  return sdb
}

function saveScores(): void {
  if (sTimer) return
  sTimer = setTimeout(() => {
    sTimer = undefined
    const all = loadScores()
    const ks = Object.keys(all)
    if (ks.length > 12000) {
      ks.sort((a, b) => (all[a].at ?? 0) - (all[b].at ?? 0))
        .slice(0, ks.length - 12000)
        .forEach((k) => delete all[k])
    }
    try {
      mkdirSync(dataDir(), { recursive: true })
      writeFileSync(sfile(), JSON.stringify(all))
    } catch {
      /* ignore */
    }
  }, 1500)
}

function putScore(hint: RatingHint): void {
  loadScores()[hint.key] = { ...hint, at: Date.now() }
  if (baseIndex) {
    const b = baseOf(hint.key)
    const arr = baseIndex.get(b) ?? []
    if (!arr.includes(hint.key)) arr.push(hint.key)
    baseIndex.set(b, arr)
  }
  saveScores()
}

/** 只查分数，不抓详情页：一张卡一次请求 */
async function fetchScore(name: string, year: string, sub = ''): Promise<RatingHint | null> {
  // 填了登录 Cookie 就别让风控冷却挡住——那是没登录才会被 403
  if (doubanCookie()) doubanBlockedUntil = 0
  // 豆瓣整域被风控（error code 004）时别再一部一片去撞墙，直接走番茄兜底
  if (Date.now() >= doubanBlockedUntil) {
    try {
      const cands = await doubanSearch(name)
      // 精确同名优先，其次前缀命中；都没有就算了
      const hit =
        cands.find((c) => c.score >= 120 && c.rating > 0) ?? cands.find((c) => c.score >= 85 && c.rating > 0)
      if (hit) {
        doubanStrikes = 0
        return { key: metaKey(name, year), douban: hit.rating }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      // 004 / 403 是整站风控：越撞越久，退避时间逐次翻倍并落盘，重启也不清零
      if (/HTTP 403|004|HTTP 429/.test(msg)) blockDouban()
    }
  }
  // 豆瓣不通时用烂番茄兜底：拿别名里的英文原名去搜，命中率比中文名高得多
  return tomatoScore(name, year, sub)
}

/** 用户改了 Cookie 或想手动重试时，把豆瓣冷却清零 */
export function resetDoubanCool(): void {
  doubanBlockedUntil = 0
  doubanStrikes = 0
  cookieCache = null
  saveCool()
}

/** 豆瓣风控冷却到什么时候（从磁盘恢复，重启不重置） */
let doubanBlockedUntil = 0
/** 连续被风控的次数：用来把冷却时间往上翻 */
let doubanStrikes = 0

function coolFile(): string {
  return join(dataDir(), 'douban-cool.json')
}

function loadCool(): void {
  try {
    if (!existsSync(coolFile())) return
    const j = JSON.parse(readFileSync(coolFile(), 'utf8')) as { until?: number; strikes?: number }
    doubanBlockedUntil = Number(j.until) || 0
    doubanStrikes = Number(j.strikes) || 0
  } catch {
    /* 文件坏了就当没有 */
  }
}

function saveCool(): void {
  try {
    mkdirSync(dataDir(), { recursive: true })
    writeFileSync(coolFile(), JSON.stringify({ until: doubanBlockedUntil, strikes: doubanStrikes }))
  } catch {
    /* ignore */
  }
}

/** 5 分钟 → 20 分钟 → 1 小时 → 3 小时 → 6 小时封顶 */
const COOL_STEPS = [5, 20, 60, 180, 360]

function blockDouban(): void {
  doubanStrikes = Math.min(COOL_STEPS.length, doubanStrikes + 1)
  const minutes = COOL_STEPS[doubanStrikes - 1] ?? 360
  doubanBlockedUntil = Date.now() + minutes * 60_000
  saveCool()
}

loadCool()

/** 给设置页数据源健康面板看：豆瓣当前有没有 Cookie、是否在风控冷却 */
export function doubanCoolInfo(): { hasCookie: boolean; cooling: boolean; until?: number; strikes?: number } {
  const now = Date.now()
  return {
    hasCookie: Boolean(doubanCookie()),
    cooling: doubanBlockedUntil > now,
    until: doubanBlockedUntil > now ? doubanBlockedUntil : undefined,
    strikes: doubanStrikes
  }
}

/** 片名 → 所有已缓存的 key（采集站年份常是抓取年，同一部片会落成好几个 key） */
let baseIndex: Map<string, string[]> | null = null

function baseOf(key: string): string {
  return key.split('#')[0]
}

function indexOf(): Map<string, string[]> {
  if (baseIndex) return baseIndex
  baseIndex = new Map()
  for (const k of Object.keys(loadScores())) {
    const b = baseOf(k)
    const arr = baseIndex.get(b) ?? []
    arr.push(k)
    baseIndex.set(b, arr)
  }
  return baseIndex
}

/** 海报墙用：只读缓存，命中就回一个 */
export function metaHint(name: string, year: string): RatingHint | null {
  const key = metaKey(name, year)
  const meta = load()[key]
  if (meta && Date.now() - meta.at < TTL) {
    const h = hintOf(meta)
    if (h) return h
  }
  const scores = loadScores()
  const s = scores[key]
  if (s && Date.now() - s.at < TTL) return { key, douban: s.douban, doubanCount: s.doubanCount, tomato: s.tomato }
  // 同片名不同年份：采集站的年份经常是抓取年，别让缓存白存
  const base = baseOf(key)
  const sibs = indexOf().get(base)
  if (sibs?.length) {
    let best: (RatingHint & { at: number }) | null = null
    for (const k of sibs) {
      const c = scores[k]
      if (!c || Date.now() - c.at >= TTL) continue
      if (!c.douban && !c.tomato) continue
      if (!best || (c.douban ?? 0) > (best.douban ?? 0)) best = c
    }
    if (best) return { key, douban: best.douban, doubanCount: best.doubanCount, tomato: best.tomato }
    const m = load()[`${base}#`]
    if (m && Date.now() - m.at < TTL) {
      const h = hintOf(m)
      if (h) return h
    }
  }
  return null
}

/** 列表页一次性把所有已缓存的角标捞出来：只读内存，0 网络，一次 IPC 到位 */
export function metaHints(list: { name: string; year: string }[]): RatingHint[] {
  const out: RatingHint[] = []
  for (const it of list) {
    if (!it?.name) continue
    const h = metaHint(it.name, it.year ?? '')
    if (h) out.push(h)
  }
  return out
}

const touched = new Map<string, number>()
/** 查过但没查到的，隔这么久允许再试一次（豆瓣风控解除后能自动补上，不用重启） */
const RETRY_MS = 30 * 60_000

function alreadyQueued(key: string): boolean {
  const at = touched.get(key)
  if (!at) return false
  if (Date.now() - at < RETRY_MS) return true
  touched.delete(key)
  return false
}

/** 卡片露头时调用：没查过的排队去查，查完通过事件推回去 */
export function metaTouch(name: string, year: string, push: (hint: RatingHint) => void, sub = ''): void {
  const key = metaKey(name, year)
  const got = metaHint(name, year)
  if (got) {
    push(got)
    return
  }
  if (alreadyQueued(key) || inflight.has(key)) return
  touched.set(key, Date.now())
  const full = load()[key]
  // 详情页已经查全过的，等它推
  if (full && Date.now() - full.at < TTL) return
  void (async (): Promise<RatingHint | null> => {
    await slot()
    try {
      return await fetchScore(name, year, sub)
    } finally {
      free()
    }
  })()
    .then((h) => {
      if (!h) return
      putScore(h)
      push(h)
    })
    .catch(() => undefined)
}

/**
 * 整页预热：列表一出来就把还没查过的片名排进低优先级队列。
 * 用户往下滚的时候角标大多已经查好了，不用等他滚到哪查到哪。
 * 一次最多排 WARM_MAX 部——首页一上来几十部一起轰，豆瓣会直接封 IP。
 */
const WARM_MAX = 45

export function metaWarm(
  list: { name: string; year: string; sub?: string }[],
  push: (hint: RatingHint) => void
): number {
  let queued = 0
  for (const it of list) {
    if (queued >= WARM_MAX) break
    if (qLow.length >= 30) break
    if (!it?.name) continue
    const year = it.year ?? ''
    const key = metaKey(it.name, year)
    if (metaHint(it.name, year)) continue
    if (alreadyQueued(key) || inflight.has(key)) continue
    const full = load()[key]
    if (full && Date.now() - full.at < TTL) continue
    touched.set(key, Date.now())
    queued++
    void (async (): Promise<RatingHint | null> => {
      await slot()
      try {
        // 豆瓣整域风控冷却期间别让整页海报预热都去撞烂番茄，把通道留给详情页
        if (Date.now() < doubanBlockedUntil) return null
        return await fetchScore(it.name, year, it.sub ?? '')
      } finally {
        free()
      }
    })()
      .then((h) => {
        if (!h) return
        putScore(h)
        push(h)
      })
      .catch(() => undefined)
  }
  return queued
}

/** 短评：详情页展开时直接读缓存（抓详情页时顺手就存下了） */
export function cachedComments(name: string, year: string): DoubanComment[] {
  const meta = load()[metaKey(name, year)]
  return meta?.comments ?? []
}

/* ------------------------------------------------------------ 猫眼短评 */

const maoyanCommentCache = new Map<string, { at: number; data: DoubanComment[] }>()
const MAOYAN_COMMENT_TTL = 30 * 60_000

function titleNorm(s: string): string {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[\s:：·\-—.。!！?？,，'"“”‘’（）()【】[\]]/g, '')
}

function firstYearOfMovie(x: Record<string, unknown>): number {
  const years: number[] = []
  for (const key of ['rt', 'frt', 'pubDesc']) {
    const raw = String(x[key] ?? '')
    for (const m of raw.matchAll(/(19|20)\d{2}/g)) years.push(Number(m[0]))
  }
  return years.length ? Math.min(...years) : 0
}

async function maoyanMovieId(name: string, year: string): Promise<string> {
  const raw = await httpGetText(
    `https://m.maoyan.com/ajax/search?kw=${encodeURIComponent(name)}&cityId=1&stype=-1`,
    {
      headers: {
        'user-agent': UA_MOBILE,
        referer: 'https://m.maoyan.com/',
        'accept-language': 'zh-CN,zh;q=0.9'
      },
      timeout: 7000
    }
  )
  const data = JSON.parse(raw) as { movies?: { list?: Record<string, unknown>[] } }
  const list = Array.isArray(data?.movies?.list) ? data.movies!.list! : []
  const want = titleNorm(name)
  const wy = yearOf(year)
  let best: { id: string; diff: number; wish: number } | null = null
  for (const it of list) {
    if (titleNorm(String(it.nm ?? '')) !== want) continue
    const id = String(it.id ?? '').trim()
    if (!/^\d+$/.test(id)) continue
    const py = firstYearOfMovie(it)
    const diff = wy && py ? Math.abs(py - wy) : 0
    if (wy && py && diff > 3) continue
    const wish = Number(it.wish ?? 0) || 0
    if (!best || diff < best.diff || (diff === best.diff && wish > best.wish)) {
      best = { id, diff, wish }
    }
  }
  return best?.id ?? ''
}

async function fetchMaoyanComments(name: string, year: string, limit = 12): Promise<DoubanComment[]> {
  const key = `${metaKey(name, year)}`
  const hit = maoyanCommentCache.get(key)
  if (hit && Date.now() - hit.at < MAOYAN_COMMENT_TTL) return hit.data
  try {
    const id = await maoyanMovieId(name, year)
    if (!id) {
      maoyanCommentCache.set(key, { at: Date.now(), data: [] })
      return []
    }
    const raw = await httpGetText(
      `https://m.maoyan.com/mmdb/comments/movie/${id}.json?v=yes&offset=0&limit=${limit}`,
      {
        headers: {
          'user-agent': UA_MOBILE,
          referer: `https://m.maoyan.com/movie/${id}`,
          'accept-language': 'zh-CN,zh;q=0.9'
        },
        timeout: 7000
      }
    )
    const data = JSON.parse(raw) as { cmts?: Record<string, unknown>[]; hcmts?: Record<string, unknown>[] }
    const rawList = [...(Array.isArray(data?.hcmts) ? data.hcmts : []), ...(Array.isArray(data?.cmts) ? data.cmts : [])]
    const seen = new Set<string>()
    const out: DoubanComment[] = []
    for (const c of rawList) {
      const cid = String(c.id ?? '')
      if (cid && seen.has(cid)) continue
      if (cid) seen.add(cid)
      const text = String(c.content ?? '').replace(/\s+/g, ' ').trim()
      if (!text) continue
      out.push({
        user: String(c.nickName ?? c.nick ?? '猫眼用户').trim() || '猫眼用户',
        avatar: String(c.avatarurl ?? '').replace(/^http:\/\//, 'https://'),
        rating: Number(c.score ?? 0) || 0,
        text,
        votes: Number(c.approve ?? 0) || 0,
        at: String(c.time ?? c.startTime ?? '').slice(0, 10),
        source: '猫眼'
      })
      if (out.length >= limit) break
    }
    maoyanCommentCache.set(key, { at: Date.now(), data: out })
    return out
  } catch {
    return []
  }
}

/** 短评多源聚合：豆瓣（随详情缓存）+ 猫眼（按需拉取），交错排列让两边热门都能露出来 */
export async function metaComments(name: string, year: string): Promise<DoubanComment[]> {
  const douban = cachedComments(name, year).map((c) => ({ ...c, source: c.source || '豆瓣' }))
  const maoyan = await fetchMaoyanComments(name, year)
  if (!douban.length) return maoyan
  if (!maoyan.length) return douban
  const out: DoubanComment[] = []
  const max = Math.max(douban.length, maoyan.length)
  for (let i = 0; i < max; i++) {
    if (douban[i]) out.push(douban[i])
    if (maoyan[i]) out.push(maoyan[i])
  }
  return out
}

/* ------------------------------------------------------- 豆瓣：演员表 / 影人 */

export interface CreditsResult {
  directors: Credit[]
  actors: Credit[]
}

const creditsCache = new Map<string, { at: number; data: CreditsResult }>()
const actorCache = new Map<string, { at: number; data: ActorInfo | null }>()
const CAST_TTL = 12 * 60 * 60_000

function personOf(raw: any, fallbackRole = ''): Credit {
  const av = raw?.avatar
  const avatar =
    typeof av === 'string'
      ? av
      : String(av?.large ?? av?.normal ?? av?.small ?? '').replace(/^http:\/\//, 'https://')
  const char = String(raw?.character ?? raw?.simple_character ?? '').trim()
  return {
    name: String(raw?.name ?? '').trim(),
    avatar,
    role: char ? char.replace(/^饰\s*/, '') : fallbackRole,
    id: raw?.id !== undefined ? String(raw.id) : undefined,
    latin: String(raw?.latin_name ?? '').trim() || undefined
  }
}

/** 拉一部片的导演 + 演员（带头像 + 豆瓣影人 ID），结果按片 id 缓存 12 小时 */
async function subjectIdBySearch(name: string, year: string): Promise<string> {
  let cands: Cand[] = []
  try {
    cands = await doubanSearch(name)
  } catch {
    return ''
  }
  let best = ''
  let bestScore = -1
  for (const c of cands) {
    let sc = c.score
    if (year && c.year === String(year)) sc += 40
    if (c.count > 0) sc += Math.min(20, Math.log10(c.count))
    if (sc > bestScore) {
      bestScore = sc
      best = c.id
    }
  }
  return best
}

async function fetchCelebrities(id: string): Promise<CreditsResult | null> {
  try {
    const raw = await getText(
      `https://m.douban.com/rexxar/api/v2/movie/${id}/celebrities?for_mobile=1`,
      `https://m.douban.com/movie/subject/${id}/`,
      true,
      12000
    )
    const data = JSON.parse(raw) as any
    const directors: Credit[] = (Array.isArray(data?.directors) ? data.directors : [])
      .map((x: any) => personOf(x, '导演'))
      .filter((x: Credit) => x.name)
    const actors: Credit[] = (Array.isArray(data?.actors) ? data.actors : [])
      .map((x: any) => personOf(x, '演员'))
      .filter((x: Credit) => x.name)
    if (!directors.length && !actors.length) return null
    return { directors, actors }
  } catch {
    return null
  }
}

/* ------------------------------------------- 多源影人资料（豆瓣之外） */

interface ExternalProfile {
  name: string
  latin: string
  avatar: string
  bio: string
  facts: [string, string][]
  /** 代表作只拿到片名时存字符串 */
  works: string[]
  source: string
}

const externalCache = new Map<string, { at: number; data: ExternalProfile | null }>()
const externalPending = new Map<string, Promise<ExternalProfile | null>>()
const EXTERNAL_TTL = 7 * 24 * 60 * 60_000
const EXTERNAL_FAIL_TTL = 15 * 60_000

function normPersonName(s: string): string {
  return String(s || '')
    .replace(/[\s·•．.\-—_'"“”‘’()（）[\]【】]/g, '')
    .toLowerCase()
}

function httpsUrl(u: unknown): string {
  return String(u ?? '')
    .trim()
    .replace(/&amp;/g, '&')
    .replace(/^http:\/\//, 'https://')
}

function plainText(s: unknown): string {
  return decode(String(s ?? '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

/** 百度百科开放的词条卡片接口：免登录，直接给头像、简介和基本资料 */
async function fetchBaiduBaikeProfile(name: string): Promise<ExternalProfile | null> {
  try {
    const raw = await getText(
      `https://baike.baidu.com/api/openapi/BaikeLemmaCardApi?scope=103&format=json&appid=379020&bk_key=${encodeURIComponent(name)}&bk_length=600`,
      'https://baike.baidu.com/',
      false,
      6500
    )
    const j = JSON.parse(raw) as any
    const title = plainText(j?.title || j?.key || '')
    const baseTitle = title.replace(/[（(].*?[)）]/g, '').trim()
    // 只接受同名/主词条，避免“陈坤”搜到同名词条以外的内容
    if (!baseTitle || normPersonName(baseTitle) !== normPersonName(name)) return null
    if (j?.redirect && j.redirect.redirectTitle && normPersonName(String(j.redirect.redirectTitle)) !== normPersonName(name)) {
      return null
    }
    const avatar = httpsUrl(j?.image || j?.customImg || '')
    const bio = plainText(j?.abstract || '')
    const cards: any[] = Array.isArray(j?.card) ? j.card : []
    const map = new Map<string, string>()
    for (const c of cards) {
      const k = plainText(c?.name)
      const vals = Array.isArray(c?.value) ? c.value : Array.isArray(c?.format) ? c.format : [c?.value]
      const v = plainText(vals.filter(Boolean).join('、'))
      if (k && v && !map.has(k)) map.set(k, v)
    }
    const latin = map.get('外文名') || map.get('英文名') || ''
    const preferred = [
      '外文名',
      '出生日期',
      '出生地',
      '国籍',
      '民族',
      '职业',
      '毕业院校',
      '经纪公司',
      '代表作品',
      '主要成就',
      '身高',
      '血型',
      '星座'
    ]
    const facts: [string, string][] = []
    for (const k of preferred) {
      const v = map.get(k)
      if (v && !facts.some((x) => x[0] === k)) facts.push([k, v])
    }
    // 百科卡片字段因词条而异，前面没凑够再补几个常见字段
    if (facts.length < 4) {
      for (const [k, v] of map) {
        if (facts.length >= 6) break
        if (!facts.some((x) => x[0] === k) && k !== '本名' && k !== '性别') facts.push([k, v])
      }
    }
    const works: string[] = []
    const workText = map.get('代表作品') || map.get('主要作品') || ''
    for (const m of workText.matchAll(/《([^》]{1,32})》/g)) works.push(m[1].trim())
    if (!works.length && workText) {
      for (const part of workText.split(/[、,，]/)) {
        const t = part.replace(/[《》]/g, '').trim()
        if (t) works.push(t)
      }
    }
    return {
      name: title || name,
      latin,
      avatar,
      bio,
      facts,
      works: works.slice(0, 12),
      source: '百度百科'
    }
  } catch {
    return null
  }
}

/** 360 百科兜底：找完全同名的词条文档，解析简介和头像 */
async function fetch360BaikeProfile(name: string): Promise<ExternalProfile | null> {
  try {
    const searchHtml = await getText(
      `https://baike.so.com/search/?q=${encodeURIComponent(name)}`,
      'https://baike.so.com/',
      false,
      6000
    )
    let doc = ''
    const re = /<a[^>]+href=["']([^"']*baike\.so\.com\/doc\/\d+-\d+\.html)["'][^>]*>([\s\S]*?)<\/a>/g
    let m: RegExpExecArray | null
    while ((m = re.exec(searchHtml))) {
      const t = plainText(m[2])
      const base = t.replace(/[（(].*?[)）]/g, '').replace(/_360百科$/, '').trim()
      if (normPersonName(base) === normPersonName(name)) {
        doc = m[1]
        break
      }
    }
    if (!doc) return null
    const page = await getText(doc, 'https://baike.so.com/', false, 6500)
    const titleRaw = /<title>([^<]+)<\/title>/i.exec(page)?.[1] ?? ''
    const title = plainText(titleRaw).replace(/_360百科$/, '').trim()
    if (normPersonName(title.replace(/[（(].*?[)）]/g, '')) !== normPersonName(name)) return null
    const descMatch =
      /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i.exec(page)?.[1] ??
      /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i.exec(page)?.[1] ??
      ''
    const bio = plainText(descMatch)
    const imgMatch =
      /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(page)?.[1] ??
      /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(page)?.[1] ??
      /class=["'][^"']*(?:lemma-picture|summary-pic|lemma-pic)[^"']*["'][\s\S]{0,400}?<img[^>]+src=["']([^"']+)["']/i.exec(
        page
      )?.[1] ??
      ''
    const avatar = /^https?:\/\//i.test(imgMatch) ? httpsUrl(imgMatch) : ''
    if (!avatar && !bio) return null
    return {
      name: title || name,
      latin: '',
      avatar,
      bio,
      facts: [],
      works: [],
      source: '360百科'
    }
  } catch {
    return null
  }
}

/** IMDb 建议接口：外文名查头像与 known-for 代表作（免 API Key） */
async function fetchImdbProfile(query: string): Promise<ExternalProfile | null> {
  const q = String(query ?? '').trim()
  if (!q) return null
  try {
    const raw = await getText(
      `https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(q)}.json`,
      'https://www.imdb.com/',
      false,
      6000
    )
    const j = JSON.parse(raw) as any
    const list: any[] = Array.isArray(j?.d) ? j.d : []
    for (const it of list) {
      if (!String(it?.id ?? '').startsWith('nm')) continue
      const s = String(it?.s ?? '')
      if (!/actor|actress|director|writer|producer/i.test(s)) continue
      const name = String(it?.l ?? '').trim()
      const avatar = httpsUrl(it?.i?.imageUrl ?? '')
      const works: string[] = []
      const m = /(?:actor|actress|director|writer|producer),\s*(.+?)\s*\((\d{4})\)/i.exec(s)
      if (m) works.push(`${m[1].trim()}|${m[2]}`)
      return {
        name,
        latin: name,
        avatar,
        bio: '',
        facts: [],
        works,
        source: 'IMDb'
      }
    }
    return null
  } catch {
    return null
  }
}

/** 必应图片兜底：优先带名字、来自百科/资料页的正脸写真 */
async function fetchBingActorAvatar(name: string): Promise<string> {
  try {
    const html = await getText(
      `https://cn.bing.com/images/async?q=${encodeURIComponent(`${name} 演员 个人资料 照片`)}&first=0&count=18&mmasync=1`,
      'https://cn.bing.com/',
      false,
      6500
    )
    const re = /m="(\{[^"]+\})"/g
    let best = ''
    let bestScore = -99
    let m: RegExpExecArray | null
    const key = normPersonName(name)
    while ((m = re.exec(html))) {
      let j: any
      try {
        j = JSON.parse(decode(m[1]))
      } catch {
        continue
      }
      const t = plainText(j?.t ?? '')
      if (!t || !normPersonName(t).includes(key)) continue
      if (/壁纸|表情包|头像大全|简笔画|漫画/.test(t)) continue
      let sc = 0
      if (/演员|明星|影人|个人资料|写真|简介|百科/.test(t)) sc += 4
      const purl = String(j?.purl ?? '')
      if (/baike\.baidu\.com|baike\.so\.com|douban\.com|weibo\.|zhihu\.com|wikipedia\.org/i.test(purl)) sc += 3
      if (/百度百科|360百科|豆瓣/.test(t)) sc += 3
      const url = httpsUrl(j?.turl || j?.murl || '')
      if (!/^https?:\/\//i.test(url)) continue
      if (sc > bestScore) {
        bestScore = sc
        best = url
      }
    }
    return bestScore > 0 ? best : ''
  } catch {
    return ''
  }
}

async function resolveExternalProfile(name: string, hintLatin = ''): Promise<ExternalProfile | null> {
  const key = normPersonName(name)
  if (!key) return null
  const hit = externalCache.get(key)
  if (hit && Date.now() - hit.at < (hit.data ? EXTERNAL_TTL : EXTERNAL_FAIL_TTL)) return hit.data
  const pending = externalPending.get(key)
  if (pending) return pending
  const job = (async () => {
    let prof = await fetchBaiduBaikeProfile(name)
    if (!prof) prof = await fetch360BaikeProfile(name)
    const imdbQuery = hintLatin || prof?.latin || name
    let imdb: ExternalProfile | null = null
    // 中文名 IMDb 基本搜不到，有外文名再查
    if (/[a-zA-Z]/.test(imdbQuery)) imdb = await fetchImdbProfile(imdbQuery)
    let avatar = prof?.avatar || imdb?.avatar || ''
    if (!avatar) avatar = await fetchBingActorAvatar(name)
    const latin = prof?.latin || imdb?.latin || hintLatin || ''
    const bio = prof?.bio || imdb?.bio || ''
    const facts = prof?.facts ?? []
    const workSet = new Set<string>()
    for (const w of [...(prof?.works ?? []), ...(imdb?.works ?? [])]) {
      if (w) workSet.add(w)
    }
    const works = Array.from(workSet).slice(0, 12)
    if (!avatar && !bio && !facts.length && !works.length && !latin) {
      externalCache.set(key, { at: Date.now(), data: null })
      return null
    }
    const out: ExternalProfile = {
      name: prof?.name || imdb?.name || name,
      latin,
      avatar,
      bio,
      facts,
      works,
      source: prof?.source || imdb?.source || (avatar ? '必应图片' : '网络资料')
    }
    externalCache.set(key, { at: Date.now(), data: out })
    return out
  })()
  externalPending.set(key, job)
  try {
    return await job
  } finally {
    externalPending.delete(key)
  }
}

/** 给详情页演员列表补齐豆瓣没有的头像（百度百科 → 360百科 → IMDb → 必应图片） */
export async function metaPortraits(names: string[]): Promise<Record<string, string>> {
  const uniq = Array.from(new Set((names ?? []).map((n) => String(n ?? '').trim()).filter(Boolean))).slice(0, 40)
  const out: Record<string, string> = {}
  if (!uniq.length) return out
  let idx = 0
  const worker = async (): Promise<void> => {
    while (idx < uniq.length) {
      const name = uniq[idx++]
      const p = await resolveExternalProfile(name)
      if (p?.avatar) out[name] = p.avatar
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, uniq.length) }, () => worker()))
  return out
}

export async function metaCredits(subjectId: string, name = '', year = ''): Promise<CreditsResult> {
  let id = String(subjectId ?? '').trim()
  let searched = false
  if (!/^\d+$/.test(id)) {
    if (!name) return { directors: [], actors: [] }
    // 不走全局慢队列：演员表只发 1~2 个请求，跟在豆瓣详情页 12s 超时后面等太久
    searched = true
    id = await subjectIdBySearch(name, year)
  }
  if (/^\d+$/.test(id)) {
    const hit = creditsCache.get(id)
    if (hit && Date.now() - hit.at < CAST_TTL && (hit.data.actors.length || hit.data.directors.length)) return hit.data
    // 豆瓣偶发 403/限流：同一 id 再试一次，别让一次抖动把整页演职员变成纯文字
    for (let attempt = 0; attempt < 2; attempt++) {
      const got = await fetchCelebrities(id)
      if (got) {
        creditsCache.set(id, { at: Date.now(), data: got })
        return got
      }
      await new Promise((r) => setTimeout(r, 450))
    }
  }
  // 指定 id 拿不到时，用片名重新搜一次别的条目 id 兜底（同名重拍/接口抖动）
  if (name && !searched) {
    const alt = await subjectIdBySearch(name, year)
    if (alt && alt !== id) {
      const got = await fetchCelebrities(alt)
      if (got) {
        creditsCache.set(alt, { at: Date.now(), data: got })
        return got
      }
    }
  }
  return { directors: [], actors: [] }
}

function externalWorks(list: string[]): ActorWork[] {
  return list
    .map((raw, i) => {
      const [title, year = ''] = raw.split('|')
      const t = String(title ?? '').trim()
      return {
        id: `ext-${i}-${normPersonName(t)}`,
        title: t,
        year: String(year ?? '').trim(),
        rating: 0,
        count: 0,
        pic: '',
        roles: [],
        url: ''
      }
    })
    .filter((w) => w.title)
}

function mergeExternal(out: ActorInfo, ext: ExternalProfile | null): void {
  if (!ext) return
  if (!out.avatar && ext.avatar) out.avatar = ext.avatar
  if (!out.latin && ext.latin) out.latin = ext.latin
  if (!out.bio && ext.bio) out.bio = ext.bio
  if (!out.info.length && ext.facts.length) out.info = ext.facts.slice(0, 6)
  if (!out.works.length && ext.works.length) out.works = externalWorks(ext.works)
  if (ext.avatar && out.avatar === ext.avatar && ext.source !== out.source) {
    out.source = `${out.source || '网络资料'} + ${ext.source}`
  }
}

/** 演员详情 + 出演作品：优先豆瓣；豆瓣没 ID/抓不到时用百科、IMDb、必应补齐 */
export async function metaActor(actorId: string, name = '', latin = ''): Promise<ActorInfo | null> {
  const id = /^\d+$/.test(String(actorId ?? '').trim()) ? String(actorId ?? '').trim() : ''
  const cleanName = String(name ?? '').trim()
  const cacheKey = id || `n:${normPersonName(cleanName)}`
  if (!cacheKey || cacheKey === 'n:') return null
  const hit = actorCache.get(cacheKey)
  if (hit && Date.now() - hit.at < (hit.data ? CAST_TTL : 10 * 60_000)) return hit.data
  let out: ActorInfo | null = null
  if (id) {
    try {
      const referer = `https://m.douban.com/movie/celebrity/${id}/`
      const infoRaw = await getText(
        `https://m.douban.com/rexxar/api/v2/celebrity/${id}`,
        referer,
        true,
        12000
      )
      const info = JSON.parse(infoRaw) as any
      const rawWorks: any[] = []
      for (let start = 0; start < 150; start += 50) {
        try {
          const wRaw = await getText(
            `https://m.douban.com/rexxar/api/v2/celebrity/${id}/works?start=${start}&count=50`,
            referer,
            true,
            12000
          )
          const w = JSON.parse(wRaw) as any
          const list = Array.isArray(w?.works) ? w.works : []
          rawWorks.push(...list)
          if (list.length < 50 || rawWorks.length >= Number(w?.total ?? 0)) break
        } catch {
          break
        }
        await new Promise((r) => setTimeout(r, 350))
      }
      const seen = new Set<string>()
      const works: ActorWork[] = []
      for (const it of rawWorks) {
        const w = it?.work
        if (!w) continue
        const wid = String(w.id ?? '')
        if (!wid || seen.has(wid)) continue
        seen.add(wid)
        const cover = w.pic ?? {}
        const pic = String(cover?.normal ?? cover?.large ?? cover?.small ?? '').replace(/^http:\/\//, 'https://')
        const rating = Number(w?.rating?.value ?? 0) || 0
        const count = Number(w?.rating?.count ?? 0) || 0
        works.push({
          id: wid,
          title: String(w.title ?? '').trim(),
          year: String(w.year ?? '').trim(),
          rating,
          count,
          pic,
          roles: Array.isArray(it?.roles) ? it.roles.map((x: any) => String(x)) : [],
          url: String(w.url ?? `https://movie.douban.com/subject/${wid}/`)
        })
      }
      // 评价人数越多越出名；同人数的按评分高的在前
      works.sort((a, b) => b.count - a.count || b.rating - a.rating)
      const infoPairs: [string, string][] = []
      const extraInfo = info?.extra?.info
      if (Array.isArray(extraInfo)) {
        for (const pair of extraInfo) {
          if (Array.isArray(pair) && pair.length >= 2) {
            infoPairs.push([String(pair[0]), String(pair[1])])
          }
        }
      }
      const avatar = String(
        info?.cover_img?.url ?? info?.cover?.large?.url ?? info?.cover?.normal?.url ?? ''
      ).replace(/^http:\/\//, 'https://')
      out = {
        id,
        name: String(info?.title ?? '').trim() || cleanName,
        latin: String(info?.latin_title ?? '').trim() || latin,
        avatar,
        info: infoPairs,
        works: works.slice(0, 60),
        source: '豆瓣'
      }
    } catch {
      out = null
    }
  }
  if (out && (!out.avatar || !out.info.length || !out.works.length)) {
    const ext = await resolveExternalProfile(cleanName || out.name, out.latin || latin)
    mergeExternal(out, ext)
  }
  if (!out) {
    const ext = await resolveExternalProfile(cleanName, latin)
    if (ext) {
      out = {
        id: '',
        name: ext.name || cleanName,
        latin: ext.latin || latin,
        avatar: ext.avatar,
        info: ext.facts.slice(0, 6),
        works: externalWorks(ext.works),
        bio: ext.bio,
        source: ext.source
      }
    }
  }
  if (out) {
    actorCache.set(cacheKey, { at: Date.now(), data: out })
    if (cleanName) actorCache.set(`n:${normPersonName(cleanName)}`, { at: Date.now(), data: out })
  } else {
    actorCache.set(cacheKey, { at: Date.now(), data: null })
  }
  return out
}

/** 资料热一下：启动如果别处已经抓到过，直接读缓存 */
export function cachedActor(id: string): ActorInfo | null | undefined {
  return actorCache.get(String(id ?? ''))?.data
}
