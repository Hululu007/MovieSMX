import type { CatFilter } from '@shared/catfilter'
import type {
  AiChatResult,
  AiConfig,
  AiConfigPatch,
  AiTurn,
  ApkBundle,
  AppInfo,
  AppSettings,
  BackupResult,
  CacheUsage,
  DanmakuHit,
  DanmakuResult,
  DlDiskInfo,
  DlRequest,
  DlState,
  DoubanCardRef,
  DoubanCardStatusResult,
  DoubanComment,
  ActorInfo,
  Credit,
  DoubanInterestPage,
  DoubanStatus,
  DoubanStatusResult,
  DoubanWatchedResult,
  BangumiCardRef,
  BangumiCardStatusResult,
  BangumiEvent,
  BangumiListResult,
  BangumiStatus,
  BangumiSyncResult,
  BangumiSyncState,
  BangumiTokenResult,
  FavoriteItem,
  FollowCheckResult,
  FollowInput,
  FollowItem,
  FollowSyncResult,
  FollowSyncStatus,
  FfState,
  AiUpscaleModel,
  AiUpscaleProgress,
  AiUpscaleResult,
  FilmMeta,
  HistoryGroup,
  HistoryItem,
  CatFeed,
  CatKey,
  HomeSection,
  LiveGroup,
  LocalFolder,
  LocalRenameResult,
  NasBrowseResult,
  NasSearchResult,
  NasSource,
  NasSourceInput,
  P2POffer,
  P2PPeer,
  P2PReceiveResult,
  PlayPayload,
  PrivacyStatus,
  RatingHint,
  ReleaseList,
  ReleaseRepo,
  SiteHealthMap,
  SourceHealthReport,
  Subscription,
  UpdateInfo,
  UpdateProgress,
  UpdateStatus,
  UpdateDownloadResult,
  Vod,
  VodBundle,
  VodDetail,
  NowPlaying,
  SyncResult,
  RankBoard,
  TodayPicks,
  TrayCommand
} from '@shared/types'

