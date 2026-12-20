import type { ResolveResult } from '@shared/types'
import { fetchText } from './cms'
import { resolveBiliPage } from './bili'

const MEDIA_EXT = /\.(m3u8|mp4|flv|mkv|ts)$/i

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
    if (!found) return { ok: false, error: '页面里没找到 m3u8/mp4 地址' }
    // 有些播放页给的是 /2024/x/index.m3u8 这种相对地址，按播放页的域名补全
    return { ok: true, url: absoluteUrl(found, raw), direct: false }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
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
