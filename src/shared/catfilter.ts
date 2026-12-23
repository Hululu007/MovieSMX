/**
 * 分类页筛选（电影 / 剧集 / 综艺 / 动漫 / 纪录片）共用的规则与选项。
 * 主进程和渲染进程都从这里取，避免两边对「地区 / 类型 / 年份」的理解不一致。
 */
import type { Vod } from './types'

export const FILTER_CATS = ['movie', 'tv', 'show', 'anime', 'doc'] as const
export type FilterCat = (typeof FILTER_CATS)[number]
const FILTER_SET = new Set<string>(FILTER_CATS)

export function isFilterCat(key: string): key is FilterCat {
  return FILTER_SET.has(key)
}

export interface CatFilter {
  year: string
  region: string
  genre: string
}

export interface CatFilterOption {
  value: string
  label: string
}

export const EMPTY_CAT_FILTER: CatFilter = { year: 'all', region: 'all', genre: 'all' }

export function normalizeCatFilter(raw?: Partial<CatFilter> | null): CatFilter {
  const pick = (v: unknown): string =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, 30) : 'all'
  return {
    year: pick(raw?.year),
    region: pick(raw?.region),
    genre: pick(raw?.genre)
  }
}

export function catFilterActive(filter?: Partial<CatFilter> | null): boolean {
  if (!filter) return false
  return (
    (!!filter.year && filter.year !== 'all') ||
    (!!filter.region && filter.region !== 'all') ||
    (!!filter.genre && filter.genre !== 'all')
  )
}

export function catFilterCount(filter?: Partial<CatFilter> | null): number {
  if (!filter) return 0
  let n = 0
  if (filter.year && filter.year !== 'all') n++
  if (filter.region && filter.region !== 'all') n++
  if (filter.genre && filter.genre !== 'all') n++
  return n
}

export const YEAR_FILTER_OPTIONS: CatFilterOption[] = [
  { value: 'all', label: '全部' },
  { value: '2026', label: '2026' },
  { value: '2025', label: '2025' },
  { value: '2024', label: '2024' },
  { value: '2023', label: '2023' },
  { value: '2022', label: '2022' },
  { value: '2021', label: '2021' },
  { value: '2020', label: '2020' },
  { value: '2010s', label: '2010年代' },
  { value: '2000s', label: '2000年代' },
  { value: 'older', label: '更早' }
]

export const REGION_FILTER_OPTIONS: CatFilterOption[] = [
  { value: 'all', label: '全部' },
  { value: 'cn', label: '中国大陆' },
  { value: 'hk', label: '中国香港' },
  { value: 'tw', label: '中国台湾' },
  { value: 'us', label: '美国' },
  { value: 'jp', label: '日本' },
  { value: 'kr', label: '韩国' },
  { value: 'gb', label: '英国' },
  { value: 'fr', label: '法国' },
  { value: 'de', label: '德国' },
  { value: 'in', label: '印度' },
  { value: 'th', label: '泰国' },
  { value: 'other', label: '其他' }
]

const GENRE_MAP: Record<FilterCat, string[]> = {
  movie: [
    '动作',
    '喜剧',
    '爱情',
    '科幻',
    '恐怖',
    '剧情',
    '战争',
    '悬疑',
    '犯罪',
    '奇幻',
    '冒险',
    '惊悚',
    '动画',
    '灾难'
  ],
  tv: [
    '剧情',
    '爱情',
    '悬疑',
    '犯罪',
    '喜剧',
    '科幻',
    '古装',
    '动作',
    '家庭',
    '战争',
    '奇幻',
    '惊悚',
    '历史',
    '武侠',
    '青春'
  ],
  show: [
    '真人秀',
    '脱口秀',
    '音乐',
    '选秀',
    '访谈',
    '游戏',
    '旅游',
    '运动',
    '喜剧',
    '亲子',
    '文化',
    '竞技'
  ],
  anime: [
    '动画',
    '奇幻',
    '冒险',
    '热血',
    '搞笑',
    '恋爱',
    '科幻',
    '校园',
    '战斗',
    '治愈',
    '悬疑',
    '武侠',
    '古装'
  ],
  doc: [
    '纪录片',
    '历史',
    '传记',
    '犯罪',
    '战争',
    '音乐',
    '运动',
    '艺术',
    '文化',
    '剧情',
    '短片',
    '家庭',
    '冒险'
  ]
}

export function genreFilterOptions(bucket: FilterCat): CatFilterOption[] {
  return [
    { value: 'all', label: '全部' },
    ...GENRE_MAP[bucket].map((g) => ({ value: g, label: g }))
  ]
}

