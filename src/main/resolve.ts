import type { ResolveResult } from '@shared/types'
import { fetchText } from './cms'
import { resolveBiliPage } from './bili'

const MEDIA_EXT = /\.(m3u8|mp4|flv|mkv|ts)$/i

/** 把解析阶段的网络错误归成人能看懂的失败原因，方便判断是源挂了还是 CDN 拒绝 */
function describeResolveError(err: unknown): string {
  const msg = String((err as Error)?.message ?? err ?? '')
  if (/abort|timeout|ETIMEDOUT/i.test(msg)) return '播放页连接超时（15 秒无响应）'
  const status = /HTTP\s+(\d{3})/i.exec(msg)?.[1]
  if (status === '403') return '播放页返回 HTTP 403（可能被防盗链或 CDN 拒绝）'
  if (status === '404' || status === '410') return `播放页返回 HTTP ${status}（地址已失效）`
  if (status) return `播放页请求失败（HTTP ${status}）`
  if (/fetch failed|ECONNRESET|ECONNREFUSED|ENOTFOUND|network/i.test(msg)) {
    return '播放页网络请求失败（域名不可达或被拒绝）'
  }
  return msg || '播放页解析失败'
}

/** 地址本身就是可播的媒体文件（而不是一个网页） */
export function isDirectMedia(url: string): boolean {
  try {
    const u = new URL(url)
    if (!/^https?:$/.test(u.protocol)) return false
    return MEDIA_EXT.test(u.pathname)
  } catch {
    return false
  }
}

/** 从播放页 HTML 里捞直链：先认苹果CMS 的 player_aaaa，再退回全页正则 */
function extractFromHtml(html: string): string | null {
  const unescaped = html.replace(/\\\//g, '/')

  // 经典写法：var player_aaaa={"url":"https://.../index.m3u8", ...}
  const playerMatch = /"url"\s*:\s*"([^"]+)"/i.exec(unescaped)
  if (playerMatch && isDirectMedia(playerMatch[1])) return playerMatch[1]

  // 有的站把地址写在 var url = '...' / src="..."
  const patterns = [
    /(?:var\s+)?url\s*[:=]\s*['"]([^'"]+\.(?:m3u8|mp4)[^'"]*)['"]/i,
    /src\s*=\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/i,
    /(https?:\/\/[^\s'"<>]+\.(?:m3u8|mp4)[^\s'"<>]*)/i
  ]
  for (const re of patterns) {
    const m = re.exec(unescaped)
    if (m && m[1]) return m[1]
  }
  return null
}

/**
 * 把「站点给的播放地址」变成能直接喂给 video 的地址。
 * 直链直接用；网页就抓一次 HTML 找直链。
 */
export async function resolvePlayUrl(raw: string, referer?: string): Promise<ResolveResult> {
  if (!raw) return { ok: false, error: '播放地址为空' }
  // 脚本 / 猫源源：选集里存的是线路 flag + 集 id，调运行时换成真实地址
  if (raw.startsWith('mxplay://')) {
    try {
      const u = new URL(raw)
      const site = u.searchParams.get('site') || ''
      const flag = u.searchParams.get('flag') || ''
      const id = u.searchParams.get('id') || ''
      if (!site || !id) return { ok: false, error: '片源播放参数不完整' }
      const { resolveRuntimePlay } = await import('./service')
      const url = await resolveRuntimePlay(site, flag, id)
      if (!url) return { ok: false, error: '解析为空：片源没有返回播放地址' }
      if (isDirectMedia(url)) return { ok: true, url, direct: true }
      // 有些蜘蛛返回的是解析页地址，再走一次页面抓直链
      return await resolvePlayUrl(url, referer)
    } catch (err) {
      return { ok: false, error: (err as Error).message || '片源解析失败' }
    }
  }
  if (isDirectMedia(raw)) return { ok: true, url: raw, direct: true }
  // B站适配源：选集里存的是 B站播放页地址，走 B站 playurl 接口换成 mp4 直链
  if (/bilibili\.com\/video\/BV[0-9A-Za-z]+/i.test(raw)) {
    try {
      const url = await resolveBiliPage(raw)
      return { ok: true, url, direct: false }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  }
  try {
    const html = await fetchText(raw, referer, 15000)
    const found = extractFromHtml(html)
    if (!found) return { ok: false, error: '解析为空：播放页里没找到 m3u8/mp4 地址' }
    // 有些播放页给的是 /2024/x/index.m3u8 这种相对地址，按播放页的域名补全
    return { ok: true, url: absoluteUrl(found, raw), direct: false }
  } catch (err) {
    return { ok: false, error: describeResolveError(err) }
  }
}

function absoluteUrl(found: string, pageUrl: string): string {
  if (/^https?:\/\//i.test(found)) return found
  if (found.startsWith('//')) return `https:${found}`
  try {
    const base = new URL(pageUrl)
    if (found.startsWith('/')) return `${base.origin}${found}`
    return new URL(found, base.href).toString()
  } catch {
    return found
  }
}
