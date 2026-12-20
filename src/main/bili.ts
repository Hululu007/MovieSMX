import { net } from 'electron'
import type { Site, Vod, VodDetail } from '@shared/types'
import { fetchText } from './cms'

/**
 * B站公开接口适配（测试源）。
 * 只做三件事：按关键词/分类搜视频、取分P列表、把播放页地址解析成 mp4 直链。
 * 直链需要带 Referer: https://www.bilibili.com/，主进程已通过 webRequest 统一补上。
 */

const UA_REF_SEARCH = 'https://search.bilibili.com/'
const UA_REF_BILI = 'https://www.bilibili.com/'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** 已知的 B站 CDN 后缀；北方节点 302 到的具体 PCDN 域名会动态记进 biliMediaHosts */
const BILI_HOST_SUFFIXES = [
  'bilivideo.com',
  'bilivideo.cn',
  'nexitech.cn',
  'acgvideo.com',
  'hdslb.com',
  'bilibili.com',
  'biliapi.net',
  'szbdyd.com'
]
const biliMediaHosts = new Set<string>()

export function registerBiliHost(raw: string): void {
  try {
    const u = new URL(raw)
    if (/^https?:$/.test(u.protocol) && u.hostname) biliMediaHosts.add(u.hostname.toLowerCase())
  } catch {
    /* ignore */
  }
}

export function isBiliHost(hostname: string): boolean {
  const h = hostname.toLowerCase()
  if (biliMediaHosts.has(h)) return true
  return BILI_HOST_SUFFIXES.some((suffix) => h === suffix || h.endsWith(`.${suffix}`))
}

interface BiliSearchItem {
  bvid?: string
  aid?: number
  title?: string
  pic?: string
  author?: string
  play?: number
  duration?: string
  pubdate?: number
  typename?: string
  description?: string
}

interface BiliSearchResp {
  code?: number
  message?: string
  data?: { result?: BiliSearchItem[]; numResults?: number; pages?: number }
}

interface BiliPage {
  cid?: number
  page?: number
  part?: string
  duration?: number
}

interface BiliViewResp {
  code?: number
  message?: string
  data?: {
    bvid?: string
    aid?: number
    title?: string
    pic?: string
    desc?: string
    pubdate?: number
    duration?: number
    owner?: { name?: string }
    pages?: BiliPage[]
    stat?: { view?: number; danmaku?: number }
  }
}

interface BiliPlayResp {
  code?: number
  message?: string
  data?: {
    quality?: number
    durl?: { url?: string; backup_url?: string[] }[]
  }
}

export interface BiliClass {
  id: string
  name: string
}

export const BILI_CLASSES: BiliClass[] = [{ id: '戏曲', name: '戏曲' }]

interface BiliQuery {
  kw: string
  /** B站 duration：0 全部 / 1 十分钟以内 / 2 10-30 分钟 / 3 30-60 分钟 / 4 60 分钟以上 */
  duration?: number
  order?: 'click' | 'totalrank' | 'pubdate'
}

