/**
 * 所有远程封面都绕一层 smximg:// —— 主进程把图落到 data\covers，
 * 命中就直接读本地文件。所以重启后封面是秒出的，不会一张张重新拉。
 * thumb=true：网格卡片走小图（420 宽）这一级缓存，解码更快。
 */
export function imgUrl(src?: string, referer?: string, thumb?: boolean): string {
  if (!src) return ''
  if (!/^https?:\/\//i.test(src)) return src
  const r = referer ? `&r=${encodeURIComponent(referer)}` : ''
  const s = thumb ? '&s=1' : ''
  return `smximg://get/?u=${encodeURIComponent(src)}${r}${s}`
}

/** CSS background-image 用，自带 url("...") */
export function imgCss(src?: string, referer?: string, thumb?: boolean): string {
  const u = imgUrl(src, referer, thumb)
  return u ? `url("${u.replace(/"/g, '%22')}")` : 'none'
}