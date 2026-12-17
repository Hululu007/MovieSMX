import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { net, nativeImage } from 'electron'
import type { Vod } from '@shared/types'
import { metaKey } from '@shared/metakey'
import { dataDir } from './store'

/**
 * Hero 横版剧照的外部兜底线路：
 * 1. TMDB（需要用户在设置里填 API Key；走 Electron 网络栈，自动跟随系统代理）
 * 2. AniList（动漫专用，免费无需 Key）
 * 3. 必应图片（宽图筛选 + 域名评分 + 下载验比例，免费无需 Key，作为最后兜底）
 *
 * 结果按「片名#年份」落盘缓存半年，避免每次切分类都重复请求。
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const TTL = 180 * 86400_000
const MAX_ENTRIES = 2000

type BackdropSource = 'tmdb' | 'anilist' | 'bing' | 'baidu'

interface BackdropRecord {
  still: string
  source: BackdropSource
  at: number
}

/** 清掉外部图源里夹带的查询参数：尤其是必应结果里带 api_key 的 TMDB 图片地址 */
export function cleanBackdropUrl(raw: string): string {
  const u = String(raw ?? '').trim()
  if (!u || !/^https?:\/\//i.test(u)) return u
  try {
    const parsed = new URL(u)
    if (/(^|\.)tmdb\.org$/i.test(parsed.hostname)) {
      parsed.search = ''
      parsed.hash = ''
      return parsed.toString()
    }
    return parsed.toString()
  } catch {
    return /tmdb\.org/i.test(u) ? u.split(/[?#]/)[0]! : u
  }
}

interface Store {
  [key: string]: BackdropRecord
}

let db: Store | null = null
/** 失败结果只在内存里放 10 分钟，避免前端轮询时反复请求 TMDB / AniList */
const missCache = new Map<string, number>()

function file(): string {
  return join(dataDir(), 'backdrops.json')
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
  try {
    mkdirSync(dataDir(), { recursive: true })
    const all = load()
    const keys = Object.keys(all)
    if (keys.length > MAX_ENTRIES) {
      keys
        .sort((a, b) => (all[a].at ?? 0) - (all[b].at ?? 0))
        .slice(0, keys.length - MAX_ENTRIES)
        .forEach((k) => delete all[k])
    }
    writeFileSync(file(), JSON.stringify(all), 'utf8')
  } catch {
    /* 写不进去就下次再查 */
  }
}

function cacheGet(key: string): BackdropRecord | null {
  const hit = load()[key]
  if (hit?.still && Date.now() - hit.at < TTL) {
    const still = cleanBackdropUrl(hit.still)
    if (still !== hit.still) {
      hit.still = still
      persist()
    }
    return hit
  }
  return null
}

function cachePut(key: string, still: string, source: BackdropSource): void {
  load()[key] = { still: cleanBackdropUrl(still), source, at: Date.now() }
  persist()
}

function normTitle(s: string): string {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[\s:：·\-—.。,，!！?？'"“”‘’()（）[\]【】]/g, '')
}

function yearOf(s: string | undefined): number {
  const m = String(s ?? '').match(/(19|20)\d{2}/)
  return m ? Number(m[0]) : 0
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
}

/** 采集站 vod_sub 里常有英文/日文原名，中文译名在 AniList/TMDB 搜不到时拿这些再试 */
function searchNamesOf(vod: Vod): string[] {
  const raw = decodeEntities(String(vod.sub ?? ''))
  const aliases = raw
    .split(/[/｜|]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && s.length <= 80 && s !== vod.name.trim())
  // 优先拉丁/日文字符的别名：AniList 对英文原名和日文原名命中率最高
  aliases.sort((a, b) => {
    const score = (s: string): number => (/^[\x20-\x7e]+$/.test(s) ? 2 : /[\u3040-\u30ff]/.test(s) ? 1 : 0)
    return score(b) - score(a)
  })
  return [...new Set([vod.name.trim(), ...aliases].filter(Boolean))].slice(0, 5)
}

/** 搜索用片名变体：原名、采集站别名、冒号后的核心片名（如「最后的守夜人」） */
function searchQueryNames(vod: Vod): string[] {
  const raw = decodeEntities(String(vod.name ?? '')).trim()
  const extras: string[] = []
  for (const part of raw.split(/[:：]/)) {
    const p = part.trim()
    if (p.length >= 3 && p !== raw) extras.push(p)
  }
  return [...new Set([...searchNamesOf(vod), ...extras].filter(Boolean))].slice(0, 6)
}

/** 宽松标题归一：去标点、季数、语言/版本后缀，避免「最后的守夜人」被中英文冒号差异卡住 */
function looseTitle(s: string): string {
  return normTitle(s).replace(/第[一二三四五六七八九十\d]+季/g, '').replace(/粤语|国语|普通话|双语|中字|中文字幕|完整版|电影版/g, '')
}

/** 候选图标题/来源页与片名的匹配程度：2=完整命中，1=冒号后的核心片名命中，0=无 */
function namesOverlap(names: string[], rawText: string): number {
  const text = looseTitle(rawText)
  if (!text) return 0
  let best = 0
  for (const name of names) {
    const full = looseTitle(name)
    if (!full) continue
    if (text.includes(full)) {
      best = Math.max(best, 2)
      continue
    }
    const parts = String(name)
      .split(/[:：]/)
      .map((p) => looseTitle(p))
      .filter((p) => p.length >= 3)
    if (parts.some((p) => text.includes(p))) best = Math.max(best, 1)
  }
  return best
}

/** 标题相似度：完全相同最高，包含次之；都没有就交给年份判断 */
function titleScore(titles: string[], want: string): number {
  const w = normTitle(want)
  if (!w) return 0
  let best = 0
  for (const t of titles) {
    const n = normTitle(t)
    if (!n) continue
    if (n === w) best = Math.max(best, 3)
    else if (n.includes(w) || w.includes(n)) best = Math.max(best, 1.8)
  }
  return best
}

async function requestJson(url: string, timeout = 6500, init?: RequestInit): Promise<any | null> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeout)
  try {
    const res = await net.fetch(url, {
      ...init,
      signal: ctl.signal,
      headers: {
        'User-Agent': UA,
        Accept: 'application/json',
        ...((init?.headers as Record<string, string> | undefined) ?? {})
      }
    })
    if (!res.ok) return null
    return (await res.json()) as unknown
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/* ----------------------------------------------------------------- TMDB */

interface TmdbCand {
  kind: 'movie' | 'tv'
  id: number
  titles: string[]
  year: number
}

function tmdbCandidates(data: any, kind: 'movie' | 'tv'): TmdbCand[] {
  const results = Array.isArray(data?.results) ? data.results : []
  return results
    .map((r: any): TmdbCand | null => {
      const id = Number(r?.id)
      if (!id) return null
      const titles =
        kind === 'movie'
          ? [r?.title, r?.original_title].filter((x): x is string => typeof x === 'string' && Boolean(x))
          : [r?.name, r?.original_name].filter((x): x is string => typeof x === 'string' && Boolean(x))
      const year = yearOf(kind === 'movie' ? r?.release_date : r?.first_air_date)
      return titles.length ? { kind, id, titles, year } : null
    })
    .filter((x: TmdbCand | null): x is TmdbCand => Boolean(x))
}

async function tmdbBackdrop(vod: Vod, key: string): Promise<string | null> {
  const cleanKey = key.trim()
  const name = vod.name.trim()
  if (!cleanKey || !name) return null
  const q = encodeURIComponent(name)
  const base = `https://api.themoviedb.org/3`
  const [movies, tvs] = await Promise.all([
    requestJson(`${base}/search/movie?api_key=${encodeURIComponent(cleanKey)}&language=zh-CN&query=${q}&include_adult=false`),
    requestJson(`${base}/search/tv?api_key=${encodeURIComponent(cleanKey)}&language=zh-CN&query=${q}&include_adult=false`)
  ])
  const wantYear = yearOf(vod.year)
  const cands = [...tmdbCandidates(movies, 'movie'), ...tmdbCandidates(tvs, 'tv')]
  let best: TmdbCand | null = null
  let bestScore = 0
  for (const c of cands) {
    const ts = titleScore(c.titles, name)
    if (ts <= 0) continue
    const diff = wantYear && c.year ? Math.abs(wantYear - c.year) : 0
    const score = ts * 10 - Math.min(diff, 12) * 1.6 + (diff <= 1 ? 3 : 0)
    if (score > bestScore) {
      best = c
      bestScore = score
    }
  }
  if (!best) return null

  const imgs = await requestJson(
    `${base}/${best.kind}/${best.id}/images?api_key=${encodeURIComponent(cleanKey)}&include_image_language=zh,en,null`
  )
  const list: any[] = Array.isArray(imgs?.backdrops) ? imgs.backdrops : []
  let bestPath = ''
  let bestScoreImg = 0
  for (const b of list) {
    const path = typeof b?.file_path === 'string' ? b.file_path : ''
    const w = Number(b?.width) || 0
    const h = Number(b?.height) || 0
    if (!path || !w || !h) continue
    const ratio = w / h
    if (ratio < 1.45 || w < 900) continue
    const lang = String(b?.iso_639_1 ?? '')
    const score =
      w * h * (1 + Math.min(Number(b?.vote_average) || 0, 10) / 10) * (lang === 'zh' || lang === 'en' ? 1.15 : 1)
    if (score > bestScoreImg) {
      bestScoreImg = score
      bestPath = path
    }
  }
  if (!bestPath) return null
  return `https://image.tmdb.org/t/p/w1280${bestPath}`
}

/* -------------------------------------------------------------- AniList */

async function anilistBackdrop(name: string, year: string): Promise<string | null> {
  const query = `query ($search: String) {
    Page(perPage: 8) {
      media(type: ANIME, search: $search) {
        id
        seasonYear
        bannerImage
        title { romaji english native }
        synonyms
      }
    }
  }`
  const data = await requestJson('https://graphql.anilist.co', 6500, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: { search: name } })
  })
  const list: any[] = Array.isArray(data?.data?.Page?.media) ? data.data.Page.media : []
  const wantYear = yearOf(year)
  let best: { banner: string; score: number } | null = null
  for (const m of list) {
    const banner = typeof m?.bannerImage === 'string' ? m.bannerImage.trim() : ''
    if (!banner) continue
    const titles = [
      m?.title?.romaji,
      m?.title?.english,
      m?.title?.native,
      ...(Array.isArray(m?.synonyms) ? m.synonyms : [])
    ].filter((x): x is string => typeof x === 'string' && Boolean(x))
    const ts = titleScore(titles, name)
    const my = Number(m?.seasonYear) || 0
    const diff = wantYear && my ? Math.abs(wantYear - my) : 999
    // 标题命中优先；中文译名在 AniList 搜不到精确命中时，允许同年的第一条横幅兜底
    const score = ts * 10 + (diff <= 1 ? 6 : diff <= 3 ? 2 : 0)
    if (ts <= 0 && diff > 1) continue
    if (!best || score > best.score) best = { banner, score }
  }
  return best?.banner ?? null
}

async function requestText(url: string, timeout = 7000): Promise<string | null> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeout)
  try {
    const res = await net.fetch(url, {
      signal: ctl.signal,
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
      }
    })
    if (!res.ok) return null
    return await res.text()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/* ----------------------------------------------------------------- 必应 */

