/**
 * 弹幕：对接本机的弹幕聚合服务（默认 127.0.0.1:9321，兼容 DanDanPlay 那套 v2 接口）。
 * 主进程里抓，渲染进程只负责画，省得踩跨域。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { net } from 'electron'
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
  episodeNumber?: string | number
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

/* ------------------------------------------------ 仅使用弹弹play（直连） */

/**
 * 弹弹play 官方 v2 接口的镜像入口，和内置弹幕服务 sources/dandan.js 用的是同一个地址。
 * 官方域名的接口需要客户端签名，镜像已经把签名这一步包掉了，且 withRelated=true 会带回关联弹幕。
 */
function danDanUrl(apiPath: string): string {
  const raw = (process.env['SMX_DANDAN_MIRROR'] ?? 'https://api.danmaku.weeblify.app/ddp/v1?path=').trim()
  if (raw.includes('?path=')) return `${raw}${encodeURIComponent(apiPath)}`
  return `${raw.replace(/\/+$/, '')}${apiPath}`
}

async function getDanDanJson<T>(apiPath: string, timeoutMs = 25000): Promise<T> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await net.fetch(danDanUrl(apiPath), {
      signal: ctl.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0'
      }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = (await res.json()) as T & { success?: boolean; errorMessage?: string }
    if (data && data.success === false && data.errorMessage) throw new Error(data.errorMessage)
    return data
  } finally {
    clearTimeout(timer)
  }
}

/** 弹弹play 原始弹幕的 p 第四段是用户 hash，不是平台来源；统一标成「弹弹play」 */
function toDanDanItem(raw: CommentRaw): DanmakuItem | null {
  const item = toItem(raw)
  return item ? { ...item, src: 'dandan' } : null
}

async function searchDanDanAnimes(keyword: string): Promise<AnimeHit[]> {
  const r = await getDanDanJson<{ animes?: AnimeHit[] }>(
    `/v2/search/anime?keyword=${encodeURIComponent(keyword)}`
  )
  return (r.animes ?? []).map((a) => ({ ...a, source: 'dandan' }))
}

/**
 * 弹弹play 直接按标题搜很依赖它自己的中文译名，比如它叫「幼女战记Ⅱ」，
 * 站点上写「谭雅战记 第二季」就直接搜不到。Kazumi 的做法是先用 Bangumi 条目 ID
 * 再经 /v2/bangumi/bgmtv/{id} 映射到弹弹play，这里把这条兜底补上。
 */
interface BangumiSearchItem {
  id: number
  name?: string
  name_cn?: string
  air_date?: string
}

const bgmSearchCache = new Map<string, BangumiSearchItem[]>()

async function searchBangumi(keyword: string): Promise<BangumiSearchItem[]> {
  const key = keyword.trim()
  const hit = bgmSearchCache.get(key)
  if (hit) return hit
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 15000)
  try {
    const res = await net.fetch(
      `https://api.bgm.tv/search/subject/${encodeURIComponent(key)}?type=2&responseGroup=small`,
      {
        signal: ctl.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'MovieSMX/1.2.8 (https://sunmanxu.cn)'
        }
      }
    )
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = (await res.json()) as { list?: BangumiSearchItem[] }
    const list = data.list ?? []
    if (bgmSearchCache.size > 80) bgmSearchCache.clear()
    bgmSearchCache.set(key, list)
    return list
  } finally {
    clearTimeout(timer)
  }
}

