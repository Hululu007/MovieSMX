/** 时间线条目与本地片库匹配用的提示（可选） */
export interface TimelineMatchHint {
  /** 对应 ipdb 的 series（或片名别名） */
  series?: string
  kind?: 'movie' | 'tv'
  /** 季号 / 系列第几部 */
  no?: number
  /** 现实上映年份（仅在同名作品冲突时用来区分） */
  year?: number
  /** 片名里必须包含的关键词 */
  keyword?: string
}