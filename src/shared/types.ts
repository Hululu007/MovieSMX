/** 全局类型：主进程、预加载、渲染层共用 */

/** 订阅里的一个采集站点（苹果CMS v10 的 provide/vod JSON 接口） */
export interface Site {
  /** 本地生成的稳定 id（订阅更新时按 api 保留） */
  id: string
  name: string
  /** 接口地址，例：https://xx.com/api.php/provide/vod/ */
  api: string
  enabled: boolean
  /** 站点类型：不填或 cms = 苹果 CMS JSON 接口；bili = B站适配；m3u = 点播 M3U；catvod/drpy/xbpq = JS 脚本源；catpaw = 猫源服务包 */
  kind?: 'cms' | 'bili' | 'm3u' | 'catvod' | 'drpy' | 'xbpq' | 'catpaw'
  /** 第三方站点扩展参数（TVBox 的 ext 原样存成 JSON 字符串） */
  ext?: string
  /** 上次同步时间 */
  syncedAt?: number
}

/** 一个订阅（可以是一个 URL，也可以是本地文件） */
export interface Subscription {
  id: string
  name: string
  /** 远程 URL 或本地绝对路径 */
  url: string
  enabled: boolean
  /** D37 隐私空间：隐藏订阅只在解锁隐私空间后参与搜索和浏览 */
  hidden?: boolean
  sites: Site[]
  live: { name: string; url: string }[]
  syncedAt?: number
  error?: string
  /** 订阅来源类型：config / single / m3u / catpaw / js */
  sourceType?: string
}

/** 站点返回的一条影片 */
export interface Vod {
  siteId: string
  siteName: string
  vodId: string
  name: string
  /** 别名（采集站 vod_sub 里常有英文原名，烂番茄要靠它搜） */
  sub?: string
  /** 漫威/DC 归属（只有这两个分类里才有） */
  ip?: import('./ipdb').IpTag
  pic: string
  /** 采集站自带的横版轮播图（vod_pic_slide），详情接口里常有，Hero 兜底用 */
  picSlide?: string
  /** 采集站自带的 16:9 缩略图（vod_pic_thumb），没有轮播图时兜底 */
  picThumb?: string
  remarks: string
  year: string
  area: string
  lang: string
  actor: string
  director: string
  content: string
  score: string
  typeName: string
  /** 采集站的 vod_class（逗号分隔的类型标签，如「动作,科幻,奇幻」），供分类筛选使用 */
  classes?: string
}

export interface Episode {
  name: string
  url: string
}

/** 一条播放线路（站点里叫「线路一」「线路二」） */
export interface PlayLine {
  name: string
  episodes: Episode[]
}

export interface VodDetail extends Vod {
  lines: PlayLine[]
}

/* ------------------------------------------------------- 豆瓣 / 烂番茄资料 */

export interface Credit {
  name: string
  avatar?: string
  role?: string
  /** 豆瓣影人 ID（点开看演员详情与作品） */
  id?: string
  latin?: string
}

export interface ActorWork {
  id: string
  title: string
  year: string
  rating: number
  count: number
  pic: string
  roles: string[]
  url: string
}

export interface ActorInfo {
  id: string
  name: string
  latin: string
  avatar: string
  info: [string, string][]
  works: ActorWork[]
  /** 影人简介（豆瓣没资料时由百科等来源补） */
  bio?: string
  /** 资料主要来源：豆瓣 / 百度百科 / 360百科 / 必应 / IMDb */
  source?: string
}

export interface DoubanMeta {
  id: string
  title: string
  year: string
  rating: number
  ratingCount: number
  stars: number
  genres: string[]
  countries: string[]
  durations: string[]
  pubdate: string
  languages: string[]
  directors: Credit[]
  actors: Credit[]
  intro: string
  aka: string[]
  originalTitle: string
  isTv: boolean
  url: string
  pic: string
  /** 高清横版剧照（首页今日精选 Hero 使用，首次查到后随元数据缓存） */
  still?: string
}

/** 首页「今日精选」里的一部片 */
export interface TodayPick {
  vod: Vod
  /** 高清横版剧照；没查到时前端用海报模糊垫底 */
  still?: string
  /** 剧照图床要求的 Referer（豆瓣图床必须带；采集站/TMDB/AniList 不需要） */
  stillReferer?: string
  /** 剧照来源，方便排查兜底走到了哪一层 */
  stillSource?: 'douban' | 'site' | 'tmdb' | 'anilist' | 'bing' | 'baidu'
  doubanId?: string
  rating?: number
  genres?: string[]
}

/** 首页「今日精选」每日片单：同一天固定主题和 5 部片 */
export interface TodayPicks {
  date: string
  theme: {
    title: string
    subtitle: string
  }
  items: TodayPick[]
}

/** 分类页外部榜单条目：优先带匹配到的本地片源，未匹配则点击按片名搜索 */
export interface RankEntry {
  id: string
  name: string
  /** 用于匹配本地片源的多语言别名（如 AniList 的英文/日文原名） */
  aliases?: string[]
  pic: string
  /** 横版背景图（豆瓣等外部榜单自带的横图，没有时退回竖版海报） */
  backdrop?: string
  year?: string
  remarks?: string
  score?: string
  vod?: Vod | null
}

/** 分类页热门榜单卡片（Bangumi / TMDB / 站内兜底） */
export interface RankBoard {
  id: string
  title: string
  sub: string
  source: string
  updatedAt: number
  entries: RankEntry[]
}

export interface TomatoMeta {
  title: string
  year: string
  critics: number
  url: string
}

export interface FilmMeta {
  key: string
  name: string
  year: string
  douban?: DoubanMeta
  tomato?: TomatoMeta
  /** 抓详情时顺手存下的热门短评 */
  comments?: DoubanComment[]
  at: number
}

/** 海报角标用的轻量评分 */
export interface RatingHint {
  key: string
  douban?: number
  doubanCount?: number
  tomato?: number
}