function seasonNo(s: string): number | null {
  const t = s.replace(/\s+/g, '')
  const cn: Record<string, number> = {
    一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
    壹: 1, 贰: 2, 叁: 3, 肆: 4, 伍: 5, 陆: 6, 柒: 7, 捌: 8, 玖: 9, 拾: 10
  }
  const zh = t.match(/第([一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾\d]+)[季部期]/)
  if (zh) {
    const raw = zh[1]
    if (/^\d+$/.test(raw)) return Number(raw)
    if (raw.length === 1) return cn[raw] ?? null
    if (raw.length === 2 && raw[0] === '十') return 10 + (cn[raw[1]] ?? 0)
    return 10 + (cn[raw[0]] ?? 0)
  }
  const en = t.match(/season(\d+)|(\d+)(?:st|nd|rd|th)/i)
  if (en) return Number(en[1] ?? en[2])
  if (/[Ⅱ]|ii$/i.test(t)) return 2
  if (/[Ⅲ]|iii$/i.test(t)) return 3
  return null
}

function pickBangumiSubject(keyword: string, list: BangumiSearchItem[]): BangumiSearchItem | undefined {
  const target = keyword.trim()
  const targetSeason = seasonNo(target)
  let candidates = list
  if (targetSeason !== null) {
    const seasonal = list.filter((x) => seasonNo(`${x.name_cn ?? ''} ${x.name ?? ''}`) === targetSeason)
    if (seasonal.length) candidates = seasonal
  } else {
    const firstPool = list.filter((x) => {
      const sn = seasonNo(`${x.name_cn ?? ''} ${x.name ?? ''}`)
      return sn === null || sn === 1
    })
    if (!firstPool.length) return undefined
    candidates = firstPool
  }
  const targetN = normalTitle(target)
  const exact = candidates.find(
    (x) => normalTitle(x.name_cn ?? '') === targetN || normalTitle(x.name ?? '') === targetN
  )
  if (exact) return exact
  const partial = candidates
    .filter((x) => titleMatches(target, `${x.name_cn ?? ''} ${x.name ?? ''}`))
    .sort((a, b) => {
      const na = normalTitle(a.name_cn || a.name || '')
      const nb = normalTitle(b.name_cn || b.name || '')
      return Math.abs(na.length - targetN.length) - Math.abs(nb.length - targetN.length)
    })
  // Bangumi 搜索是模糊检索，搜不到同名会塞回一堆无关条目，不能拿第一条硬映射
  return partial[0]
}

async function findDanDanByBangumi(title: string): Promise<AnimeHit | null> {
  try {
    const list = await searchBangumi(title)
    const sub = pickBangumiSubject(title, list)
    if (!sub) return null
    const detail = await getDanDanJson<{
      bangumi?: AnimeHit & { episodes?: EpisodeHit[] }
    }>(`/v2/bangumi/bgmtv/${sub.id}`)
    const b = detail.bangumi
    if (!b || !b.animeId) return null
    return {
      animeId: b.animeId,
      animeTitle: b.animeTitle,
      typeDescription: b.typeDescription ?? 'TV动画',
      episodeCount: b.episodeCount ?? b.episodes?.length ?? 0,
      source: 'dandan'
    }
  } catch {
    return null
  }
}

