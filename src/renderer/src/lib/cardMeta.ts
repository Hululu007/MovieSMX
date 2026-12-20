/** 从采集站年份字段里提取四位年份，拿不到就返回空串 */
export function cardYear(raw?: string): string {
  const m = String(raw ?? '').match(/(?:19|20)\d{2}/)
  return m ? m[0] : ''
}

const AREA_ALIAS: Record<string, string> = {
  大陆: '中国大陆',
  内地: '中国大陆',
  香港: '中国香港',
  台湾: '中国台湾',
  澳门: '中国澳门'
}

/** 取第一个国家/地区，并把「大陆」这类简写补全 */
export function cardArea(raw?: string): string {
  const first = String(raw ?? '')
    .split(/[\/,，、|]+/)
    .map((s) => s.trim())
    .filter(Boolean)[0]
  if (!first) return ''
  return AREA_ALIAS[first] || first
}

/** 取一个类型；有多个时优先挑「剧情」以外的那个，去掉末尾的「片」 */
export function cardGenre(raw?: string | string[]): string {
  const list = (Array.isArray(raw) ? raw : String(raw ?? '').split(/[\/,，、|]+/))
    .map((s) => String(s).trim())
    .filter(Boolean)
  if (!list.length) return ''
  const picked = list.find((s) => s !== '剧情' && s !== '其他') || list[0]
  return picked.replace(/片$/, '') || picked
}

function cardFields(
  remarks?: string,
  year?: string,
  area?: string,
  typeName?: string | string[]
): { status: string; area: string; genre: string; year: string } {
  const y = cardYear(year)
  const r = String(remarks ?? '').trim()
  let status = r
  if (status && y && status.includes(y)) {
    status = status
      .replace(y, '')
      .replace(/[\s·•/|-]+$/, '')
      .trim()
  }
  return { status, area: cardArea(area), genre: cardGenre(typeName), year: y }
}

/**
 * 海报卡片片名下方的副标题：
 * 状态 · 国家/地区 · 类型 · 年份，例如「正片 · 美国 · 科幻 · 2024」。
 * 缺哪项跳过哪项；状态里自带年份时把年份挪到最后，不重复拼。
 */
export function cardMeta(
  remarks?: string,
  year?: string,
  fallback?: string,
  area?: string,
  typeName?: string | string[]
): string {
  const f = cardFields(remarks, year, area, typeName)
  const bits: string[] = []
  for (const b of [f.status, f.area, f.genre, f.year]) {
    if (!b || bits.includes(b)) continue
    bits.push(b)
  }
  if (bits.length) return bits.join(' · ')
  return String(fallback ?? '').trim()
}

/**
 * 窄卡片用的两行副标题：
 * 状态太长（更新至 12 集 / HD中字国语）时单独一行，下面放 国家 · 类型 · 年份；
 * 状态很短（HD / 正片）时把它和国家放第一行，类型和年份放第二行。
 */
export function cardMetaLines(
  remarks?: string,
  year?: string,
  area?: string,
  typeName?: string | string[]
): string[] {
  const f = cardFields(remarks, year, area, typeName)
  const tail = [f.area, f.genre, f.year].filter(Boolean).join(' · ')
  if (f.status && f.status.length > 5) {
    return tail ? [f.status, tail] : [f.status]
  }
  const first = [f.status, f.area].filter(Boolean).join(' · ')
  const second = [f.genre, f.year].filter(Boolean).join(' · ')
  if (first && second) return [first, second]
  if (first) return [first]
  if (second) return [second]
  return tail ? [tail] : []
}