const GENRE_ALIASES: Record<string, string[]> = {
  动作: ['动作', '武打', '功夫', '枪战'],
  喜剧: ['喜剧', '搞笑', '幽默'],
  爱情: ['爱情', '恋爱'],
  科幻: ['科幻', '未来'],
  恐怖: ['恐怖'],
  剧情: ['剧情', '文艺'],
  战争: ['战争', '军事'],
  悬疑: ['悬疑', '推理', '侦探'],
  犯罪: ['犯罪', '黑帮'],
  奇幻: ['奇幻', '魔幻', '玄幻'],
  冒险: ['冒险', '探险'],
  惊悚: ['惊悚'],
  动画: ['动画', '动漫', '卡通'],
  灾难: ['灾难'],
  古装: ['古装', '古代'],
  家庭: ['家庭', '亲情'],
  历史: ['历史'],
  武侠: ['武侠', '功夫'],
  青春: ['青春', '校园'],
  真人秀: ['真人秀', '真人騷'],
  脱口秀: ['脱口秀', '笑话'],
  音乐: ['音乐', '歌舞'],
  选秀: ['选秀', '才艺'],
  访谈: ['访谈', '谈话'],
  游戏: ['游戏', '电竞'],
  旅游: ['旅游', '旅行', '户外'],
  运动: ['运动', '体育', '竞技'],
  亲子: ['亲子', '儿童', '少儿'],
  文化: ['文化', '人文'],
  竞技: ['竞技', '比赛', '运动'],
  热血: ['热血', '少年'],
  搞笑: ['搞笑', '喜剧', '幽默'],
  恋爱: ['恋爱', '爱情'],
  校园: ['校园', '青春'],
  战斗: ['战斗', '热血'],
  治愈: ['治愈', '日常'],
  纪录片: ['纪录片', '纪录', '纪实', '记录'],
  自然: ['自然', '动物', '生态'],
  人文: ['人文', '文化'],
  科技: ['科技', '科学'],
  美食: ['美食', '饮食'],
  社会: ['社会', '纪实'],
  传记: ['传记', '人物'],
  探险: ['探险', '冒险', '户外'],
  地理: ['地理', '风景', '旅行'],
  科普: ['科普', '科学', '科技'],
  艺术: ['艺术', '绘画', '音乐']
}

export function genreTextMatches(text: string, genre: string): boolean {
  const raw = String(text ?? '')
  if (!raw.trim()) return false
  const aliases = GENRE_ALIASES[genre] ?? [genre]
  const tokens = raw
    .split(/[,，、/|;；·\s]+/)
    .map((t) => t.trim())
    .filter(Boolean)
  return tokens.some((token) => {
    const t = token.replace(/(片|剧|类)$/u, '')
    return aliases.some((a) => token.includes(a) || t === a)
  })
}

export function genreMatchesVod(v: Vod, genre: string): boolean {
  if (genre === 'all') return true
  return genreTextMatches(`${v.classes ?? ''},${v.typeName ?? ''}`, genre)
}

/** 把 vod_area / 站点分类名归一成筛选用的地区 id；识别不了返回 'other' */
export function regionIdOf(raw: unknown): string {
  const full = String(raw ?? '').replace(/\s+/g, '').toLowerCase()
  if (!full) return ''
  // 合拍片常见「中国大陆 / 中国香港」「美国 / 英国」，按署名第一个地区归档，避免单选地区时摇摆
  const s = full.split(/[\/／、,，]/)[0] || full
  if (/香港|hongkong|(?<![a-z])hk(?![a-z])/.test(s)) return 'hk'
  if (/台湾|台灣|taiwan/.test(s)) return 'tw'
  if (/澳门|澳門|macau|macao/.test(s)) return 'other'
  if (/大陆|内地|国产|中国大陆|中国/.test(s)) return 'cn'
  if (/美国|美國|usa|unitedstates|america/.test(s)) return 'us'
  if (/英国|英國|uk|unitedkingdom|britain|england/.test(s)) return 'gb'
  if (/法国|法國|france/.test(s)) return 'fr'
  if (/德国|德國|germany|deutschland/.test(s)) return 'de'
  if (/印度|india/.test(s)) return 'in'
  if (/泰国|泰國|thailand/.test(s)) return 'th'
  if (/日本|japan/.test(s)) return 'jp'
  if (/韩国|韓國|korea/.test(s)) return 'kr'
  if (/欧美|歐美|海外|其他|other/.test(s)) return 'other'
  return 'other'
}

/** 服务端筛选参数只对明确支持年份/地区的源有加成，不支持的源本地过滤兜底 */
export function regionServerValue(region: string): string | undefined {
  const map: Record<string, string> = {
    cn: '大陆',
    hk: '香港',
    tw: '台湾',
    us: '美国',
    jp: '日本',
    kr: '韩国',
    gb: '英国',
    fr: '法国',
    de: '德国',
    in: '印度',
    th: '泰国'
  }
  return map[region]
}

function yearMatches(rawYear: unknown, value: string): boolean {
  const m = String(rawYear ?? '').match(/\d{4}/)
  if (!m) return false
  const y = Number(m[0])
  if (!Number.isFinite(y)) return false
  if (value === 'older') return y < 2000
  if (value === '2000s') return y >= 2000 && y <= 2009
  if (value === '2010s') return y >= 2010 && y <= 2019
  const exact = Number(value)
  return Number.isFinite(exact) && y === exact
}

export function matchCatFilter(v: Vod, filter?: Partial<CatFilter> | null): boolean {
  if (!filter) return true
  if (filter.year && filter.year !== 'all' && !yearMatches(v.year, filter.year)) return false
  if (filter.region && filter.region !== 'all' && regionIdOf(v.area) !== filter.region) return false
  if (filter.genre && filter.genre !== 'all' && !genreMatchesVod(v, filter.genre)) return false
  return true
}

export function catFilterSummary(bucket: FilterCat, filter: CatFilter): string[] {
  const out: string[] = []
  if (filter.year !== 'all') {
    out.push(YEAR_FILTER_OPTIONS.find((o) => o.value === filter.year)?.label ?? filter.year)
  }
  if (filter.region !== 'all') {
    out.push(REGION_FILTER_OPTIONS.find((o) => o.value === filter.region)?.label ?? filter.region)
  }
  if (filter.genre !== 'all') {
    out.push(genreFilterOptions(bucket).find((o) => o.value === filter.genre)?.label ?? filter.genre)
  }
  return out
}