/** 去掉 B 站接口标题里的高亮标签与 HTML 实体 */
function cleanBiliTitle(raw: string | undefined): string {
  return String(raw ?? '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .trim()
}

/** 去掉季/部/期标记，用于判断是不是同一部作品 */
function stripSeasonMarkers(s: string): string {
  return s
    .replace(/第[一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾\d]+[季部期]/g, '')
    .replace(/season\s*\d+/gi, '')
    .replace(/\d+(?:st|nd|rd|th)/gi, '')
    .replace(/[ⅡⅢ]/g, '')
}

/** 按标题判断是不是同一部：去掉季数/修饰后基础片名必须一致，不能只是包含关系 */
function titleMatches(target: string, candidate: string): boolean {
  const a = normalTitle(target)
  const b = normalTitle(candidate)
  if (!a || !b) return false
  const sa = seasonNo(target)
  const sb = seasonNo(candidate)
  if (sa !== null && sb !== null && sa !== sb) return false
  if (a === b) return true
  const ba = normalTitle(stripSeasonMarkers(target))
  const bb = normalTitle(stripSeasonMarkers(candidate))
  return !!ba && ba === bb
}

function pickBestDanDan(title: string, list: AnimeHit[]): AnimeHit | undefined {
  if (!list.length) return undefined
  const season = seasonNo(title)
  let pool = list
  if (season !== null) {
    if (list.some((a) => seasonNo(a.animeTitle) === season)) {
      pool = list.filter((a) => seasonNo(a.animeTitle) === season)
    }
  } else {
    // 没写第几季时只接受无季标或第一季，不能把第二季之后当成第一季
    const firstPool = list.filter((a) => {
      const sn = seasonNo(a.animeTitle)
      return sn === null || sn === 1
    })
    if (!firstPool.length) return undefined
    pool = firstPool
  }
  const target = normalTitle(title)
  const exact = pool.find((a) => normalTitle(a.animeTitle) === target)
  if (exact) return exact
  const partial = pool
    .filter((a) => titleMatches(title, a.animeTitle))
    .sort((a, b) => {
      const da = Math.abs(normalTitle(a.animeTitle).length - target.length)
      const db = Math.abs(normalTitle(b.animeTitle).length - target.length)
      return da - db
    })
  // 搜不到同名条目时宁可不匹配，也不能拿列表第一条无关的弹幕来糊弄
  return partial[0]
}

async function loadDanDanComments(episodeId: number): Promise<DanmakuItem[]> {
  const data = await getDanDanJson<{ comments?: CommentRaw[] }>(
    `/v2/comment/${episodeId}?from=0&withRelated=true&chConvert=1`
  )
  return (data.comments ?? [])
    .map(toDanDanItem)
    .filter((c): c is DanmakuItem => Boolean(c))
    .sort((a, b) => a.time - b.time)
}

async function fetchDanmakuFromDanDan(
  animeId: number,
  epLabel: string,
  epIndex: number,
  remember?: { name: string; animeTitle: string },
  fallbackTitle?: string
): Promise<DanmakuResult> {
  const epNo = episodeNo(epLabel, epIndex)
  try {
    const detail = await getDanDanJson<{ bangumi?: { animeTitle?: string; episodes?: EpisodeHit[] } }>(
      `/v2/bangumi/${animeId}`
    )
    const eps = detail.bangumi?.episodes ?? []
    if (!eps.length) return { ok: false, count: 0, comments: [], error: '弹弹play这个条目下面没有剧集' }

    const ep =
      eps.find((e) => Number(e.episodeNumber) === epNo) ??
      eps[Math.min(epIndex, eps.length - 1)] ??
      (eps[0] as EpisodeHit)

    const list = await loadDanDanComments(ep.episodeId)
    if (!list.length) {
      return { ok: false, count: 0, comments: [], error: `弹弹play这个条目的第 ${epNo} 集还没有弹幕` }
    }

    const animeTitle = detail.bangumi?.animeTitle ?? remember?.animeTitle ?? fallbackTitle
    if (remember?.name) {
      savePick(normalTitle(remember.name), animeId, animeTitle ?? remember.animeTitle, true)
    }

    return {
      ok: true,
      count: list.length,
      comments: list,
      episodeTitle: ep.episodeTitle,
      animeTitle,
      sources: [{ key: 'dandan', name: '弹弹play', count: list.length }],
      ...(remember?.name ? { picked: animeTitle ?? remember.animeTitle } : {})
    }
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹弹play没响应：${(err as Error).message}` }
  }
}

async function fetchDanDanAuto(
  title: string,
  epLabel: string,
  epIndex: number
): Promise<DanmakuResult> {
  try {
    const list = await searchDanDanAnimes(title)
    let best = pickBestDanDan(title, list)
    if (!best) {
      // 国产纪录片/综艺经常不在弹弹play里，但 B 站有正片和完整弹幕，优先直连取 B 站
      const bili = await fetchBilibiliPgcDanmaku(title, epLabel, epIndex)
      if (bili) return bili
      best = (await findDanDanByBangumi(title)) ?? undefined
    }
    if (!best) return { ok: false, count: 0, comments: [], error: '弹弹play里没有这部' }
    return await fetchDanmakuFromDanDan(best.animeId, epLabel, epIndex, undefined, best.animeTitle)
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹弹play没响应：${(err as Error).message}` }
  }
}

