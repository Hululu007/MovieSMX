/** 追剧：主进程和界面共用的判断 / 解析小工具 */

export interface FollowLike {
  latestEpisodes?: number
  baselineEpisodes?: number
  paused?: boolean
}

/** 有更新 = 片源最新集数比加入 / 上次追平的基线多 */
export function followHasUpdate(f: FollowLike): boolean {
  return Number(f.latestEpisodes || 0) > Number(f.baselineEpisodes || 0)
}

/** 从「更新至第 13 集」「更新至13集」「13集全」里认集数；认不出返回 0 */
export function parseEpisodeCount(remarks?: string): number {
  const s = String(remarks ?? '').trim()
  if (!s) return 0
  // 先认「更新至/更新到 … 第 N 集」，再认普通「第 N 集」「N 集」
  const m =
    s.match(/(?:更新至|更新到|更至|更到|全)\s*第?\s*(\d{1,5})\s*集/) ||
    s.match(/第\s*(\d{1,5})\s*集/) ||
    s.match(/(\d{1,5})\s*集/)
  if (!m) return 0
  const n = Number(m[1])
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** 电影不参与追更；剧集 / 动漫 / 综艺 / 纪录片可以追 */
export function isFollowableType(typeName: string | undefined, isTv?: boolean, episodeCount = 0): boolean {
  if (isTv === true) return true
  const t = String(typeName ?? '').trim()
  if (t) {
    // 电影类（含「剧情片」「动作片」「动画片」这种 X片）先排除
    if (/(电影|片$)/.test(t) && !/(电视剧|连续剧|剧集|短剧|剧情剧)/.test(t)) return false
    if (/(电视剧|连续剧|剧集|短剧|国产剧|港台剧|日韩剧|欧美剧|海外剧|动漫|动画|番剧|国漫|日漫|综艺|真人秀|脱口秀)/.test(t)) {
      return true
    }
  }
  return episodeCount > 1
}

/** 卡片上显示的「最新集数」文案 */
export function latestEpisodeText(f: { latestEpisodes?: number; remarks?: string }): string {
  const r = String(f.remarks ?? '').trim()
  if (/期/.test(r) && !/集/.test(r)) return r
  const n = Number(f.latestEpisodes || parseEpisodeCount(r) || 0)
  return n > 0 ? `更新至 ${n} 集` : r || '集数未知'
}