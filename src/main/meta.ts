import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ActorInfo, ActorWork, Credit, DoubanComment, DoubanMeta, FilmMeta, RatingHint, TomatoMeta } from '@shared/types'
import { metaKey } from '@shared/metakey'
import { dataDir } from './store'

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
  if (running >= MAX_PARALLEL) await new Promise<void>((r) => (high ? qHigh : qLow).push(r))
  running++
  const wait = gap - (Date.now() - lastAt)
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  lastAt = Date.now()
}

function free(): void {
  running--
  const next = qHigh.shift() ?? qLow.shift()
  if (next) next()
}

async function getText(url: string, referer: string, mobile = false, timeout = 12000): Promise<string> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeout)
  const cookie = url.includes('douban.com') ? doubanCookie() : ''
  try {
    const res = await fetch(url, {
      headers: {
        'user-agent': mobile ? UA_MOBILE : UA_PC,
        referer,
        accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...(cookie ? { cookie } : {})
      },
      signal: ctl.signal
    })
    // 403 / 429 / 5xx 才是被限流或抽风，正常 200（哪怕查不到片）都算通
    noteResult(res.ok)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.text()
  } catch (e) {
    // 带 HTTP 状态码的失败上面已经记过一次，别重复翻倍；网络异常/超时在这里补记
    if (!(e instanceof Error) || !/^HTTP \d/.test(e.message)) noteResult(false)
    throw e
  } finally {
    clearTimeout(timer)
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
async function doubanSearch(name: string): Promise<Cand[]> {
  const html = await getText(
    `https://m.douban.com/search/?query=${encodeURIComponent(name)}`,
    'https://m.douban.com/search/',
    true,
    12000
  )
  const want = normTitle(name)
  const out: Cand[] = []
  for (const seg of html.split('/movie/subject/').slice(1)) {
    const id = /^(\d+)/.exec(seg)?.[1]
    if (!id || out.some((o) => o.id === id)) continue
    const title = decode(/class="subject-title">([^<]+)</.exec(seg)?.[1] ?? '').trim()
    if (!title) continue
    const t = normTitle(title)
    let score = 0
    if (t === want) score = 120
    else if (t.startsWith(want) || want.startsWith(t)) score = 85
    else if (t.includes(want) || want.includes(t)) score = 45
    if (!score) continue
    // 分数写在 data-rating（79.0 这种百分制）或 <span>7.9</span>
    let rating = 0
    const dr = /data-rating="([\d.]+)"/.exec(seg)?.[1]
    if (dr) rating = Math.round((Number(dr) / 10) * 10) / 10
    if (!rating) {
      const p = /<p class="rating">([\s\S]{0,900}?)<\/p>/.exec(seg)?.[1] ?? ''
      const m = /<span>(\d\.\d)<\/span>/.exec(p)?.[1]
      if (m) rating = Number(m)
    }
    out.push({ id, title, score, rating, count: 0 })
  }
  out.sort((a, b) => b.score - a.score)
  return out.slice(0, 4)
}

/* --------------------------------------------------------- 豆瓣：详情页 */

const COUNTRY_RE =
  /^(中国大陆|中国|美国|日本|韩国|英国|法国|德国|中国香港|中国台湾|香港|台湾|印度|泰国|加拿大|澳大利亚|西班牙|意大利|俄罗斯|巴西|墨西哥|瑞典|丹麦|挪威|芬兰|荷兰|比利时|波兰|土耳其|伊朗|以色列|新西兰|阿根廷|智利|奥地利|瑞士|爱尔兰|葡萄牙|希腊|乌克兰|捷克|匈牙利|冰岛|南非|埃及|越南|新加坡|马来西亚|菲律宾|印度尼西亚|巴基斯坦|哥伦比亚|秘鲁|罗马尼亚|保加利亚|塞尔维亚|克罗地亚|斯洛文尼亚|斯洛伐克|立陶宛|拉脱维亚|爱沙尼亚|卢森堡|摩纳哥|冰岛)$/

function parseSubject(html: string, id: string): DoubanMeta | null {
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

/** 手机版页面里的影评/短评列表（热门在前） */
function parseComments(html: string, limit = 12): DoubanComment[] {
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

async function tomatoLookup(queries: string[], year: string): Promise<TomatoMeta | null> {
  const wantYear = yearOf(year)
  for (const q of queries.slice(0, 2)) {
    try {
      const html = await getText(
        `https://www.rottentomatoes.com/search?search=${encodeURIComponent(q)}`,
        'https://www.rottentomatoes.com/',
        false,
        12000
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
  try {
    const cands = await doubanSearch(name)
    // 精确同名优先，最多核对两部（同名不同年份的重拍片要挑对）
    const tries = cands.filter((c) => c.score >= 85).slice(0, 2)
    if (!tries.length && cands.length) tries.push(cands[0])
    let best: { meta: DoubanMeta; comments: DoubanComment[]; diff: number } | null = null
    for (const c of tries) {
      const html = await getText(
        `https://m.douban.com/movie/subject/${c.id}/`,
        `https://m.douban.com/movie/subject/${c.id}/`,
        true,
        12000
      )
      const parsed = parseSubject(html, c.id)
      if (!parsed) continue
      const py = Number(parsed.year) || 0
      const diff = wantYear && py ? Math.abs(py - wantYear) : 0
      if (!best || diff < best.diff) best = { meta: parsed, comments: parseComments(html), diff }
      if (diff <= 1) break
    }
    // 年份差太远说明是另一部同名片，宁可不给分
    if (best && (!wantYear || best.diff <= 3)) {
      douban = best.meta
      comments = best.comments
    }
  } catch {
    /* 豆瓣挂了就只留烂番茄 */
  }

  let tomato: TomatoMeta | undefined
  if (douban) {
    const queries = asciiCandidates(name, douban.originalTitle, douban.aka)
    if (queries.length) {
      try {
        const t = await tomatoLookup(queries, douban.year || year)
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

export async function metaDetail(name: string, year: string): Promise<FilmMeta | null> {
  const key = metaKey(name, year)
  const hit = load()[key]
  if (hit && Date.now() - hit.at < TTL) return hit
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
  const q = encodeURIComponent(name)
  // 新版分类型接口不要求登录；老接口带 cookie 时作兜底
  const urls = [
    `https://m.douban.com/rexxar/api/v2/search/movie?q=${q}&for_mobile=1`,
    `https://m.douban.com/rexxar/api/v2/search?q=${q}&type=movie&for_mobile=1`
  ]
  const want = normTitle(name)
  let best = ''
  let bestScore = -1
  for (const url of urls) {
    try {
      const raw = await getText(url, 'https://m.douban.com/search/', true, 8000)
      const data = JSON.parse(raw) as any
      const items: any[] = data?.subjects?.items ?? data?.items ?? []
      for (const it of items) {
        const t = it?.target
        if (!t || (it?.target_type && it?.target_type !== 'movie')) continue
        const id = String(t.id ?? '')
        const title = String(t.title ?? '')
        if (!/^\d+$/.test(id) || !title) continue
        const nt = normTitle(title)
        let sc = 0
        if (nt === want) sc = 100
        else if (nt.includes(want) || want.includes(nt)) sc = 50
        if (!sc) continue
        if (year && String(t.year ?? '') === String(year)) sc += 40
        const votes = Number(t?.rating?.count ?? 0) || 0
        if (votes > 0) sc += Math.min(20, Math.log10(votes))
        if (sc > bestScore) {
          bestScore = sc
          best = id
        }
      }
      if (best) return best
    } catch {
      /* 换下一个接口 */
    }
  }
  return best
}

export async function metaCredits(subjectId: string, name = '', year = ''): Promise<CreditsResult> {
  let id = String(subjectId ?? '').trim()
  if (!/^\d+$/.test(id)) {
    if (!name) return { directors: [], actors: [] }
    // 不走全局慢队列：演员表只发 1~2 个请求，跟在豆瓣详情页 12s 超时后面等太久
    id = await subjectIdBySearch(name, year)
  }
  if (!/^\d+$/.test(id)) return { directors: [], actors: [] }
  const hit = creditsCache.get(id)
  if (hit && Date.now() - hit.at < CAST_TTL) return hit.data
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
    const out: CreditsResult = { directors, actors }
    creditsCache.set(id, { at: Date.now(), data: out })
    return out
  } catch {
    return { directors: [], actors: [] }
  }
}

/** 演员详情 + 出演作品：作品按「出名程度」（豆瓣评价人数）从高到低排 */
export async function metaActor(actorId: string): Promise<ActorInfo | null> {
  const id = String(actorId ?? '').trim()
  if (!/^\d+$/.test(id)) return null
  const hit = actorCache.get(id)
  if (hit && Date.now() - hit.at < CAST_TTL) return hit.data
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
    const out: ActorInfo = {
      id,
      name: String(info?.title ?? '').trim(),
      latin: String(info?.latin_title ?? '').trim(),
      avatar,
      info: infoPairs,
      works: works.slice(0, 60)
    }
    actorCache.set(id, { at: Date.now(), data: out })
    return out
  } catch {
    actorCache.set(id, { at: Date.now(), data: null })
    return null
  }
}

/** 资料热一下：启动如果别处已经抓到过，直接读缓存 */
export function cachedActor(id: string): ActorInfo | null | undefined {
  return actorCache.get(String(id ?? ''))?.data
}