/* ------------------------------------------------------------ B站 PGC 弹幕 */

/**
 * 弹弹play 主要收番剧、影视，国产纪录片和 B 站自制综艺经常搜不到。
 * 这里直接查 B 站影视/纪录片条目，按集号取对应 cid 的官方弹幕。
 */
const BILI_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface BiliPgcSearchItem {
  media_id?: number
  season_id?: number
  title?: string
  season_type_name?: string
  eps?: unknown[]
}

interface BiliPgcEpisode {
  ep_id?: number
  cid?: number
  title?: string
  long_title?: string
}

const biliPgcSearchCache = new Map<string, { at: number; list: BiliPgcSearchItem[] }>()
let biliCookieCache: { at: number; value: string } | null = null

/** B 站搜索接口不带 buvid Cookie 时很容易 412，先取一份游客指纹 Cookie */
async function getBiliCookie(force = false): Promise<string> {
  if (!force && biliCookieCache && Date.now() - biliCookieCache.at < 6 * 3600_000) {
    return biliCookieCache.value
  }
  try {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 8000)
    try {
      const res = await fetch('https://api.bilibili.com/x/frontend/finger/spi', {
        signal: ctl.signal,
        headers: { 'User-Agent': BILI_UA }
      })
      if (!res.ok) return biliCookieCache?.value ?? ''
      const data = (await res.json()) as { code?: number; data?: { b_3?: string; b_4?: string } }
      const parts: string[] = []
      if (data.data?.b_3) parts.push(`buvid3=${data.data.b_3}`)
      if (data.data?.b_4) parts.push(`buvid4=${data.data.b_4}`)
      const value = parts.join('; ')
      if (value) biliCookieCache = { at: Date.now(), value }
      return value
    } finally {
      clearTimeout(timer)
    }
  } catch {
    return biliCookieCache?.value ?? ''
  }
}

async function biliFetchText(url: string, referer: string, timeoutMs = 15000): Promise<string> {
  const headers: Record<string, string> = {
    'User-Agent': BILI_UA,
    Referer: referer,
    Accept: 'application/json, text/plain, */*'
  }
  const cookie = await getBiliCookie()
  if (cookie) headers.Cookie = cookie
  // Chromium 网络栈（net.fetch）请求 B 站搜索接口时会直接返回 412 风控，
  // 这里先用主进程的 Node fetch（直连国内接口正常），失败再退回 net.fetch 兼容系统代理。
  const viaNode = async (): Promise<string> => {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), timeoutMs)
    try {
      const res = await fetch(url, { signal: ctl.signal, headers })
      if (res.status === 412 || res.status === 429) throw new Error(`B站接口限流（${res.status}）`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.text()
    } finally {
      clearTimeout(timer)
    }
  }
  const viaNet = async (): Promise<string> => {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), timeoutMs)
    try {
      const res = await net.fetch(url, { signal: ctl.signal, headers })
      if (res.status === 412 || res.status === 429) throw new Error(`B站接口限流（${res.status}）`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.text()
    } finally {
      clearTimeout(timer)
    }
  }
  try {
    return await viaNode()
  } catch (err) {
    if (/412|429/.test(String((err as Error).message ?? ''))) {
      const fresh = await getBiliCookie(true)
      if (fresh && fresh !== cookie) {
        headers.Cookie = fresh
        try {
          return await viaNode()
        } catch {
          /* 继续走 net.fetch 兜底 */
        }
      }
    }
    try {
      return await viaNet()
    } catch {
      throw err
    }
  }
}

