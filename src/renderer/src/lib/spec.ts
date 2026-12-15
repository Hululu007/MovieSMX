/**
 * 规格角标：从片名/备注/副标题里认出 4K、HDR、杜比、蓝光这些规格，
 * 在海报角上打个小徽章。纯文本匹配，认不出来就不打，绝不瞎标。
 */

export interface SpecBadge {
  key: string
  label: string
}

const RULES: { key: string; label: string; re: RegExp }[] = [
  { key: 'dovi', label: '杜比视界', re: /杜比视界|dolby\s?vision|dovi/i },
  { key: 'atmos', label: '全景声', re: /全景声|atmos/i },
  { key: 'uhd', label: '4K', re: /4k|2160[pi]|uhd/i },
  { key: 'hdr', label: 'HDR', re: /hdr10\+?|hdr/i },
  { key: 'bd', label: '蓝光', re: /蓝光|blu-?ray|bdrip|remux|原盘/i },
  { key: 'fps60', label: '60帧', re: /60\s?帧|60fps/i },
  { key: 'hq', label: '高码', re: /高码|高帧率|高码率/i }
]

/** 同一部片最多挂三个角标，多了会把海报糊住 */
export function specOf(...texts: (string | undefined | null)[]): SpecBadge[] {
  const all = texts.filter(Boolean).join(' ')
  if (!all) return []
  const out: SpecBadge[] = []
  for (const r of RULES) {
    if (out.length >= 3) break
    if (r.re.test(all)) out.push({ key: r.key, label: r.label })
  }
  return out
}