export interface DoubanComment {
  user: string
  avatar: string
  rating: number
  text: string
  votes: number
  at: string
  /** 短评来源：豆瓣 / 猫眼 */
  source?: string
}

/** 同名影片在各站点的分布，用于「换片源」 */
export interface VodBundle {
  name: string
  pic: string
  remarks: string
  year: string
  items: Vod[]
}

export interface HistoryItem {
  siteId: string
  siteName: string
  vodId: string
  name: string
  pic: string
  /** 影片年份，老存档可能没有 */
  year?: string
  /** 国家/地区，老存档可能没有 */
  area?: string
  /** 类型，老存档可能没有 */
  typeName?: string
  lineIndex: number
  epIndex: number
  epName: string
  /** 秒 */
  position: number
  /** 秒，0 表示未知 */
  duration: number
  updatedAt: number
}

export interface HistoryGroup {
  key: string
  name: string
  pic: string
  items: HistoryItem[]
}

export interface FavoriteItem {
  siteId: string
  siteName: string
  vodId: string
  name: string
  pic: string
  remarks: string
  score: string
  /** 影片年份，老存档可能没有 */
  year?: string
  /** 国家/地区，老存档可能没有 */
  area?: string
  /** 类型，老存档可能没有 */
  typeName?: string
  addedAt: number
}

/** 追剧记录：一部剧一条，只记剧集 / 动漫 / 综艺，不放电影 */
export interface FollowItem {
  siteId: string
  siteName: string
  vodId: string
  name: string
  pic: string
  typeName?: string
  /** 国家/地区 */
  area?: string
  /** 影片年份 */
  year?: string
  /** 片源备注，如「更新至 13 集」 */
  remarks?: string
  /** 最新一集所在线路（选集最多的那条） */
  lineIndex: number
  /** 该线路当前可播的集数 */
  lineEpisodes: number
  /** 片源最新集数（选集数量和备注取大） */
  latestEpisodes: number
  /** 加入时 / 上次看到最新时的基线集数；latest > baseline 就是有更新 */
  baselineEpisodes: number
  /** 播放历史看到第几集（1 起，0 = 还没看） */
  seenEpisodes: number
  /** 上次通知到第几集，同一集只提醒一次 */
  lastNotifiedEpisodes: number
  /** 单部暂停提醒 */
  paused: boolean
  /** 最近一次检查失败的原因，成功后清空 */
  lastError?: string
  addedAt: number
  updatedAt: number
  checkedAt?: number
}

export interface FollowInput {
  siteId: string
  siteName?: string
  vodId: string
  name: string
  pic?: string
  typeName?: string
  area?: string
  year?: string
  remarks?: string
  lineIndex?: number
  latestEpisodes?: number
}

export interface FollowCheckResult {
  ok: boolean
  items: FollowItem[]
  updated: number
  errors: number
  checkedAt: number
  /** 主进程定时检查时，需要弹系统通知的条目（手动检查为空） */
  notifyItems?: FollowItem[]
  error?: string
}

export interface FollowSyncStatus {
  enabled: boolean
  configured: boolean
  url: string
  hasCode: boolean
  at: number
  error?: string
}

export interface FollowSyncResult {
  ok: boolean
  at?: number
  pulled?: number
  pushed?: number
  total?: number
  error?: string
}

export interface LiveChannel {
  name: string
  url: string
}

export interface LiveGroup {
  name: string
  channels: LiveChannel[]
}

/** 片源大类；marvel / dc 是本地规则表认出来的宇宙分类，不走站点分类接口；ethics 是隐藏分类 */
export type CatKey =
  | 'movie'
  | 'tv'
  | 'show'
  | 'anime'
  | 'doc'
  | 'ethics'
  | 'marvel'
  | 'dc'

/** 站点分类接口只认这几个 */
export type SiteCatKey = 'movie' | 'tv' | 'show' | 'anime' | 'doc' | 'ethics'

export interface CatFeed {
  items: Vod[]
  hasMore: boolean
}

export interface HomeSection {
  key: string
  title: string
  /** 副标题，一般是来源站点名 */
  sub?: string
  items: Vod[]
  error?: string
}

/** 一条弹幕 */
export interface DanmakuItem {  /** 视频里的出现时间（秒） */
  time: number
  text: string
  /** #rrggbb，空串表示白色 */
  color: string
  /** 1 滚动 4 底部 5 顶部 */
  mode: number
  /** 来自哪个弹幕源：tencent / youku / bilibili…，合并多源时才有 */
  src?: string
}

/** 本集弹幕按源汇总 */
export interface DanmakuSourceStat {
  /** 源字段：tencent / youku / bilibili… */
  key: string
  /** 中文名：腾讯 / 优酷 / B站… */
  name: string
  count: number
}

export interface DanmakuResult {
  ok: boolean
  count: number
  comments: DanmakuItem[]
  episodeTitle?: string
  animeTitle?: string
  /** 有值说明这条是用户自己手动指定的条目，可以在弹窗里撤销 */
  picked?: string
  /** 合并了哪些源、各多少条（按条数从多到少） */
  sources?: DanmakuSourceStat[]
  error?: string
}

/** 手动搜弹幕时列出来的一个候选条目 */
export interface DanmakuHit {
  animeId: number
  animeTitle: string
  /** 电影 / 电视剧 / 动漫… */
  typeDescription?: string
  episodeCount?: number
  /** tencent / youku / bilibili… */
  source?: string
}

/** 豆瓣观影状态：想看的原始值是 mark，在看是 doing，看过是 done */
export type DoubanStatus = 'doing' | 'mark' | 'done'

/** 豆瓣「看过 / 想看 / 在看」里的一条 */
export interface DoubanInterest {
  /** 豆瓣条目 id */
  id: string
  title: string
  year: string
  pic: string
  /** 豆瓣公共评分，0 表示还没出分 */
  rating: number
  /** 自己打的星，0 表示没打分 */
  myRating: number
  /** 豆瓣条目地址 */
  url: string
  /** 当前账号对这条的标记 */
  status: DoubanStatus
  createTime?: string
}