async function searchBiliPgc(title: string): Promise<BiliPgcSearchItem[]> {
  const hit = biliPgcSearchCache.get(title)
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.list
  const u = new URL('https://api.bilibili.com/x/web-interface/search/type')
  u.searchParams.set('search_type', 'media_ft')
  u.searchParams.set('keyword', title)
  u.searchParams.set('page', '1')
  let lastErr: unknown = null
  for (let i = 0; i < 2; i++) {
    try {
      const text = await biliFetchText(u.toString(), 'https://search.bilibili.com/')
      if (/^\s*</.test(text)) throw new Error('B站接口限流')
      const data = JSON.parse(text) as {
        code?: number
        data?: { result?: BiliPgcSearchItem[] }
      }
      if (data.code !== 0) throw new Error(`B站返回 ${data.code}`)
      const list = data.data?.result ?? []
      biliPgcSearchCache.set(title, { at: Date.now(), list })
      return list
    } catch (err) {
      lastErr = err
      if (i === 0) await new Promise((resolve) => setTimeout(resolve, 700))
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('B站搜索失败')
}

function pickBiliPgc(title: string, list: BiliPgcSearchItem[]): BiliPgcSearchItem | undefined {
  if (!list.length) return undefined
  const target = normalTitle(title)
  const targetSeason = seasonNo(title)
  const clean = list
    .map((x) => ({ x, plain: cleanBiliTitle(x.title) }))
    .filter((v) => !!v.x.season_id)
  const exact = clean.find((v) => normalTitle(v.plain) === target)
  if (exact) return exact.x
  const partial = clean.filter((v) => titleMatches(title, v.plain))
  if (!partial.length) return undefined
  if (targetSeason !== null) {
    const same = partial.find((v) => seasonNo(v.plain) === targetSeason)
    if (same) return same.x
  } else {
    // 只搜到片名、没写第几季时，优先第一季，避免默认命中第四季之类
    const first = partial
      .filter((v) => seasonNo(v.plain) === 1)
      .sort((a, b) => Math.abs(normalTitle(a.plain).length - target.length) - Math.abs(normalTitle(b.plain).length - target.length))[0]
    if (first) return first.x
    const seasonal = partial
      .map((v) => ({ v, sn: seasonNo(v.plain) }))
      .filter((z): z is { v: (typeof partial)[number]; sn: number } => z.sn !== null)
    // 只有第二季及以后、没有第一季时宁可不匹配，避免拿错季
    if (seasonal.length === partial.length) return undefined
  }
  partial.sort(
    (a, b) =>
      Math.abs(normalTitle(a.plain).length - target.length) -
      Math.abs(normalTitle(b.plain).length - target.length)
  )
  return partial[0]?.x
}

function decodeXmlText(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .trim()
}

/** B 站弹幕 XML：<d p="时间,模式,字号,颜色,...">内容</d> */
function parseBiliDanmakuXml(xml: string): DanmakuItem[] {
  const out: DanmakuItem[] = []
  const re = /<d\s+p="([^"]*)"[^>]*>([\s\S]*?)<\/d>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    const parts = (m[1] ?? '').split(',')
    const time = Number(parts[0] ?? 0)
    if (!Number.isFinite(time) || time < 0) continue
    const mode = Number(parts[1] ?? 1) || 1
    if (mode > 6) continue
    const text = decodeXmlText(m[2] ?? '')
    if (!text) continue
    out.push({
      time,
      text,
      color: toHex(parts[3]),
      mode,
      src: 'bilibili'
    })
  }
  out.sort((a, b) => a.time - b.time)
  return out
}

