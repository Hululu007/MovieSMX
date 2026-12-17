import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { net } from 'electron'
import type { Vod } from '@shared/types'
import { metaKey } from '@shared/metakey'
import { dataDir } from './store'

/**
 * Hero 横版剧照的外部兜底线路：
 * 1. TMDB（需要用户在设置里填 API Key；走 Electron 网络栈，自动跟随系统代理）
 * 2. AniList（动漫专用，免费无需 Key）
 *
 * 结果按「片名#年份」落盘缓存半年，避免每次切分类都重复请求。
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const TTL = 180 * 86400_000
const MAX_ENTRIES = 2000

type BackdropSource = 'tmdb' | 'anilist'

interface BackdropRecord {
  still: string
  source: BackdropSource
  at: number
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
  if (hit?.still && Date.now() - hit.at < TTL) return hit
  return null
}

function cachePut(key: string, still: string, source: BackdropSource): void {
  load()[key] = { still, source, at: Date.now() }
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
  const order: BackdropSource[] = opts.preferAnime ? ['anilist', 'tmdb'] : ['tmdb']
  for (const source of order) {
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
      return { still, source }
    }
  }
  missCache.set(missKey, Date.now() + 10 * 60_000)
  return null
}