export interface DoubanInterestPage {
  ok: boolean
  total: number
  items: DoubanInterest[]
  error?: string
  /** 豆瓣 Cookie 失效或没登录 */
  needLogin?: boolean
}

export interface DoubanStatusResult {
  ok: boolean
  /** none 表示没在豆瓣标记 */
  status: DoubanStatus | 'none'
  error?: string
  needLogin?: boolean
}

/** 卡片右键豆瓣标记用：有豆瓣 id 就直接用，没有时按片名 + 年份匹配 */
export interface DoubanCardRef {
  name: string
  year?: string
  sub?: string
  doubanId?: string
}

export interface DoubanCardStatusResult extends DoubanStatusResult {
  /** 解析到的豆瓣条目 ID，找不到时为空 */
  id?: string
}

/** 首页自动隐藏「看过」用的轻量条目（不含图片等大字段） */
export interface DoubanWatchedItem {
  id: string
  title: string
  year: string
}

export interface DoubanWatchedResult {
  ok: boolean
  items: DoubanWatchedItem[]
  error?: string
  needLogin?: boolean
}

/** Bangumi 追番状态（与 Bangumi 收藏类型一一对应） */
export type BangumiStatus = 'want' | 'doing' | 'done' | 'hold' | 'drop'

/** 本地保存的一条 Bangumi 追番条目 */
export interface BangumiItem {
  /** Bangumi 条目 id（subject_id） */
  id: number
  /** 展示片名，优先中文名 */
  title: string
  /** 原名 */
  name: string
  /** 中文名 */
  nameCn: string
  year: string
  pic: string
  /** Bangumi 评分 0~10，0 表示暂无 */
  score: number
  eps: number
  status: BangumiStatus
  /** 本地最近修改时间（毫秒时间戳） */
  updatedAt: number
  summary?: string
}

export interface BangumiListResult {
  ok: boolean
  items: BangumiItem[]
  error?: string
}

/** 卡片右键查询 / 标记 Bangumi 状态用 */
export interface BangumiCardRef {
  name: string
  year?: string
  sub?: string
  bangumiId?: number
}

export interface BangumiCardStatusResult {
  ok: boolean
  status: BangumiStatus | 'none'
  /** 解析到的 Bangumi 条目 id */
  id?: number
  error?: string
}

/** Bangumi 同步冲突策略：0 本地优先 / 1 Bangumi 优先 / 2 最新优先 */
export type BangumiSyncPriority = 0 | 1 | 2

export interface BangumiSyncProgress {
  message: string
  current: number
  total: number
}

export interface BangumiSyncState {
  connected: boolean
  username: string
  enabled: boolean
  priority: BangumiSyncPriority
  syncing: boolean
  lastSyncAt: number
  lastError?: string
  progress?: BangumiSyncProgress
}

export interface BangumiSyncResult {
  ok: boolean
  uploaded?: number
  downloaded?: number
  total?: number
  error?: string
  state?: BangumiSyncState
}

export interface BangumiTokenResult {
  ok: boolean
  username?: string
  error?: string
  state?: BangumiSyncState
}

export interface BangumiEvent {
  state: BangumiSyncState
}

export type FeedbackKind = 'bug' | 'feature' | 'other'

export interface FeedbackInput {
  kind: FeedbackKind
  content: string
  /** QQ / 邮箱等联系方式，选填 */
  contact?: string
}

export interface FeedbackResult {
  ok: boolean
  id?: string
  error?: string
}