async function fetchBilibiliPgcDanmaku(
  title: string,
  epLabel: string,
  epIndex: number
): Promise<DanmakuResult | null> {
  try {
    const list = await searchBiliPgc(title)
    const best = pickBiliPgc(title, list)
    if (!best?.season_id) return null
    const seasonText = await biliFetchText(
      `https://api.bilibili.com/pgc/view/web/season?season_id=${best.season_id}`,
      'https://www.bilibili.com/'
    )
    const season = JSON.parse(seasonText) as {
      code?: number
      result?: { title?: string; episodes?: BiliPgcEpisode[] }
    }
    if (season.code !== 0) return null
    const eps = season.result?.episodes ?? []
    if (!eps.length) return null
    const epNo = episodeNo(epLabel, epIndex)
    const ep =
      eps.find((e) => Number(e.title) === epNo) ??
      eps[Math.min(epIndex, eps.length - 1)] ??
      eps[0]
    if (!ep?.cid) return null
    const xml = await biliFetchText(
      `https://api.bilibili.com/x/v1/dm/list.so?oid=${encodeURIComponent(String(ep.cid))}`,
      `https://www.bilibili.com/bangumi/play/ep${ep.ep_id ?? ''}`
    )
    const comments = parseBiliDanmakuXml(xml)
    if (!comments.length) return null
    const animeTitle = season.result?.title ?? cleanBiliTitle(best.title)
    const rawEpTitle = (ep.title ?? '').trim()
    const epTitle = rawEpTitle
      ? /[集话期]$/.test(rawEpTitle)
        ? rawEpTitle
        : `第${rawEpTitle}集`
      : ''
    return {
      ok: true,
      count: comments.length,
      comments,
      episodeTitle: [epTitle, ep.long_title ?? ''].filter(Boolean).join(' · '),
      animeTitle,
      sources: [{ key: 'bilibili', name: 'B站', count: comments.length }]
    }
  } catch {
    // B 站搜索被限流/条目不存在时静默走后续兜底
    return null
  }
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
  /** 这条手动映射是哪个模式下挑的：true=弹弹play直连，false/缺省=原多源模式 */
  onlyDandan?: boolean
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

function savePick(key: string, animeId: number, animeTitle: string, onlyDandan = false): void {
  pickCache.set(key, { animeId, animeTitle, at: Date.now(), ...(onlyDandan ? { onlyDandan: true } : {}) })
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
export async function searchDanmaku(keyword: string, onlyDandan = false): Promise<DanmakuHit[]> {
  const kw = keyword.trim()
  if (!kw) return []
  if (onlyDandan) {
    const [list, mapped] = await Promise.all([searchDanDanAnimes(kw), findDanDanByBangumi(kw)])
    const all = mapped && !list.some((a) => a.animeId === mapped.animeId) ? [mapped, ...list] : list
    return all.map((a) => ({
      animeId: a.animeId,
      animeTitle: a.animeTitle,
      typeDescription: a.typeDescription,
      episodeCount: a.episodeCount,
      source: 'dandan'
    }))
  }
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
  remember?: { name: string; animeTitle: string },
  onlyDandan = false
): Promise<DanmakuResult> {
  if (onlyDandan) return fetchDanmakuFromDanDan(animeId, epLabel, epIndex, remember)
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
      savePick(normalTitle(remember.name), animeId, remember.animeTitle, false)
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
    cache.set(`${normalTitle(remember?.name ?? '')}|${epNo}|all`, { at: Date.now(), result })
    return result
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹幕服务没响应：${(err as Error).message}` }
  }
}

/** 原多平台聚合弹幕流程：完全照旧，作为默认模式的主源 */
async function fetchDanmakuLegacy(
  title: string,
  epLabel: string,
  epIndex: number,
  mergeOn: boolean
): Promise<DanmakuResult> {
  const epNo = episodeNo(epLabel, epIndex)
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

    return {
      ok: true,
      count: mergedList.length,
      comments: mergedList,
      episodeTitle: base.ep.episodeTitle,
      animeTitle: best.animeTitle,
      sources
    }
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹幕服务没响应：${(err as Error).message}` }
  }
}