/** 挑的是 B站上播放量高、内容相对完整的关键词，避免首页全是切片广告 */
const QUERIES: Record<string, BiliQuery[]> = {
  戏曲: [
    { kw: '京剧', duration: 4, order: 'click' },
    { kw: '黄梅戏', duration: 4, order: 'click' },
    { kw: '豫剧', duration: 4, order: 'click' },
    { kw: '越剧', duration: 4, order: 'click' },
    { kw: '评剧', duration: 4, order: 'click' }
  ]
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function getJson<T>(url: string, referer: string): Promise<T> {
  let lastErr: unknown = null
  for (let tryN = 0; tryN < 3; tryN++) {
    try {
      const text = await fetchText(url, referer, 10000, 0)
      // 被限流时 B站会返回 HTML 错误页，不是 JSON
      if (!text || /^\s*</.test(text)) throw new Error('B站接口限流，稍后再试')
      return JSON.parse(text) as T
    } catch (err) {
      lastErr = err
      const msg = String((err as Error)?.message ?? '')
      if (tryN < 2) await sleep(/412|限流|abort|timeout/i.test(msg) ? 800 * (tryN + 1) : 300)
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('B站接口请求失败')
}

function decodeHtml(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCharCode(Number(d)))
    .replace(/\s+/g, ' ')
    .trim()
}

function fixPic(pic: string | undefined): string {
  const p = (pic ?? '').trim()
  if (!p) return ''
  if (p.startsWith('//')) return `https:${p}`
  return p.replace(/^http:\/\//i, 'https://')
}

function yearOf(stamp: number | undefined): string {
  if (!stamp) return ''
  const d = new Date(stamp * 1000)
  return Number.isNaN(d.getTime()) ? '' : String(d.getFullYear())
}

function playText(n: number | undefined): string {
  const v = Number(n ?? 0)
  if (!v) return ''
  if (v >= 1e8) return `${(v / 1e8).toFixed(1)}亿播放`
  if (v >= 1e4) return `${(v / 1e4).toFixed(1)}万播放`
  return `${v}播放`
}

function mapSearchItem(site: Site, it: BiliSearchItem, typeName: string): Vod | null {
  const bvid = (it.bvid ?? '').trim()
  if (!bvid) return null
  const title = decodeHtml(it.title ?? '') || bvid
  const play = playText(it.play)
  return {
    siteId: site.id,
    siteName: site.name,
    vodId: bvid,
    name: title,
    pic: fixPic(it.pic),
    remarks: play || String(it.duration ?? ''),
    year: yearOf(it.pubdate),
    area: 'B站',
    lang: '',
    actor: it.author ?? '',
    director: '',
    content: decodeHtml(it.description ?? ''),
    score: '',
    typeName
  }
}

const searchCache = new Map<string, { at: number; items: BiliSearchItem[] }>()

async function rawSearch(q: BiliQuery, page: number): Promise<BiliSearchItem[]> {
  const key = `${q.kw}|${q.duration ?? 0}|${q.order ?? 'click'}|${page}`
  const hit = searchCache.get(key)
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.items

  const u = new URL('https://api.bilibili.com/x/web-interface/search/type')
  u.searchParams.set('search_type', 'video')
  u.searchParams.set('keyword', q.kw)
  u.searchParams.set('order', q.order ?? 'click')
  u.searchParams.set('page', String(Math.min(Math.max(1, page), 10)))
  u.searchParams.set('page_size', '10')
  if (q.duration) u.searchParams.set('duration', String(q.duration))

  try {
    const r = await getJson<BiliSearchResp>(u.toString(), UA_REF_SEARCH)
    if (r.code === 0 && r.data?.result) {
      searchCache.set(key, { at: Date.now(), items: r.data.result })
      return r.data.result
    }
    return []
  } catch {
    return []
  }
}

/** 分类列表：每个关键词各取一页，再按名次交错排开，避免第一屏清一色同一个剧种 */
export async function biliClasses(_site?: Site): Promise<BiliClass[]> {
  return BILI_CLASSES
}

export async function biliList(site: Site, typeId: string, page = 1): Promise<Vod[]> {
  const cls = BILI_CLASSES.find((c) => c.id === typeId) ?? BILI_CLASSES[0]
  const qs = QUERIES[cls.name] ?? QUERIES[cls.id] ?? []
  if (!qs.length) return []

  const buckets: BiliSearchItem[][] = []
  for (let i = 0; i < qs.length; i++) {
    if (i > 0) await sleep(180)
    buckets.push(await rawSearch(qs[i], page))
  }

  const out: Vod[] = []
  const seen = new Set<string>()
  const maxLen = buckets.reduce((m, b) => Math.max(m, b.length), 0)
  for (let idx = 0; idx < maxLen; idx++) {
    for (const b of buckets) {
      const it = b[idx]
      if (!it?.bvid || seen.has(it.bvid)) continue
      if (cls.id === '戏曲') {
        const title = decodeHtml(it.title ?? '')
        // B站搜索会把「穿越剧」「清宫剧」当成「越剧」的近义词，也会混进影视解说、慕课教学等非戏曲正片
        if (
          /穿越|解说|清宫|下饭|神剧|电视剧|连续剧|短剧|动漫|动画|游戏|reaction|慕课|课程|讲座|公开课|教学|教程|课件|微课|片花|预告|混剪|翻唱|伴奏/i.test(
            title
          )
        ) {
          continue
        }
        if (
          !/京剧|黄梅戏|豫剧|越剧|评剧|昆曲|戏曲|戏剧|折子戏|名段|全剧|唱段|梆子|花鼓|秦腔|川剧|潮剧|沪剧|淮剧|晋剧|二人台|梨园/.test(
            title
          )
        ) {
          continue
        }
      }
      seen.add(it.bvid)
      const vod = mapSearchItem(site, it, cls.name)
      if (vod) out.push(vod)
    }
  }
  return out
}

export async function biliSearch(site: Site, keyword: string, page = 1): Promise<Vod[]> {
  const kw = keyword.trim()
  if (!kw) return []
  const items = await rawSearch({ kw, duration: 0, order: 'click' }, page)
  return items
    .map((it) => mapSearchItem(site, it, ''))
    .filter((v): v is Vod => !!v && !!v.pic)
}

type BiliViewData = NonNullable<BiliViewResp['data']>

const viewCache = new Map<string, { at: number; data: BiliViewData }>()

async function fetchView(bvid: string): Promise<BiliViewData> {
  const hit = viewCache.get(bvid)
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.data
  const r = await getJson<BiliViewResp>(
    `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
    UA_REF_BILI
  )
  if (r.code !== 0 || !r.data) throw new Error(r.message || 'B站没有返回视频信息')
  viewCache.set(bvid, { at: Date.now(), data: r.data })
  return r.data
}

export async function biliDetail(site: Site, vodId: string): Promise<VodDetail | null> {
  const bvid = vodId.trim()
  if (!/^BV[0-9A-Za-z]+$/i.test(bvid)) return null
  const d = await fetchView(bvid)
  const pages = (d.pages ?? []).filter((p) => p.cid)
  const eps =
    pages.length > 1
      ? pages.slice(0, 50).map((p) => ({
          name: decodeHtml(p.part ?? '') || `第 ${p.page ?? 1} 段`,
          url: `https://www.bilibili.com/video/${bvid}?p=${p.page ?? 1}`
        }))
      : [{ name: '正片', url: `https://www.bilibili.com/video/${bvid}?p=1` }]

  return {
    siteId: site.id,
    siteName: site.name,
    vodId: bvid,
    name: decodeHtml(d.title ?? '') || bvid,
    pic: fixPic(d.pic),
    picSlide: fixPic(d.pic),
    remarks: playText(d.stat?.view) || String(d.duration ?? ''),
    year: yearOf(d.pubdate),
    area: 'B站',
    lang: '',
    actor: d.owner?.name ?? '',
    director: '',
    content: d.desc ?? '',
    score: '',
    typeName: '',
    lines: eps.length ? [{ name: 'B站', episodes: eps }] : []
  }
}

/** 探测一个 B站 mp4 候选地址；手动跟几跳 302，把跳转到的 PCDN 域名也登记进 Referer 白名单 */
async function probeBiliMedia(raw: string): Promise<{ ok: boolean; finalUrl?: string }> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 5000)
  try {
    let cur = raw
    for (let hop = 0; hop < 4; hop++) {
      registerBiliHost(cur)
      const res = await net.fetch(cur, {
        method: 'GET',
        redirect: 'manual',
        signal: ctl.signal,
        headers: {
          'User-Agent': UA,
          Referer: UA_REF_BILI,
          Range: 'bytes=0-0'
        }
      })
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location')
        try {
          await res.body?.cancel()
        } catch {
          /* ignore */
        }
        if (!loc) return { ok: false }
        cur = new URL(loc, cur).toString()
        continue
      }
      const ok = res.ok || res.status === 206
      try {
        await res.body?.cancel()
      } catch {
        /* ignore */
      }
      return { ok, finalUrl: cur }
    }
    return { ok: false }
  } catch {
    return { ok: false }
  } finally {
    clearTimeout(timer)
  }
}