export interface AppSettings {
  /** 主题色（按钮 / 选中态 / 进度条等强调色） */
  accent: string
  /** 背景色（纯色底色，独立于主题色；旧存档没有时按 accent 兼容推导） */
  bgColor?: string
  /** 用户自定义保存的背景色球（按添加顺序，最多 5 个） */
  bgSwatches?: string[]
  /** 用户自定义保存的主题色球（按添加顺序，最多 5 个） */
  accentSwatches?: string[]
  /** 首页每个分区取多少条 */
  homeLimit: number
  /** 播放完自动下一集 */
  autoNext: boolean
  /** 显示弹幕 */
  danmaku: boolean
  /** 弹幕不透明度 0~1 */
  danmakuOpacity: number
  /** 弹幕占画面高度比例 0.25~1（老存档可能是 'full'|'half'|'quarter'，读取时归一） */
  danmakuArea: number
  /** 画面贴底：把上下黑边全搬到顶部，弹幕只在画面外的黑带里跑 */
  danmakuShift: boolean
  /**
   * 画面下方要不要留一条独立黑条放进度条和按钮（默认 false=不留）。
   * 不留：底栏完全透明，控件浮在画面上，静置一起淡出。
   * 留：黑条实心黑、常驻可点，窗口往下临时加高这一条，画面尺寸不变。
   */
  dockBar: boolean
  /** 弹幕字号 px（默认 25） */
  danmakuFontSize: number
  /** 弹幕行间距倍数（默认 1.6） */
  danmakuLineGap: number
  /** 弹幕滚动速度 px/s（默认 150，越大越快） */
  danmakuSpeed: number
  /** 防止弹幕重叠：没空轨道就等一等，默认开 */
  danmakuNoOverlap: boolean
  /** 多源弹幕合并：同一集同时吃多个平台的弹幕，默认开 */
  danmakuMerge: boolean
  /** 仅使用弹弹play：直接走弹弹play接口匹配和拉取，不走本地多平台聚合，默认关 */
  danmakuOnlyDandan?: boolean
  /** 豆瓣登录 Cookie（可选）：豆瓣对未登录 IP 一律 403 error 004，填了才抓得到评分 */
  doubanCookie?: string
  /** 首页自动隐藏豆瓣标记为「看过」的卡片（Hero + 首页片单，不影响搜索/收藏/追剧） */
  doubanHideWatched?: boolean
  /** Bangumi Access Token（可选）：用于同步追番状态 */
  bangumiAccessToken?: string
  /** 已验证的 Bangumi 用户名 */
  bangumiUsername?: string
  /** 自动同步追番：修改追番状态时同步到 Bangumi */
  bangumiSyncEnable?: boolean
  /** Bangumi 同步冲突策略：0 本地优先 / 1 Bangumi 优先 / 2 最新优先 */
  bangumiSyncPriority?: BangumiSyncPriority
  /** 上次 Bangumi 同步成功时间 */
  bangumiSyncAt?: number
  /** TMDB API Key（可选）：豆瓣/采集站都缺横版剧照时，用 TMDB backdrop 兜底 */
  tmdbApiKey?: string
  /**
   * 接管系统媒体控制（Windows 媒体中心 / 音量弹层 / 键盘媒体键），默认关。
   * 开了之后片名、封面、进度会出现在系统那边，耳机上的播放暂停键也能用。
   */
  mediaSession?: boolean
  /** HLS 前向缓冲秒数：30 标准 / 60 大 / 120 超大（高码率 4K 用大的不卡） */
  bufSec?: number
  /** 起播前先验证地址能不能通（默认关：直接起播最快） */
  preverify?: boolean
  /** 画面上长按时的倍速，默认 2 */
  holdRate?: number
  /** 海报上显示 4K/HDR/杜比 这类规格角标，默认开 */
  specBadges?: boolean
  /** 云同步目录（百度同步盘这类本地文件夹），空串=没设 */
  syncDir?: string
  /** 自动云同步：开机和定时各跑一次 */
  syncOn?: boolean
  /** 自动同步间隔（分钟），默认 10 */
  syncMins?: number
  /** 上次同步时间戳 */
  syncAt?: number
  /** 氛围光强度 0 关 / 1 轻 / 2 强 */
  ambient?: number
  /** 面板毛玻璃质感 */
  glass?: boolean
  /** 首页副标题文案（空串=不显示） */
  homeSub?: string
  /** 首页网格列数，0=按窗口自适应 */
  homeCols?: number
  /** 自有片库模式：首页只显示本地视频和 NAS 片库，隐藏在线找片与推荐入口 */
  libraryMode?: boolean
  /** 首页模块：精选口碑好片页签 */
  modPicks?: boolean
  /** 首页模块：漫威 / DC 页签 */
  modIp?: boolean
  /** 最小化时缩到托盘 */
  trayMin?: boolean
  /** 多弹幕源：弹幕服务地址列表，按优先顺序最多 8 个，第一个连不上自动切下一个 */
  danmakuBases?: string[]
  /** 直播测速归类：最近一次测速结果（url → 毫秒，-1=不通），只在本机用 */
  liveSpeed?: Record<string, number>
  /** 已加载过的内置频道库标记 */
  liveBuiltinAt?: number
  /** 个性化背景底图（本地图片绝对路径或内置底图名，空=没选过底图） */
  bgImage?: string
  /** 背景底图开关（false=临时关闭显示但保留所选底图，不清除） */
  bgOn?: boolean
  /** 背景底图模糊值（px，0~30） */
  bgBlur?: number
  /** 背景底图显示强度 0~100，越大底图越明显（默认 100） */
  bgStrength?: number
  /** 全局亮度 0~100：0 纯黑，50 原样，100 纯白（同时作用于壁纸与背景色） */
  bgBrightness?: number
  /** 全局对比度 -100~100：0 原样，-100 最平，+100 最强 */
  bgContrast?: number
  /** 文字亮度 0~100：0 纯黑，50 原样，100 纯白（作用于全站文字） */
  textBrightness?: number
  /** 追剧提醒总开关（默认开） */
  followNotify?: boolean
  /** 追剧检查间隔（分钟），默认 30 */
  followMins?: number
  /** 追剧跨设备同步服务地址（留空时显示内测中占位，由用户自行填写） */
  followSyncUrl?: string
  /** 追剧同步码：同一个码对应同一份追剧记录，相当于同步空间凭证 */
  followSyncCode?: string
  /** 追剧自动同步开关（默认开） */
  followSyncOn?: boolean
  /** 上次追剧同步成功时间 */
  followSyncAt?: number
  /** 上次追剧同步失败原因，成功后清空 */
  followSyncError?: string
  /** 底图关键色：black=深色罩 white=浅色罩，决定整体背景倾向（默认 black） */
  bgKey?: 'black' | 'white'
  /** 播放页 4K 超分档位：off 关闭 / performance 性能 / balanced 平衡 / quality 质量 */
  upscale?: UpscaleTier
  /** 播放画面缩放/比例：默认 / 16:9 / 4:3 / 填充 / 原始 / 裁剪 */
  videoZoom?: VideoZoomMode
  /** 解码方式：hard 硬件解码（默认）/ soft 软件解码（下次启动生效） */
  decodeMode?: DecodeMode
}

/** 播放画面缩放模式 */
export type VideoZoomMode = 'default' | '16:9' | '4:3' | 'fill' | 'original' | 'crop'

/** 视频解码方式：硬解 / 软解 */
export type DecodeMode = 'hard' | 'soft'

/**
 * 播放页 4K 超分档位：
 *   off / performance / balanced / quality = Anime4K v4.0.1 多档实时着色器
 *   fsr = AMD FidelityFX FSR 1（EASU 放大 + RCAS 锐化），轻量、对真人片源效果更自然
 */
export type UpscaleTier = 'off' | 'performance' | 'balanced' | 'quality' | 'fsr'

/** 当前帧 AI 超分可选模型：Real-CUGAN 偏动画，Real-ESRGAN 偏通用 */
export type AiUpscaleModel = 'realcugan' | 'realesrgan'