interface BingHit {
  url: string
  title: string
  page: string
}

function bingHitsFromHtml(html: string): BingHit[] {
  const out: BingHit[] = []
  const seen = new Set<string>()
  const push = (hit: BingHit): void => {
    const url = hit.url.trim()
    if (!/^https?:\/\//i.test(url) || seen.has(url)) return
    seen.add(url)
    out.push({ ...hit, url })
  }
  // Bing 的图片卡片把结果放在 m="{...}" 里（HTML 实体转义过的 JSON），带标题和来源页，用来判断相关性
  const attrRe = /m="([^"]+)"/g
  let m: RegExpExecArray | null
  while ((m = attrRe.exec(html))) {
    const raw = m[1]!
    if (!raw.includes('murl')) continue
    try {
      const obj = JSON.parse(decodeEntities(raw)) as Record<string, unknown>
      const url = String(obj.murl ?? '')
      if (!url) continue
      push({
        url,
        title: String(obj.t ?? obj.desc ?? ''),
        page: String(obj.purl ?? '')
      })
    } catch {
      /* 个别卡片不是合法 JSON，交给下面的兜底正则 */
    }
  }
  if (!out.length) {
    const patterns = [
      /murl(?:&quot;|")\s*:\s*(?:&quot;|")([^"'<>]+?)(?:&quot;|")/g,
      /"murl"\s*:\s*"([^"]+)"/g
    ]
    for (const re of patterns) {
      while ((m = re.exec(html))) {
        push({ url: decodeEntities(m[1]!.replace(/\\\//g, '/')), title: '', page: '' })
      }
    }
  }
  return out
}

function bingCandidateScore(hit: BingHit, names: string[], year: number): number {
  const u = hit.url.toLowerCase()
  const p = hit.page.toLowerCase()
  const t = hit.title.toLowerCase()
  if (/youtube\.com|ytimg\.com|bilibili\.com\/video|\.gif(\?|$)|\.svg(\?|$)/i.test(u)) return -1000
  let s = 0
  if (/image\.tmdb\.org|themoviedb\.org/.test(`${u} ${p}`)) s += 45
  if (/doubanio\.com|douban\.com/.test(`${u} ${p}`)) s += 35
  if (/sinaimg\.cn|sinakd/.test(u)) s += 8
  if (/ifengimg\.com|hdslb\.com|mtime\.cn|qpic\.cn|gtimg\.cn|itc\.cn|zhimg\.com|bcebos\.com/.test(u)) s += 5
  if (/\.baidu\.com\/it\//.test(u)) s += 5
  if (/\.(jpe?g|png|webp)(\?|$)/i.test(u)) s += 3
  const text = `${t} ${p}`
  const overlap = namesOverlap(names, text)
  if (overlap >= 2) s += 32
  else if (overlap >= 1) s += 16
  if (year && text.includes(String(year))) s += 8
  if (/剧照|backdrop|still|images\//i.test(text)) s += 6
  if (/ign|豆瓣|幕后|纪录片|影评/i.test(text)) s += 4
  if (/免费观看|在线观看|在线播放|全集|无删减|完整版|高清完整|下载/i.test(t)) s -= 12
  if (/poster|海报|竖版|封面/i.test(`${t} ${u}`)) s -= 22
  if (/poster|cover|vertical|avatar|logo|icon|thumbnail|_thumb/i.test(u)) s -= 15
  return s
}

async function fetchImageSize(
  url: string
): Promise<{ width: number; height: number; bytes: number } | null> {
  try {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 2600)
    try {
      const head = await net.fetch(url, {
        method: 'HEAD',
        signal: ctl.signal,
        headers: { 'User-Agent': UA }
      })
      if (head.ok) {
        const type = (head.headers.get('content-type') ?? '').toLowerCase()
        if (type && !type.startsWith('image/')) return null
        const len = Number(head.headers.get('content-length') ?? 0)
        if (len && (len < 25_000 || len > 12_000_000)) return null
      }
    } catch {
      /* 有些图床不支持 HEAD，直接试 GET */
    } finally {
      clearTimeout(timer)
    }
    const ctl2 = new AbortController()
    const timer2 = setTimeout(() => ctl2.abort(), 4500)
    try {
      const res = await net.fetch(url, {
        signal: ctl2.signal,
        headers: { 'User-Agent': UA }
      })
      if (!res.ok) return null
      const type = (res.headers.get('content-type') ?? '').toLowerCase()
      if (type && !type.startsWith('image/')) return null
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length < 25_000 || buf.length > 12_000_000) return null
      const img = nativeImage.createFromBuffer(buf)
      if (img.isEmpty()) return null
      const { width, height } = img.getSize()
      return width && height ? { width, height, bytes: buf.length } : null
    } finally {
      clearTimeout(timer2)
    }
  } catch {
    return null
  }
}

function imageQueries(vod: Vod, suffix: string): string[] {
  const names = searchQueryNames(vod)
  const primary = names[0] ?? ''
  if (!primary) return []
  const year = yearOf(vod.year)
  const core = primary
    .split(/[:：]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3 && s !== primary)
    .pop()
  const out = [
    `${primary}${year ? ` ${year}` : ''} ${suffix}`,
    `${primary} ${suffix}`,
    ...names.slice(1, 3).map((n) => `${n}${year ? ` ${year}` : ''} ${suffix}`)
  ]
  if (core) out.push(`${core}${year ? ` ${year}` : ''} 纪录片 剧照`)
  return [...new Set(out.filter(Boolean))].slice(0, 4)
}

async function pickVerifiedImage(hits: BingHit[], names: string[], year: number): Promise<string | null> {
  const ranked = hits
    .map((hit) => ({ hit, score: bingCandidateScore(hit, names, year) }))
    .filter((x) => x.score >= 34)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
  for (const { hit } of ranked) {
    const size = await fetchImageSize(hit.url)
    if (!size) continue
    const ratio = size.width / size.height
    if (size.width < 850 || size.height < 360 || ratio < 1.45 || ratio > 2.5) continue
    return cleanBackdropUrl(hit.url)
  }
  return null
}

async function bingBackdrop(vod: Vod): Promise<string | null> {
  const names = searchQueryNames(vod)
  if (!names.length) return null
  const year = yearOf(vod.year)
  const queries = imageQueries(vod, '电影 剧照')
  const pages = await Promise.all(
    queries.map(async (q) => {
      const url =
        'https://www.bing.com/images/search?q=' +
        encodeURIComponent(q) +
        '&qft=+filterui:imagesize-wallpaper+filterui:aspect-wide&form=IRFLTR&first=1'
      return (await requestText(url)) ?? ''
    })
  )
  const hits = new Map<string, BingHit>()
  for (const html of pages) {
    if (!html) continue
    for (const hit of bingHitsFromHtml(html)) {
      if (!hits.has(hit.url)) hits.set(hit.url, hit)
    }
  }
  return pickVerifiedImage([...hits.values()], names, year)
}

/* ----------------------------------------------------------------- 百度 */

interface BaiduHit extends BingHit {
  width?: number
  height?: number
}

function stripHtml(s: string): string {
  return decodeEntities(String(s ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function baiduHitsFromData(data: any): BaiduHit[] {
  const list: any[] = Array.isArray(data?.data) ? data.data : []
  const out: BaiduHit[] = []
  const seen = new Set<string>()
  for (const it of list) {
    if (!it) continue
    const url = cleanBackdropUrl(String(it?.middleURL ?? it?.hoverURL ?? it?.thumbURL ?? ''))
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue
    seen.add(url)
    out.push({
      url,
      title: stripHtml(String(it?.fromPageTitleEnc ?? it?.fromPageTitle ?? it?.desc ?? '')),
      page: String(it?.fromURLHost ?? it?.fromURL ?? it?.fromPage ?? ''),
      width: Number(it?.width) || 0,
      height: Number(it?.height) || 0
    })
  }
  return out
}

/**
 * 百度图片兜底：中文片名在必应搜不到精准横图时（尤其纪录片/冷门片），
 * 用百度图片接口再搜一轮，按片名相关度排序后逐张下载验宽高比。
 */
async function baiduBackdrop(vod: Vod): Promise<string | null> {
  const names = searchQueryNames(vod)
  if (!names.length) return null
  const year = yearOf(vod.year)
  const queries = imageQueries(vod, '剧照')
  const pages = await Promise.all(
    queries.map(async (q) => {
      const url =
        'https://image.baidu.com/search/acjson?tn=resultjson_com&ipn=rj&word=' +
        encodeURIComponent(q) +
        '&queryWord=' +
        encodeURIComponent(q) +
        '&pn=0&rn=30&gsm=1e'
      return await requestJson(url, 7000, {
        headers: {
          Referer: 'https://image.baidu.com/',
          'Accept-Language': 'zh-CN,zh;q=0.9'
        }
      })
    })
  )
  const hits = new Map<string, BaiduHit>()
  for (const data of pages) {
    if (!data) continue
    for (const hit of baiduHitsFromData(data)) {
      if (!hits.has(hit.url)) hits.set(hit.url, hit)
    }
  }
  const usable = [...hits.values()].filter((hit) => {
    if (!hit.width || !hit.height) return true
    return hit.width / hit.height >= 1.3
  })
  return pickVerifiedImage(usable, names, year)
}

function isOfficialImage(url: string): boolean {
  return /image\.tmdb\.org|doubanio\.com/i.test(url)
}

/**
 * 网络图片综合兜底：必应 + 百度并发搜索。
 * 必应命中 TMDB/豆瓣官方剧照时优先；否则优先百度（中文片名命中率更高），最后退回必应。
 */
async function webBackdrop(vod: Vod): Promise<{ still: string; source: BackdropSource } | null> {
  const [bing, baidu] = await Promise.all([
    bingBackdrop(vod).catch(() => null),
    baiduBackdrop(vod).catch(() => null)
  ])
  if (bing && isOfficialImage(bing)) return { still: bing, source: 'bing' }
  if (baidu) return { still: baidu, source: 'baidu' }
  if (bing) return { still: bing, source: 'bing' }
  return null
}

/* --------------------------------------------------------------- 对外口 */

export async function externalBackdrop(
  vod: Vod,
  opts: { tmdbKey?: string; preferAnime?: boolean }
): Promise<{ still: string; source: BackdropSource } | null> {
  const key = metaKey(vod.name, vod.year ?? '')
  const hit = cacheGet(key)
  if (hit) return { still: hit.still, source: hit.source }

  const name = vod.name.trim()
  if (!name) return null
  const tmdbKey = (opts.tmdbKey ?? '').trim()
  const missKey = `${key}|tmdb:${Boolean(tmdbKey)}|anime:${Boolean(opts.preferAnime)}`
  if ((missCache.get(missKey) ?? 0) > Date.now()) return null

  const names = searchNamesOf(vod)
  const order: ('tmdb' | 'anilist' | 'web')[] = opts.preferAnime ? ['anilist', 'tmdb', 'web'] : ['tmdb', 'web']
  for (const source of order) {
    if (source === 'web') {
      const got = await webBackdrop(vod)
      if (got) {
        cachePut(key, got.still, got.source)
        return { still: cleanBackdropUrl(got.still), source: got.source }
      }
      continue
    }
    let still: string | null = null
    for (const q of names) {
      if (source === 'tmdb') {
        if (!tmdbKey) continue
        still = await tmdbBackdrop({ ...vod, name: q }, tmdbKey)
      } else {
        still = await anilistBackdrop(q, vod.year ?? '')
      }
      if (still) break
    }
    if (still) {
      cachePut(key, still, source)
      return { still: cleanBackdropUrl(still), source }
    }
  }
  missCache.set(missKey, Date.now() + 10 * 60_000)
  return null
}