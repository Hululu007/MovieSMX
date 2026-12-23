import { net } from 'electron'
import type { Episode, PlayLine, Vod, VodDetail } from '@shared/types'

/**
 * 苹果CMS v10 的公开 JSON 接口（provide/vod）。
 * 这套字段是行业通用的公开格式，不是某个项目的私有实现。
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export async function fetchText(url: string, referer?: string, timeout = 12000, retries = 1): Promise<string> {
  /** 连接被掐（fetch failed）在实际网络里挺常见，重试一次基本就好了 */
  const once = async (): Promise<string> => {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), timeout)
    try {
      // 走 Electron 的 Chromium 网络栈：自动跟随系统代理 / PAC，
      // Node 原生 fetch 是直连的，开代理时采集站会全部超时。
      const res = await net.fetch(url, {
        signal: ctl.signal,
        redirect: 'follow',
        headers: {
          'User-Agent': UA,
          Accept: 'application/json,text/html,*/*',
          ...(referer ? { Referer: referer } : {})
        }
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.text()
    } finally {
      clearTimeout(timer)
    }
  }
  try {
    return await once()
  } catch (err) {
    const msg = String((err as Error).message ?? '')
    // 只有网络层失败才值得重试；HTTP 4xx/5xx 重试也是白搭
    if (retries > 0 && /fetch failed|ECONNRESET|ETIMEDOUT|socket hang up|network|aborted/i.test(msg)) {
      await new Promise((r) => setTimeout(r, 350))
      return fetchText(url, referer, timeout, retries - 1)
    }
    throw err
  }
}

/** 接口地址可能带不带 query、以 / 结尾不带，这里统一拼参数 */
export function buildApiUrl(api: string, params: Record<string, string | number | undefined>): string {
  const u = new URL(api.trim())
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === '') continue
    u.searchParams.set(k, String(v))
  }
  return u.toString()
}

export interface RawVod {
  vod_id?: number | string
  vod_name?: string
  vod_sub?: string
  vod_pic?: string
  vod_pic_slide?: string
  vod_pic_thumb?: string
  vod_pic_screenshot?: string
  vod_remarks?: string
  vod_year?: string
  vod_area?: string
  vod_lang?: string
  vod_actor?: string
  vod_director?: string
  vod_content?: string
  vod_score?: string | number
  type_name?: string
  vod_class?: string
  vod_play_from?: string
  vod_play_url?: string
}

function stripTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .trim()
}

const GENERIC_EP = /^(?:正片|全集|高清|超清|蓝光|标清|抢先版?|hd|bd|tc|ts|cam|web-?dl|hdtv|dvd|完整版|中字|国语|粤语|双语中?字|高清中字|hd中字|超清中字)$/i

function decodeEpText(input: string): string {
  return input
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCharCode(Number(d)))
}

/**
 * 50 选集标题净化：采集站给的集名经常混着 HTML、广告尾巴、URL、全角空格、
 * 「第01集」「EP01」这类不统一编号，甚至一串网址直接顶到选集按钮上。
 * 这里只做保守清洗：能认出来的规范成「第 N 集 / 第 N 期」，认不出来的保留原名。
 */