/** 当前帧 AI 超分进度（主进程推给界面，用于显示下载模型或推理阶段） */
export interface AiUpscaleProgress {
  model: AiUpscaleModel
  stage: 'downloading' | 'extracting' | 'processing' | 'done' | 'error'
  /** 下载进度 0~100；推理阶段为负数不显示 */
  percent?: number
  text?: string
}

/** 当前帧 AI 超分结果 */
export interface AiUpscaleResult {
  ok: boolean
  /** 用户主动取消（渲染层据此静默收起浮层，不当成失败报错） */
  canceled?: boolean
  /** 输出 PNG 的绝对路径 */
  path?: string
  /** 给 <img> 直接用的 mxfile:// 地址 */
  url?: string
  width?: number
  height?: number
  /** 本次推理耗时（毫秒） */
  ms?: number
  /** 错误原因（ok=false 时） */
  error?: string
}

/** 直播频道的一条线路（一个频道名下可以有多条地址） */
export interface LiveLine {
  name: string
  url: string
}

/** 详情页「全部线路」下拉里的一项 */
export interface AllLineItem {
  siteId: string
  siteName: string
  vodId: string
  /** 在该片源里的线路序号 */
  lineIndex: number
  lineName: string
  /** 本条线路的集数 */
  episodes: number
  /** 是否就是当前详情页所在的片源 */
  current: boolean
}

/** 测速归类结果 */
export interface LiveSpeedItem {
  url: string
  /** 毫秒；-1 = 不通/超时 */
  ms: number
  /** fast <800ms / ok <2500ms / slow 能通但慢 / dead 不通 */
  grade: 'fast' | 'ok' | 'slow' | 'dead'
}

/** 云同步一次的结果 */
export interface SyncResult {
  ok: boolean
  /** 同步目录 */
  dir?: string
  /** 同步时间 */
  at?: number
  /** 从云目录并入本机的条数（历史/收藏/订阅/弹幕映射合计） */
  pulled?: number
  /** 推上云的条数 */
  pushed?: number
  error?: string
}

/** 托盘菜单要知道的「现在在放什么」 */
export interface NowPlaying {
  title: string
  sub?: string
  playing: boolean
}

/** 托盘菜单发回来的动作 */
export type TrayCommand = 'play' | 'pause' | 'next' | 'prev'

/** 一个站点的播放健康度：成功/失败次数、平均首帧耗时、最近一次成败时间 */
export interface SiteHealth {
  ok: number
  fail: number
  /** 平均首帧耗时（毫秒），没有成功样本时为 0 */
  ms: number
  okAt: number
  failAt: number
}

export type SiteHealthMap = Record<string, SiteHealth>

/** 导出备份的结果 */
export interface BackupResult {
  ok: boolean
  canceled?: boolean
  /** 导出到哪、或者从哪导入 */
  path?: string
  /** 打包/还原了多少个文件 */
  files?: number
  /** 备份包多大（字节） */
  bytes?: number
  error?: string
}

export interface AppInfo {
  version: string
  userData: string
  platform: string
}

/** 解析出来的可播地址 */
export interface ResolveResult {
  ok: boolean
  url?: string
  /** true 表示原地址本身就是直链 */
  direct?: boolean
  error?: string
}

/** 播放页需要的全部信息，一次 IPC 拿齐，少来回 */
export interface PlayPayload {
  detail: VodDetail | null
  /** 同名的其它站点版本，用于换片源 */
  others: Vod[]
  /** 这个站点的接口地址，播放页拿它拼 Referer */
  siteApi?: string
  error?: string
}

/** 更新检查结果 */
export interface UpdateInfo {
  ok: boolean
  current: string
  latest?: string
  hasUpdate?: boolean
  notes?: string
  publishedAt?: string
  size?: number
  assetName?: string
  assetUrl?: string
  error?: string
}

/** 下载进度 */
export interface UpdateProgress {
  downloaded: number
  total: number
  percent: number
  /** 当前线路名，界面显示「GitHub 直连 / 镜像 1」这种 */
  line?: string
  /** 线路序号（1 起）与总数，用来说明正在试第几条 */
  lineIndex?: number
  lineCount?: number
  /** 实时速度，字节/秒 */
  speed?: number
  /** 这次是从断点续传接上的 */
  resumed?: boolean
}

/** 更新下载状态：关掉更新面板再打开时，按这个恢复进度或直接进入「已下载」 */
export interface UpdateStatus {
  phase: 'idle' | 'downloading' | 'ready'
  assetName?: string
  path?: string
  progress?: UpdateProgress
}

/** 更新包下载结果 */
export interface UpdateDownloadResult {
  ok: boolean
  path?: string
  error?: string
  canceled?: boolean
}

/** 安卓端（手机 / 平板）最新 APK 的信息 */
export interface ApkInfo {
  ok: boolean
  repo: string
  tag?: string
  title?: string
  size?: number
  publishedAt?: string
  assetUrl?: string
  pageUrl?: string
  error?: string
}

export interface ApkBundle {
  phone: ApkInfo
  pad: ApkInfo
}

/** 一个可下载的历史版本（电脑端 / 安卓端都走这套） */
export interface ReleaseItem {
  tag: string
  title?: string
  publishedAt?: string
  size: number
  assetName: string
  assetUrl: string
  kind: 'exe' | 'zip' | 'apk'
  /** GitHub Release 附件累计下载次数（不等于独立用户数，但能看版本分布） */
  downloads?: number
  /** 这次更新的文字简介（从 release 正文扒成纯文本） */
  notes?: string
}

export interface ReleaseList {
  ok: boolean
  repo: string
  pageUrl: string
  items: ReleaseItem[]
  error?: string
}

export type ReleaseRepo = 'pc' | 'phone'

/** 本地视频：拖进软件、或者从「打开文件」选的 */
export interface LocalVideo {
  path: string
  name: string
  size: number
  mtime: number
  /** 播放器用的 mxfile:// 地址 */
  url: string
}