export async function fetchDanmaku(
  name: string,
  epLabel: string,
  epIndex: number,
  mergeOn = true,
  onlyDandan = false
): Promise<DanmakuResult> {
  const title = name.trim()
  if (!title) return { ok: false, count: 0, comments: [], error: '没有片名，找不到弹幕' }
  const epNo = episodeNo(epLabel, epIndex)
  const key = `${normalTitle(title)}|${epNo}|${onlyDandan ? 'dandan' : 'all'}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < 20 * 60_000) return hit.result

  // 用户手动指定过的，直接用他挑的那个条目；只认当前模式下存的那条，避免两个模式的 ID 混用
  loadPicks()
  const picked = pickCache.get(normalTitle(title))
  if (picked && (picked.onlyDandan === true) === onlyDandan) {
    const fromPick = await fetchDanmakuFrom(picked.animeId, epLabel, epIndex, undefined, onlyDandan)
    // 告诉界面这条是手动指定的，好让弹窗里能撤销
    if (fromPick.ok) {
      const out = { ...fromPick, picked: picked.animeTitle }
      cache.set(key, { at: Date.now(), result: out })
      return out
    }
    /* 挑过的条目这集没弹幕，退回自动匹配再试一次 */
  }

  if (onlyDandan) {
    const result = await fetchDanDanAuto(title, epLabel, epIndex)
    if (result.ok) cache.set(key, { at: Date.now(), result })
    return result
  }

  /*
   * 默认模式 = 原来的多平台聚合为主，弹弹play 同时并行兜底：
   * - 本地聚合拿到足够多的弹幕：直接用；
   * - 本地弹幕偏少：把弹弹play也并进来；
   * - 本地没这部/没这一集/服务没起来：只要弹弹play有就直接播弹弹play。
   * 并行发起是为了像谭雅战记这种本地源要等很久甚至搜不到时，不用干等 70 秒超时。
   */
  const ddPromise = fetchDanDanAuto(title, epLabel, epIndex)
  const localPromise = fetchDanmakuLegacy(title, epLabel, epIndex, mergeOn)
  localPromise.catch(() => undefined)

  const first = await Promise.race([
    localPromise.then((r) => ({ kind: 'local' as const, r })),
    ddPromise.then((r) => ({ kind: 'dd' as const, r }))
  ])

  let local: DanmakuResult | null = null
  let dd: DanmakuResult | null = null

  if (first.kind === 'local') {
    local = first.r
    if (local.ok && (local.count >= LOW_DANMAKU || !mergeOn)) {
      cache.set(key, { at: Date.now(), result: local })
      return local
    }
  } else {
    dd = first.r
    if (dd.ok) {
      // 弹弹play先回来了，再给本地聚合 2.5 秒机会；它要是有更全的就优先用本地的
      const grace = await Promise.race([
        localPromise.then((r) => ({ kind: 'local' as const, r })),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500))
      ])
      if (!grace) {
        // 本地聚合还在慢慢查各平台，先把弹弹play有的播出来，别干等
        cache.set(key, { at: Date.now(), result: dd })
        return dd
      }
      local = grace.r
    }
  }

  if (!local) local = await localPromise.catch(() => null)
  if (!dd) dd = await ddPromise

  if (!local || !local.ok) {
    if (dd?.ok) {
      cache.set(key, { at: Date.now(), result: dd })
      return dd
    }
    return local ?? dd ?? { ok: false, count: 0, comments: [], error: '没取到弹幕' }
  }

  if (local.count >= LOW_DANMAKU || !mergeOn) {
    cache.set(key, { at: Date.now(), result: local })
    return local
  }

  if (dd?.ok) {
    const { list: mergedList, sources } = mergeLists(local.comments, [
      { name: 'dandan', list: dd.comments }
    ])
    const out: DanmakuResult = {
      ...local,
      count: mergedList.length,
      comments: mergedList,
      sources
    }
    cache.set(key, { at: Date.now(), result: out })
    return out
  }

  cache.set(key, { at: Date.now(), result: local })
  return local
}