/** B站播放页地址 → 可直接喂给 video 的 mp4 直链 */
export async function resolveBiliPage(raw: string): Promise<string> {
  const m = /bilibili\.com\/video\/(BV[0-9A-Za-z]+)/i.exec(raw)
  if (!m) throw new Error('不是 B 站视频地址')
  const bvid = m[1]
  let p = 1
  try {
    p = Math.max(1, Number(new URL(raw).searchParams.get('p') ?? '1') || 1)
  } catch {
    /* ignore */
  }
  const d = await fetchView(bvid)
  const pages = d.pages ?? []
  const page = pages.find((x) => x.page === p) ?? pages[0]
  const cid = page?.cid
  if (!cid) throw new Error('B站没返回分P信息')

  const u = new URL('https://api.bilibili.com/x/player/playurl')
  u.searchParams.set('bvid', bvid)
  u.searchParams.set('cid', String(cid))
  u.searchParams.set('qn', '80')
  u.searchParams.set('fnval', '1')
  u.searchParams.set('fnver', '0')
  u.searchParams.set('fourk', '1')
  u.searchParams.set('platform', 'html5')
  u.searchParams.set('high_quality', '1')
  const r = await getJson<BiliPlayResp>(u.toString(), UA_REF_BILI)
  if (r.code !== 0) throw new Error(r.message || `B站拒绝播放（${r.code}）`)
  const first = r.data?.durl?.[0]
  const candidates: string[] = []
  const push = (v: unknown): void => {
    if (typeof v !== 'string' || !/^https?:\/\//i.test(v)) return
    if (!candidates.includes(v)) candidates.push(v)
  }
  push(first?.url)
  for (const b of first?.backup_url ?? []) push(b)
  if (!candidates.length) throw new Error('B站没有返回可播放地址（可能需要登录或大会员）')

  // 先探测主地址，不通再换 backup_url；探测过程顺便把 302 后的 PCDN 域名记下来
  for (const cand of candidates) {
    registerBiliHost(cand)
    const probe = await probeBiliMedia(cand)
    if (probe.ok) {
      if (probe.finalUrl) registerBiliHost(probe.finalUrl)
      return cand
    }
  }
  return candidates[0]
}