/** 一次本地打开的结果：当前项 + 同目录的播放列表 */
export interface LocalFolder {
  ok: boolean
  error?: string
  dir: string
  files: LocalVideo[]
  /** 当前项在 files 里的下标，-1 表示没有 */
  index: number
  current: LocalVideo | null
}

/** 本地文件重命名：改完顺手把整个文件夹重扫一遍，省得前端自己拼 */
export interface LocalRenameResult {
  ok: boolean
  error?: string
  /** 改名后的完整路径 */
  path?: string
  /** 改名后重新扫出来的同目录播放列表（当前项=改名后的那个文件） */
  folder?: LocalFolder
}

export type DlStatus = 'wait' | 'run' | 'pause' | 'done' | 'error' | 'cancel'

/** 一个下载任务 = 一集（或一部电影） */
export interface DlTask {
  id: string
  /** 片名，用来分组和建文件夹 */
  title: string
  year?: string
  /** 这一集叫什么（「第03集」），电影为空 */
  ep?: string
  /** 原始播放地址（重启后接着下要用） */
  url: string
  referer?: string
  /** 落盘后的完整路径 */
  file?: string
  status: DlStatus
  /** 已完成的字节 / 总字节（分片流拿不到总字节时 total=0，看 segDone/segTotal） */
  done: number
  total: number
  /** 分片进度，分片流用这个算百分比 */
  segDone: number
  segTotal: number
  /** 字节每秒 */
  speed: number
  /** 预计剩余秒数，-1 未知 */
  eta: number
  error?: string
  /** 备注，比如「已合成 mp4」「保留为 ts」 */
  note?: string
  createdAt: number
}

/** 下一条要下的东西：主进程自己去解析直链 */
export interface DlRequest {
  title: string
  year?: string
  referer?: string
  episodes: { name: string; url: string }[]
}

export interface DlState {
  dir: string
  tasks: DlTask[]
}

/** FFmpeg 状态：分片流要靠它合成 mp4 */
export interface FfState {
  installed: boolean
  path?: string
  size?: number
  /** 正在装的话是 0–100 */
  progress?: number
  installing?: boolean
  error?: string
}

/* --------------------------------------------------------------- D5 NAS 片库 */

export type NasKind = 'smb' | 'webdav' | 'openlist' | 'emby' | 'jellyfin' | 'plex'

export interface NasSource {
  id: string
  kind: NasKind
  name: string
  host?: string
  share?: string
  path?: string
  url?: string
  username?: string
  hasSecret: boolean
  connected?: boolean
  lastError?: string
  updatedAt?: number
}

export interface NasSourceInput {
  id?: string
  kind: NasKind
  name?: string
  host?: string
  share?: string
  path?: string
  url?: string
  username?: string
  password?: string
  token?: string
}

export interface NasEntry {
  id: string
  name: string
  type: 'folder' | 'video'
  url?: string
  size?: number
  mtime?: number
}

export interface NasBrowseResult {
  ok: boolean
  entries: NasEntry[]
  error?: string
  title?: string
}

export interface NasSearchItem extends NasEntry {
  sourceId: string
  sourceName: string
  sourceKind: NasKind
  /** 所在目录，用于结果里提示位置 */
  folder?: string
}

export interface NasSearchResult {
  ok: boolean
  items: NasSearchItem[]
  sources: number
  errors?: string[]
}

/* --------------------------------------------------------------- D37 隐私空间 */

export interface PrivacyStatus {
  hasPin: boolean
  unlocked: boolean
  favorites: number
  history: number
  hiddenSubs: number
}

/* --------------------------------------------------------------- D36 局域网互传 */

export interface P2PFile {
  id: string
  name: string
  size: number
}

export interface P2POffer {
  ok: boolean
  code?: string
  expiresAt?: number
  files?: P2PFile[]
  port?: number
  error?: string
}

export interface P2PPeer {
  ok: boolean
  name?: string
  files?: P2PFile[]
  error?: string
}

export interface P2PReceiveResult {
  ok: boolean
  saved?: string[]
  error?: string
}

/* --------------------------------------------------------------- AI 找片 */

/** 一个已保存的 AI 服务商配置（BYOK 多模型） */
export interface AiProfile {
  id: string
  name: string
  baseUrl: string
  model: string
  hasKey: boolean
  /** 已保存的 key 脱敏后的样子，方便确认没填错 */
  keyHint?: string
  active?: boolean
}

/** AI 找片的接口配置：key 只在主进程里，界面只知道有没有配 */
export interface AiConfig {
  baseUrl: string
  model: string
  hasKey: boolean
  keyHint?: string
  activeId?: string
  profiles?: AiProfile[]
}

export interface AiConfigPatch {
  /** 传 id 编辑指定配置；不传则改当前激活的 */
  id?: string
  /** true 表示新建一条配置 */
  add?: boolean
  name?: string
  baseUrl?: string
  model?: string
  apiKey?: string
  activeId?: string
  remove?: boolean
}

/** 模型返回的一次工具调用 */
export interface AiToolCall {
  id: string
  name: string
  /** 原始 JSON 字符串，解析失败就当空对象 */
  args: string
}

/** 发给模型的单条消息（OpenAI 兼容格式） */
export interface AiTurn {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  toolCalls?: AiToolCall[]
  toolCallId?: string
}

/** 一次补全的结果 */
export interface AiChatResult {
  ok: boolean
  content?: string
  toolCalls?: AiToolCall[]
  error?: string
  /** 这轮用掉多少 token，界面右下角显示 */
  usage?: { prompt: number; completion: number }
}

/** 数据源健康检查里单个站点的结果 */
export interface SiteProbe {
  id: string
  name: string
  ok: boolean
  ms: number
  error?: string
}

/** 弹幕节点连通性 */
export interface DanmakuProbe {
  base: string
  ok: boolean
  ms: number
  error?: string
}