declare global {
  interface Window {
    api: {
      info: () => Promise<AppInfo>
      openExternal: (url: string) => Promise<void>
      /** 复制到剪贴板（主进程写，安卓 APK 直链用） */
      copyText: (text: string) => Promise<boolean>
      /** 读取剪贴板文本（搜索框右键粘贴用） */
      readClipboard: () => Promise<string>
      coverPrefetch: (urls: string[]) => Promise<void>
      pickBgImage: () => Promise<string>
      settings: {
        get: () => Promise<AppSettings>
        set: (patch: Partial<AppSettings>) => Promise<AppSettings>
      }
      /** 开豆瓣登录窗口，登录完自动保存 cookie */
      doubanLogin: () => Promise<{ ok: boolean; cookie?: string; error?: string }>
      /** 豆瓣「在看 / 想看 / 看过」：force 跳过缓存 */
      doubanInterests: (status: DoubanStatus, force?: boolean) => Promise<DoubanInterestPage>
      /** 查某部片在豆瓣的当前标记；none 表示没标记 */
      doubanStatus: (id: string) => Promise<DoubanStatusResult>
      /** 写回豆瓣状态；none 表示清除标记 */
      doubanMark: (
        id: string,
        status: DoubanStatus | 'none'
      ) => Promise<DoubanStatusResult>
      /** 豆瓣标记为「看过」的轻量列表，首页自动过滤用 */
      doubanWatched: () => Promise<DoubanWatchedResult>
      /** 卡片右键：查询某张卡在豆瓣的状态（无 ID 时按片名 + 年份匹配） */
      doubanCardStatus: (ref: DoubanCardRef) => Promise<DoubanCardStatusResult>
      /** 卡片右键：直接标记/取消豆瓣状态，返回实际写入的条目 ID */
      doubanCardMark: (
        ref: DoubanCardRef,
        status: DoubanStatus | 'none'
      ) => Promise<DoubanCardStatusResult>
      bangumi: {
        status: () => Promise<BangumiSyncState>
        saveToken: (token: string) => Promise<BangumiTokenResult>
        setEnabled: (enabled: boolean) => Promise<BangumiTokenResult>
        setPriority: (priority: number) => Promise<BangumiSyncState>
        logout: () => Promise<BangumiTokenResult>
        list: () => Promise<BangumiListResult>
        syncNow: () => Promise<BangumiSyncResult>
        cardStatus: (ref: BangumiCardRef) => Promise<BangumiCardStatusResult>
        cardMark: (ref: BangumiCardRef, status: BangumiStatus | 'none') => Promise<BangumiCardStatusResult>
        onEvent: (fn: (event: BangumiEvent) => void) => () => void
      }
      subs: {
        list: () => Promise<Subscription[]>
        add: (url: string, name?: string) => Promise<Subscription>
        remove: (id: string) => Promise<Subscription[]>
        toggle: (id: string, enabled: boolean) => Promise<Subscription[]>
        hide: (id: string, hidden: boolean) => Promise<Subscription[]>
        sync: (id: string) => Promise<Subscription>
        syncAll: () => Promise<Subscription[]>
        openCatPaw: (id: string) => Promise<string>
      }
      nas: {
        list: () => Promise<NasSource[]>
        save: (input: NasSourceInput) => Promise<NasSource>
        remove: (id: string) => Promise<NasSource[]>
        test: (input: NasSourceInput) => Promise<{ ok: boolean; error?: string }>
        browse: (id: string, folder?: string) => Promise<NasBrowseResult>
        search: (query: string) => Promise<NasSearchResult>
        shares: (host: string) => Promise<{ ok: boolean; shares: { name: string; comment?: string }[]; error?: string }>
      }
      privacy: {
        status: () => Promise<PrivacyStatus>
        setPin: (pin: string, currentPin?: string) => Promise<{ ok: boolean; error?: string }>
        unlock: (pin: string) => Promise<{ ok: boolean; error?: string }>
        lock: () => Promise<boolean>
        favs: () => Promise<FavoriteItem[]>
        addFav: (item: FavoriteItem) => Promise<FavoriteItem[]>
        removeFav: (siteId: string, vodId: string) => Promise<FavoriteItem[]>
        history: () => Promise<HistoryItem[]>
        record: (item: HistoryItem) => Promise<HistoryItem[]>
        search: (wd: string) => Promise<VodBundle[]>
      }
      p2p: {
        offer: () => Promise<P2POffer>
        status: () => Promise<{ active: boolean; code?: string; expiresAt?: number; remaining?: number; files?: { id: string; name: string; size: number }[] }>
        resolve: (code: string) => Promise<P2PPeer>
        receive: (code: string, ids?: string[]) => Promise<P2PReceiveResult>
      }
      home: () => Promise<HomeSection[]>
      homeCached: () => Promise<HomeSection[]>
      ip: {
        feed: (
          owner: 'marvel' | 'dc',
          force?: boolean
        ) => Promise<{ items: Vod[]; running: boolean; done: number; total: number; at: number }>
      }
      categoryFeed: (bucket: CatKey, page: number, filter?: Partial<CatFilter>) => Promise<CatFeed>
      categoryReseed: () => Promise<number>
      curated: (bucket: CatKey, n: number, salt?: number) => Promise<Vod[]>
      curatedMix: (n: number, salt?: number) => Promise<Vod[]>
      todayPicks: () => Promise<TodayPicks | null>
      categoryHero: (cat: string) => Promise<TodayPicks | null>
      categoryRankings: (cat: string) => Promise<RankBoard[]>
      heroDismiss: (name: string) => Promise<boolean>
      heroRefresh: (cat?: string) => Promise<TodayPicks | null>
      heroStillRetry: (name: string, year?: string, sub?: string) => Promise<{ ok: boolean; url?: string; source?: string }>
      healthCheck: () => Promise<SourceHealthReport>
      coverCacheStats: () => Promise<{ files: number; bytes: number }>
      coverCacheClear: () => Promise<{ removed: number; bytes: number }>
      cacheUsage: () => Promise<CacheUsage>
      cacheClearAll: () => Promise<{ ok: boolean; freedBytes: number; before: CacheUsage; after: CacheUsage }>
      crashReport: (kind: string, detail: string) => Promise<boolean>
      crashRead: () => Promise<{ ok: boolean; text: string; bytes: number; path: string; error?: string }>
      crashExport: () => Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>
      crashClear: () => Promise<boolean>
      search: (wd: string, streamId?: string) => Promise<VodBundle[]>
      suggest: (wd: string) => Promise<string[]>
      onSearchChunk: (fn: (streamId: string, bundles: VodBundle[]) => void) => () => void
      detail: (siteId: string, vodId: string) => Promise<VodDetail | null>
      play: (siteId: string, vodId: string) => Promise<PlayPayload>
      others: (siteId: string, vodId: string, name: string, streamId?: string) => Promise<Vod[]>
      onOthersChunk: (fn: (streamId: string, list: Vod[]) => void) => () => void
      allLines: (siteId: string, vodId: string, name: string) => Promise<import('@shared/types').AllLineItem[]>
      probeLine: (siteId: string, vodId: string, lineIndex: number) => Promise<{ ok: boolean; reason?: string }>
      danmaku: (
        name: string,
        epLabel: string,
        epIndex: number,
        merge?: boolean,
        onlyDandan?: boolean
      ) => Promise<DanmakuResult>
      danmakuSearch: (keyword: string, onlyDandan?: boolean) => Promise<DanmakuHit[]>
      danmakuPick: (
        animeId: number,
        name: string,
        animeTitle: string,
        epLabel: string,
        epIndex: number,
        onlyDandan?: boolean
      ) => Promise<DanmakuResult>
      danmakuForget: (name: string) => Promise<boolean>
      resolve: (
        url: string,
        referer?: string
      ) => Promise<{ ok: boolean; url?: string; direct?: boolean; error?: string; parseName?: string }>
      meta: {
        detail: (name: string, year: string) => Promise<FilmMeta | null>
        comments: (name: string, year: string) => Promise<DoubanComment[]>
        credits: (subjectId: string, name?: string, year?: string) => Promise<{ directors: Credit[]; actors: Credit[] }>
        portraits: (names: string[]) => Promise<Record<string, string>>
        actor: (actorId: string, name?: string, latin?: string) => Promise<ActorInfo | null>
        backdrop: (vod: Vod) => Promise<{ url: string; referer?: string } | null>
        touch: (name: string, year: string, sub?: string) => Promise<RatingHint | null>
        hints: (list: { name: string; year: string }[]) => Promise<RatingHint[]>
        warm: (list: { name: string; year: string; sub?: string }[]) => Promise<number>
        onRating: (fn: (hint: RatingHint) => void) => () => void
      }
      library: {
        history: () => Promise<HistoryGroup[]>
        record: (item: HistoryItem) => Promise<HistoryItem[]>
        removeHistory: (siteId: string, vodId: string) => Promise<HistoryItem[]>
        clearHistory: () => Promise<void>
        favorites: () => Promise<FavoriteItem[]>
        addFavorite: (item: FavoriteItem) => Promise<FavoriteItem[]>
        removeFavorite: (siteId: string, vodId: string) => Promise<FavoriteItem[]>
      }
      /** 追剧：列表 / 添加 / 移除 / 暂停提醒 / 检查更新 */
      follow: {
        list: () => Promise<FollowItem[]>
        add: (input: FollowInput) => Promise<FollowItem[]>
        remove: (siteId: string, vodId: string) => Promise<FollowItem[]>
        setPaused: (siteId: string, vodId: string, paused: boolean) => Promise<FollowItem[]>
        check: () => Promise<FollowCheckResult>
        testNotify: () => Promise<boolean>
        syncStatus: () => Promise<FollowSyncStatus>
        syncNow: () => Promise<FollowSyncResult>
        syncSet: (patch: { url?: string; user?: string; code?: string; on?: boolean }) => Promise<FollowSyncStatus>
        onChange: (fn: () => void) => () => void
        onOpen: (fn: () => void) => () => void
      }
      live: (refresh?: boolean) => Promise<LiveGroup[]>
      liveSpeed: (urls: string[]) => Promise<import('@shared/types').LiveSpeedItem[]>
      liveImport: () => Promise<{ ok: boolean; added: number; groups: number; channels: number; errors?: string[] }>
      liveImportText: (content: string, name?: string) => Promise<{ ok: boolean; added: number; groups: number; channels: number }>
      /** 站点健康度账本（换源按它排序） */
      stats: {
        get: () => Promise<SiteHealthMap>
        hit: (siteId: string, ok: boolean, ms?: number) => Promise<SiteHealthMap>
      }
      /** 订阅/收藏/历史/设置整包备份 */
      backup: {
        export: () => Promise<BackupResult>
        /** 不传路径就弹选择框，传了直接按这个文件还原 */
        import: (file?: string) => Promise<BackupResult>
      }
      /** 本地视频：拖进来 / 打开文件 / 同目录播放列表 */
      local: {
        open: () => Promise<LocalFolder | null>
        folder: (path: string) => Promise<LocalFolder>
        reveal: (path: string) => Promise<void>
        /** 改文件名（后缀不写就沿用原来的），返回重扫后的播放列表 */
        rename: (path: string, name: string) => Promise<LocalRenameResult>
        /** 拖文件进来时取真实磁盘路径 */
        pathOf: (file: File) => string
        /** 双击视频文件 / 右键「用 MovieSMX 打开」 */
        onOpen: (fn: (path: string) => void) => () => void
      }
      /** 下载队列 */
      dl: {
        list: () => Promise<DlState>
        /** 一批集数一起丢进来，主进程排队下 */
        add: (req: DlRequest) => Promise<{ added: number; ids: string[] }>
        pause: (id: string) => Promise<void>
        resume: (id: string) => Promise<void>
        cancel: (id: string) => Promise<void>
        retry: (id: string) => Promise<void>
        remove: (id: string) => Promise<boolean>
        reveal: (id: string) => Promise<boolean>
        dir: () => Promise<string>
        setDir: (dir: string) => Promise<DlState>
        /** 弹系统目录选择框，返回选中的目录（选完即存为默认下载目录） */
        pickDir: () => Promise<string>
        pump: () => Promise<boolean>
        /** 下载目录所在磁盘剩余空间 */
        disk: () => Promise<DlDiskInfo>
        onState: (fn: (s: DlState) => void) => () => void
      }
      /** FFmpeg 按需安装（分片流合成 mp4 用） */
      ff: {
        status: () => Promise<FfState>
        install: () => Promise<FfState>
        remove: () => Promise<FfState>
        onProgress: (fn: (s: FfState) => void) => () => void
      }
      /** 当前帧 AI 超分（Real-CUGAN / Real-ESRGAN，首次使用按需下载模型） */
      upscaleAi: {
        status: () => Promise<Record<AiUpscaleModel, boolean>>
        run: (payload: { model: AiUpscaleModel; dataUrl: string }) => Promise<AiUpscaleResult>
        cancel: () => Promise<boolean>
        openDir: () => Promise<{ ok: boolean; error?: string }>
        reveal: (file: string) => Promise<boolean>
        onProgress: (fn: (s: AiUpscaleProgress) => void) => () => void
      }
      /** AI 找片：配置 / 模型列表 / 一轮对话（BYOK 多模型） */
      ai: {
        config: () => Promise<AiConfig>
        setConfig: (patch: AiConfigPatch) => Promise<AiConfig>
        models: () => Promise<{ ok: boolean; models: string[]; error?: string }>
        chat: (payload: { messages: AiTurn[]; tools?: unknown[] }) => Promise<AiChatResult>
      }
      /** 云同步：百度同步盘这类本地目录，进度/收藏/订阅/弹幕映射双向合并 */
      sync: {
        now: () => Promise<SyncResult>
        status: () => Promise<SyncResult & { files?: string[]; last: SyncResult }>
        pickDir: () => Promise<{ ok: boolean; canceled?: boolean; dir?: string; error?: string }>
        /** 同步完成（含自动同步）后主进程推过来，界面据此刷新片库 */
        onDone: (fn: (r: SyncResult) => void) => () => void
      }
      /** 托盘：关窗行为 + 上报正在播放 + 接托盘菜单的播放控制 */
      tray: {
        closeGet: () => Promise<'ask' | 'tray' | 'quit'>
        closeSet: (action: 'ask' | 'tray' | 'quit') => Promise<'ask' | 'tray' | 'quit'>
        media: (np: NowPlaying) => void
        onCommand: (fn: (cmd: TrayCommand) => void) => () => void
      }
      update: {
        check: () => Promise<UpdateInfo>
        download: (info: UpdateInfo) => Promise<UpdateDownloadResult>
        install: (file: string) => Promise<{ ok: boolean; error?: string }>
        status: (info?: UpdateInfo | null) => Promise<UpdateStatus>
        cancel: () => Promise<{ ok: boolean }>
        openDir: (file?: string) => Promise<{ ok: boolean; error?: string }>
        android: () => Promise<ApkBundle>
        /** 某个平台的全部历史版本（pc / phone），force 忽略缓存重新查 */
        releases: (which: ReleaseRepo, force?: boolean) => Promise<ReleaseList>
        onProgress: (fn: (p: UpdateProgress) => void) => () => void
      }
      win: {
        min: () => Promise<void>
        max: () => Promise<void>
        close: () => Promise<void>
        state: () => Promise<{ maximized: boolean; fullScreen: boolean; pinned: boolean }>
        pin: () => Promise<boolean>
        /** 进出播放态：放开/收紧窗口最小尺寸，退出时还原进入前的窗口大小 */
        play: (on: boolean) => Promise<boolean>
        /** 独立黑条模式：把窗口高度临时加/减 dy，画面尺寸不变，返回实际变化量 */
        pad: (dy: number) => Promise<{ ok: boolean; dy: number }>
        answerClose: (action: 'exit' | 'tray', remember: boolean) => Promise<void>
        onCloseRequest: (fn: () => void) => () => void
        onState: (fn: (s: { maximized: boolean; fullScreen: boolean; pinned: boolean }) => void) => () => void
        /** 鼠标侧键：上侧键 back、下侧键 forward */
        onMouseNav: (fn: (dir: 'back' | 'forward') => void) => () => void
      }
      display: {
        brightness: () => Promise<{
          supported: boolean
          value: number
          source: 'system' | 'software'
          error?: string
        }>
        setBrightness: (value: number) => Promise<{
          supported: boolean
          value: number
          source: 'system' | 'software'
          error?: string
        }>
      }
    }
  }
}

export {}