export function cleanEpisodeName(raw: string | undefined, index: number, total = 0): string {
  let s = decodeEpText(String(raw ?? ''))
    .replace(/[\u200b-\u200f\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  // 整条就是网址 / 播放地址：别拿来当标题
  if (!s || /^(?:https?:\/\/|www\.)/i.test(s) || /\.(?:m3u8|mp4|flv|mkv)(?:\?.*)?$/i.test(s)) {
    return total > 1 || index > 0 ? `第 ${index + 1} 集` : '正片'
  }
  // 去掉采集站硬塞的尾巴：竖线/破折号后面跟着广告或域名
  s = s.replace(/\s*[|｜]\s*(?:www\.|https?:|[^\s|｜]{0,12}(?:网|影院|影视|资源|播放|线路)).*$/i, '')
  s = s.replace(/\s*[-—–_]\s*(?:https?:\/\/\S+|www\.\S+)$/i, '')
  // 书名号/方括号只是包了一层，不丢内容；圆括号里是「HD」「高清」这种备注就摘掉
  s = s.replace(/[【\[]\s*([^】\]]{1,30})\s*[】\]]/g, (_m, inner: string) => inner.trim())
  s = s.replace(/[（(]\s*(?:超清|高清|蓝光|中字|国语|粤语|hd|bd|1080p|4k|720p)\s*[）)]/gi, '')
  s = s.replace(/\s+/g, ' ').trim()
  // 统一编号写法：第01集 → 第1集；第001话 → 第1话；EP.03 / E03 → 第3集
  s = s.replace(/第\s*0*(\d+)\s*([集话話期回部篇])/g, (_m, n: string, u: string) => `第${Number(n)}${u}`)
  s = s.replace(/^(?:ep|e)\s*[._-]?\s*0*(\d+)$/i, (_m, n: string) => `第${Number(n)}集`)
  // 纯数字 / 前导零编号统一成「第 N 集」
  if (/^0*\d{1,4}$/.test(s)) s = `第${Number(s)}集`
  else if (/^0*\d{1,4}\s*[集话話期回]$/.test(s)) s = `第${parseInt(s, 10)}${s.slice(-1)}`
  // 多集时把「正片/高清/HD」这类没信息量的占位名按顺序编号
  if (GENERIC_EP.test(s)) {
    if (total > 1) s = `第 ${index + 1} 集`
    else if (/^(?:正片|全集)$/.test(s)) s = '正片'
  }
  // 太长的一律不是正经集名，别把按钮撑爆；选集列表视图需要集标题，放宽到 80 字
  if (s.length > 80) {
    const m = /第\s*\d+\s*[集话話期回部篇]/.exec(s)
    s = m ? m[0] : total > 1 || index > 0 ? `第 ${index + 1} 集` : '正片'
  }
  if (!s) return total > 1 || index > 0 ? `第 ${index + 1} 集` : '正片'
  return s
}

/** 把 vod_play_from / vod_play_url 拆成线路 + 集 */
export function parsePlayUrl(from: string | undefined, playUrl: string | undefined): PlayLine[] {
  if (!playUrl) return []
  const froms = (from ?? '').split('$$$')
  const groups = playUrl.split('$$$')
  return groups
    .map((group, gi): PlayLine => {
      const rawEps: { name: string; url: string }[] = []
      for (const seg of group.split('#')) {
        if (!seg.trim()) continue
        const idx = seg.indexOf('$')
        if (idx < 0) {
          rawEps.push({ name: '', url: seg.trim() })
          continue
        }
        const name = seg.slice(0, idx).trim()
        const url = seg.slice(idx + 1).trim()
        if (url) rawEps.push({ name, url })
      }
      const total = rawEps.length
      const episodes: Episode[] = rawEps.map((ep, ei) => ({
        name: cleanEpisodeName(ep.name, ei, total),
        url: ep.url
      }))
      const label = (froms[gi] ?? '').trim()
      return { name: label || `线路${gi + 1}`, episodes }
    })
    .filter((line) => line.episodes.length > 0)
}

/** 采集站图片字段偶尔是协议相对地址或夹着多个 URL，这里只取第一张合法 http(s) 图 */
export function normalizePicUrl(raw?: string): string {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  const m = text.match(/(?:https?:)?\/\/[^\s"',|#$]+/i)
  if (!m) return ''
  const url = m[0]
  const out = url.startsWith('//') ? `https:${url}` : url
  return /^https?:\/\//i.test(out) ? out : ''
}

export function toVod(raw: RawVod, siteId: string, siteName: string): Vod {
  const picSlide = normalizePicUrl(raw.vod_pic_slide)
  // 缩略图没有就退到剧照截图；两者都是横版，适合垫 Hero
  const picThumb = normalizePicUrl(raw.vod_pic_thumb) || normalizePicUrl(raw.vod_pic_screenshot)
  return {
    siteId,
    siteName,
    vodId: String(raw.vod_id ?? ''),
    name: (raw.vod_name ?? '').trim(),
    sub: stripTags(raw.vod_sub ?? '').replace(/\s+/g, ' ').slice(0, 300),
    pic: raw.vod_pic ?? '',
    ...(picSlide ? { picSlide } : {}),
    ...(picThumb ? { picThumb } : {}),
    remarks: raw.vod_remarks ?? '',
    year: raw.vod_year ?? '',
    area: raw.vod_area ?? '',
    lang: raw.vod_lang ?? '',
    actor: raw.vod_actor ?? '',
    director: raw.vod_director ?? '',
    content: stripTags(raw.vod_content ?? ''),
    score: raw.vod_score ? String(raw.vod_score) : '',
    typeName: raw.type_name ?? '',
    ...(raw.vod_class
      ? { classes: stripTags(String(raw.vod_class)).replace(/\s+/g, ' ').trim().slice(0, 200) }
      : {})
  }
}

interface RawClass {
  type_id?: number | string
  type_pid?: number | string
  type_name?: string
}

interface ApiPayload {
  list?: RawVod[]
  class?: RawClass[]
  total?: number
  msg?: string
}

/** 站点自己的分类表（苹果CMS 的 class 数组），用来把片源分类归到我们那几个大类 */
export async function listClasses(
  site: { id: string; name: string; api: string }
): Promise<{ id: string; pid: string; name: string }[]> {
  const url = buildApiUrl(site.api, { ac: 'list' })
  const text = await fetchText(url, undefined, 5000)
  const json = JSON.parse(text) as ApiPayload
  return (json.class ?? [])
    .map((c) => ({
      id: String(c.type_id ?? ''),
      pid: String(c.type_pid ?? '0'),
      name: (c.type_name ?? '').trim()
    }))
    .filter((c) => c.id && c.name)
}

function normSearchText(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * 有些采集站的 ac=detail / ac=videolist 不认 wd，无论搜什么都会吐回同一批「最近更新」。
 * 搜索接口返回后按片名、别名、演员、导演、分类、年份做一次关键词核对，把这类假命中挡掉。
 */
function matchesKeyword(v: Vod, wd: string): boolean {
  const q = normSearchText(wd)
  if (!q) return true
  const hay = normSearchText([v.name, v.sub, v.actor, v.director, v.typeName, v.year].filter(Boolean).join(' '))
  if (hay.includes(q)) return true
  const tokens = wd
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map(normSearchText)
    .filter(Boolean)
  return tokens.length > 1 && tokens.every((t) => hay.includes(t))
}

/** 搜索一个站点：videolist 与 detail 两个参数并行发，合并去重后再过滤假命中 */
export async function searchSite(
  site: { id: string; name: string; api: string },
  wd: string,
  timeout = 7000
): Promise<Vod[]> {
  const one = async (ac: string): Promise<Vod[]> => {
    const url = buildApiUrl(site.api, { ac, wd })
    const text = await fetchText(url, undefined, timeout)
    const json = JSON.parse(text) as ApiPayload
    return (json.list ?? [])
      .map((r) => toVod(r, site.id, site.name))
      .filter((v) => v.name && v.vodId)
  }
  const both = await Promise.allSettled([one('videolist'), one('detail')])
  const merged = new Map<string, Vod>()
  for (const r of both) {
    if (r.status !== 'fulfilled') continue
    for (const v of r.value) {
      if (!merged.has(v.vodId)) merged.set(v.vodId, v)
    }
  }
  return [...merged.values()].filter((v) => matchesKeyword(v, wd))
}

/** 拉一个站点的最近更新（首页推荐用） */
export async function listSite(
  site: { id: string; name: string; api: string },
  page = 1,
  typeId?: number | string,
  timeout = 12000,
  extra?: { year?: string; area?: string }
): Promise<Vod[]> {
  const url = buildApiUrl(site.api, {
    ac: 'detail',
    pg: page,
    t: typeId,
    year: extra?.year,
    area: extra?.area
  })
  const text = await fetchText(url, undefined, timeout)
  const json = JSON.parse(text) as ApiPayload
  return (json.list ?? [])
    .map((r) => toVod(r, site.id, site.name))
    .filter((v) => v.name && v.vodId)
}

/** 拉详情（含所有线路和集数） */
export async function detailSite(
  site: { id: string; name: string; api: string },
  vodId: string
): Promise<VodDetail | null> {
  const url = buildApiUrl(site.api, { ac: 'detail', ids: vodId })
  // 详情是进播放页的唯一闸门：给短一点的超时、不重试，慢站别把页面卡在「加载中」
  let text: string
  try {
    text = await fetchText(url, undefined, 8000, 0)
  } catch (e) {
    const msg = String((e as Error)?.message ?? '')
    if (/abort|timeout|ETIMEDOUT/i.test(msg)) throw new Error('片源 8 秒没响应，换个片源或稍后再试')
    throw new Error(`片源请求失败：${msg || '网络异常'}`)
  }
  const json = JSON.parse(text) as ApiPayload
  const raw = (json.list ?? [])[0]
  if (!raw) return null
  return {
    ...toVod(raw, site.id, site.name),
    lines: parsePlayUrl(raw.vod_play_from, raw.vod_play_url)
  }
}