/** 设置页「数据源健康」面板用的完整报告 */
export interface SourceHealthReport {
  at: number
  sites: SiteProbe[]
  danmaku: DanmakuProbe[]
  douban: {
    hasCookie: boolean
    cooling: boolean
    until?: number
    strikes?: number
  }
  tmdb: boolean
  ai: boolean
  stats: SiteHealthMap
  covers: { files: number; bytes: number }
}

/** 下载磁盘可用空间 */
export interface DlDiskInfo {
  dir: string
  free: number
  total: number
  ok: boolean
  error?: string
}

/** 设置页「缓存与诊断」：各类缓存占用明细 */
export interface CacheUsage {
  /** 封面 / 横图磁盘缓存（含旧版 covers_bak） */
  cover: { files: number; bytes: number }
  /** Chromium 网络与着色器缓存（Cache、Code Cache、GPUCache 等） */
  web: { files: number; bytes: number }
  /** AI 超分模型（realcugan / realesrgan），清空后下次用会重新下载 */
  aiModels: { files: number; bytes: number }
  /** 全部缓存合计 */
  totalBytes: number
  /** 各项可清理的字节数（当前与 totalBytes 一致） */
  at: number
}

export const IPC = {
  info: 'app:info',
  metaTouch: 'meta:touch',
  metaHints: 'meta:hints',
  metaWarm: 'meta:warm',
  metaDetail: 'meta:detail',
  metaComments: 'meta:comments',
  metaCredits: 'meta:credits',
  metaPortraits: 'meta:portraits',
  metaActor: 'meta:actor',
  metaBackdrop: 'meta:backdrop',
  metaRating: 'meta:rating',
  ipFeed: 'ip:feed',
  updateCheck: 'update:check',
  updateDownload: 'update:download',
  updateInstall: 'update:install',
  updateStatus: 'update:status',
  updateCancel: 'update:cancel',
  updateOpenDir: 'update:open-dir',
  androidLatest: 'android:latest',
  updateReleases: 'update:releases',
  updateProgress: 'update:progress',
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  subsList: 'subs:list',
  subsAdd: 'subs:add',
  subsRemove: 'subs:remove',
  subsToggle: 'subs:toggle',
  subsSync: 'subs:sync',
  subsSyncAll: 'subs:sync-all',
  subsOpenCatPaw: 'subs:open-catpaw',
  home: 'home:load',
  homeCached: 'home:cached',
  categoryFeed: 'cat:feed',
  categoryReseed: 'cat:reseed',
  /** 精选片单：按豆瓣高分/公认好片的名单去各站现搜，摆在分类页最前 */
  curated: 'cat:curated',
  /** 精选口碑好片整页：五个榜单混合抽取 */
  curatedMix: 'cat:curatedMix',
  /** 首页今日精选：每日固定主题 + 5 部片 + 高清横版剧照 */
  todayPicks: 'cat:todayPicks',
  /** 五个分类页的每日精选 Hero：按分类从对应口碑片单里抽 5 部 */
  categoryHero: 'cat:categoryHero',
  /** 分类页热门榜单：动漫 / 电影 / 纪录片 / 综艺 */
  categoryRankings: 'cat:rankings',
  /** Hero 推荐反馈：不感兴趣 / 换一批 / 换一张剧照 */
  heroDismiss: 'cat:hero-dismiss',
  heroRefresh: 'cat:hero-refresh',
  heroStillRetry: 'cat:hero-still-retry',
  /** 数据源健康检查与封面缓存管理 */
  healthCheck: 'health:check',
  coverCacheStats: 'cover:cache-stats',
  coverCacheClear: 'cover:cache-clear',
  cacheUsage: 'cache:usage',
  cacheClearAll: 'cache:clear-all',
  /** 崩溃日志：上报 / 读取 / 导出 / 清空 */
  crashReport: 'crash:report',
  crashRead: 'crash:read',
  crashExport: 'crash:export',
  crashClear: 'crash:clear',
  /** 下载磁盘空间 */
  dlDisk: 'dl:disk',
  search: 'search:query',
  searchChunk: 'search:chunk',
  suggest: 'search:suggest',
  detail: 'detail:get',
  play: 'play:payload',
  others: 'play:others',
  danmaku: 'danmaku:get',
  danmakuSearch: 'danmaku:search',
  danmakuPick: 'danmaku:pick',
  danmakuForget: 'danmaku:forget',
  resolve: 'play:resolve',
  historyList: 'library:history',
  historyRecord: 'library:record',
  historyRemove: 'library:history-remove',
  historyClear: 'library:history-clear',
  favList: 'library:favs',
  favAdd: 'library:fav-add',
  favRemove: 'library:fav-remove',
  /** 追剧：列表 / 添加 / 移除 / 暂停提醒 / 检查更新 / 推送变更 / 通知点击打开页面 */
  followList: 'follow:list',
  followAdd: 'follow:add',
  followRemove: 'follow:remove',
  followPause: 'follow:pause',
  followCheck: 'follow:check',
  followChanged: 'follow:changed',
  followOpen: 'follow:open',
  followTestNotify: 'follow:test-notify',
  followSyncStatus: 'follow:sync-status',
  followSyncNow: 'follow:sync-now',
  followSyncSet: 'follow:sync-set',
  live: 'live:load',
  liveRefresh: 'live:refresh',
  winMin: 'win:min',
  winMax: 'win:max',
  winClose: 'win:close',
  winState: 'win:state',
  winStateChanged: 'win:state-changed',
  winCloseRequest: 'win:close-request',
  winCloseAnswer: 'win:close-answer',
  /** 鼠标侧键：上侧键=后退，下侧键=前进 */
  navMouse: 'nav:mouse',
  winPin: 'win:pin',
  /** 播放态：窗口最小尺寸放开到浮窗大小，退出播放再还原 */
  winPlay: 'win:play',
  /** 独立黑条模式下把窗口往下加高/缩回，画面尺寸保持不变 */
  winPad: 'win:pad',
  doubanLogin: 'douban:login',
  doubanInterests: 'douban:interests',
  doubanStatus: 'douban:status',
  doubanMark: 'douban:mark',
  doubanWatched: 'douban:watched',
  doubanCardStatus: 'douban:card-status',
  doubanCardMark: 'douban:card-mark',
  /** Bangumi 追番同步：状态 / 验证 Token / 开关 / 策略 / 列表 / 同步 / 卡片标记 / 事件 */
  bangumiStatus: 'bangumi:status',
  bangumiSaveToken: 'bangumi:save-token',
  bangumiSetEnabled: 'bangumi:set-enabled',
  bangumiSetPriority: 'bangumi:set-priority',
  bangumiLogout: 'bangumi:logout',
  bangumiList: 'bangumi:list',
  bangumiSyncNow: 'bangumi:sync-now',
  bangumiCardStatus: 'bangumi:card-status',
  bangumiCardMark: 'bangumi:card-mark',
  bangumiEvent: 'bangumi:event',
  feedbackSubmit: 'feedback:submit',
  /** 系统屏幕亮度：读取当前亮度 / 设置亮度 */
  displayBrightness: 'display:brightness',
  displayBrightnessSet: 'display:brightness-set',
  openExternal: 'app:open-external',
  copyText: 'app:copy-text',
  readClipboard: 'app:read-clipboard',
  /** 站点健康度：读全部 / 记一次结果 */
  statsGet: 'stats:get',
  statsHit: 'stats:hit',
  /** 数据一键导出 / 导入 */
  backupExport: 'backup:export',
  backupImport: 'backup:import',
  /** 本地视频：打开对话框 / 扫同目录播放列表 / 在文件夹中显示 */
  localOpen: 'local:open',
  localFolder: 'local:folder',
  localReveal: 'local:reveal',
  localRename: 'local:rename',
  /** 主进程把「双击进来的文件」推给界面 */
  localOpenPath: 'local:open-path',
  /** 下载：列表 / 加任务 / 暂停 / 继续 / 取消 / 重试 / 打开 / 删任务 / 换目录 */
  dlList: 'dl:list',
  dlAdd: 'dl:add',
  dlPause: 'dl:pause',
  dlResume: 'dl:resume',
  dlCancel: 'dl:cancel',
  dlRetry: 'dl:retry',
  dlReveal: 'dl:reveal',
  dlRemove: 'dl:remove',
  dlDir: 'dl:dir',
  dlSetDir: 'dl:set-dir',
  dlPickDir: 'dl:pick-dir',
  dlPump: 'dl:pump',
  /** 队列变了推给界面 */
  dlEvent: 'dl:event',
  /** FFmpeg：查状态 / 装 / 卸 */
  ffStatus: 'ff:status',
  ffInstall: 'ff:install',
  ffRemove: 'ff:remove',
  ffEvent: 'ff:event',
  /** 当前帧 AI 超分：执行 / 查工具状态 / 打开结果目录 / 进度推送 */
  aiUpscaleRun: 'ai-upscale:run',
  aiUpscaleCancel: 'ai-upscale:cancel',
  aiUpscaleStatus: 'ai-upscale:status',
  aiUpscaleOpenDir: 'ai-upscale:open-dir',
  aiUpscaleReveal: 'ai-upscale:reveal',
  aiUpscaleEvent: 'ai-upscale:event',
  /** AI 搜剧：配置 / 模型列表 / 一轮对话 */
  aiConfig: 'ai:config',
  aiConfigSet: 'ai:config-set',
  aiModels: 'ai:models',
  aiChat: 'ai:chat',
  /** 云同步（百度同步盘目录）：立即同步 / 查状态 / 选目录 / 同步完成的推送 */
  syncNow: 'sync:now',
  syncStatus: 'sync:status',
  syncPickDir: 'sync:pick-dir',
  syncDone: 'sync:done',
  /** 托盘：关窗行为读写 / 界面上报在放什么 / 托盘菜单发回的动作 */
  trayCloseGet: 'tray:close-get',
  trayCloseSet: 'tray:close-set',
  trayMedia: 'tray:media',
  trayCommand: 'tray:command',
  /** 线路聚合：一部片全部片源的全部线路 */
  allLines: 'detail:all-lines',
  /** 直播：测速归类 / 导入本地文件 / 粘贴文本导入 */
  liveSpeed: 'live:speed',
  liveImport: 'live:import',
  liveImportText: 'live:import-text',
  /** 封面后台预取（先落内存/磁盘缓存，切页不断流） */
  coverPrefetch: 'cover:prefetch',
  /** 个性化：选本地图片当软件底图 */
  pickBgImage: 'app:pick-bg-image',
  /** D5 NAS：列表 / 保存 / 删除 / 测试 / 浏览 */
  nasList: 'nas:list',
  nasSave: 'nas:save',
  nasRemove: 'nas:remove',
  nasTest: 'nas:test',
  nasBrowse: 'nas:browse',
  nasSearch: 'nas:search',
  nasShares: 'nas:shares',
  /** D37 隐私空间：状态 / 设置密码 / 解锁 / 上锁 / 收藏 / 历史 / 隐藏订阅搜索 */
  privacyStatus: 'privacy:status',
  privacySetPin: 'privacy:set-pin',
  privacyUnlock: 'privacy:unlock',
  privacyLock: 'privacy:lock',
  privacyFavs: 'privacy:favs',
  privacyFavAdd: 'privacy:fav-add',
  privacyFavRemove: 'privacy:fav-remove',
  privacyHistory: 'privacy:history',
  privacyRecord: 'privacy:record',
  privacySearch: 'privacy:search',
  /** 订阅隐私标记 */
  subsHide: 'subs:hide',
  /** D36 局域网 P2P：生成接收码 / 查询对方 / 接收文件 */
  p2pOffer: 'p2p:offer',
  p2pResolve: 'p2p:resolve',
  p2pReceive: 'p2p:receive',
  p2pStatus: 'p2p:status'
} as const
