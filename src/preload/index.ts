import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC } from '@shared/types'
import type { CatFilter } from '@shared/catfilter'

const api = {
  info: () => ipcRenderer.invoke(IPC.info),
  openExternal: (url: string) => ipcRenderer.invoke(IPC.openExternal, url),
  copyText: (text: string) => ipcRenderer.invoke(IPC.copyText, text),
  readClipboard: () => ipcRenderer.invoke(IPC.readClipboard),
  coverPrefetch: (urls: string[]) => ipcRenderer.invoke(IPC.coverPrefetch, urls),
  pickBgImage: () => ipcRenderer.invoke(IPC.pickBgImage),
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    set: (patch: unknown) => ipcRenderer.invoke(IPC.settingsSet, patch)
  },
  subs: {
    list: () => ipcRenderer.invoke(IPC.subsList),
    add: (url: string, name?: string) => ipcRenderer.invoke(IPC.subsAdd, url, name),
    remove: (id: string) => ipcRenderer.invoke(IPC.subsRemove, id),
    toggle: (id: string, enabled: boolean) => ipcRenderer.invoke(IPC.subsToggle, id, enabled),
    hide: (id: string, hidden: boolean) => ipcRenderer.invoke(IPC.subsHide, id, hidden),
    sync: (id: string) => ipcRenderer.invoke(IPC.subsSync, id),
    syncAll: () => ipcRenderer.invoke(IPC.subsSyncAll),
    openCatPaw: (id: string) => ipcRenderer.invoke(IPC.subsOpenCatPaw, id)
  },
  nas: {
    list: () => ipcRenderer.invoke(IPC.nasList),
    save: (input: unknown) => ipcRenderer.invoke(IPC.nasSave, input),
    remove: (id: string) => ipcRenderer.invoke(IPC.nasRemove, id),
    test: (input: unknown) => ipcRenderer.invoke(IPC.nasTest, input),
    browse: (id: string, folder?: string) => ipcRenderer.invoke(IPC.nasBrowse, id, folder ?? ''),
    search: (query: string) => ipcRenderer.invoke(IPC.nasSearch, query),
    shares: (host: string) => ipcRenderer.invoke(IPC.nasShares, host)
  },
  privacy: {
    status: () => ipcRenderer.invoke(IPC.privacyStatus),
    setPin: (pin: string, currentPin?: string) => ipcRenderer.invoke(IPC.privacySetPin, pin, currentPin),
    unlock: (pin: string) => ipcRenderer.invoke(IPC.privacyUnlock, pin),
    lock: () => ipcRenderer.invoke(IPC.privacyLock),
    favs: () => ipcRenderer.invoke(IPC.privacyFavs),
    addFav: (item: unknown) => ipcRenderer.invoke(IPC.privacyFavAdd, item),
    removeFav: (siteId: string, vodId: string) => ipcRenderer.invoke(IPC.privacyFavRemove, siteId, vodId),
    history: () => ipcRenderer.invoke(IPC.privacyHistory),
    record: (item: unknown) => ipcRenderer.invoke(IPC.privacyRecord, item),
    search: (wd: string) => ipcRenderer.invoke(IPC.privacySearch, wd)
  },
  p2p: {
    offer: () => ipcRenderer.invoke(IPC.p2pOffer),
    status: () => ipcRenderer.invoke(IPC.p2pStatus),
    resolve: (code: string) => ipcRenderer.invoke(IPC.p2pResolve, code),
    receive: (code: string, ids?: string[]) => ipcRenderer.invoke(IPC.p2pReceive, code, ids)
  },
  home: () => ipcRenderer.invoke(IPC.home),
  homeCached: () => ipcRenderer.invoke(IPC.homeCached),
  categoryFeed: (bucket: string, page: number, filter?: Partial<CatFilter>) =>
    ipcRenderer.invoke(IPC.categoryFeed, bucket, page, filter),
  categoryReseed: () => ipcRenderer.invoke(IPC.categoryReseed),
  curated: (bucket: string, n: number, salt?: number) =>
    ipcRenderer.invoke(IPC.curated, bucket, n, salt ?? 0),
  curatedMix: (n: number, salt?: number) => ipcRenderer.invoke(IPC.curatedMix, n, salt ?? 0),
  todayPicks: () => ipcRenderer.invoke(IPC.todayPicks),
  categoryHero: (cat: string) => ipcRenderer.invoke(IPC.categoryHero, cat),
  categoryRankings: (cat: string) => ipcRenderer.invoke(IPC.categoryRankings, cat),
  /** 对今日精选/分类 Hero 当前主片点「不感兴趣」，之后不再推它 */
  heroDismiss: (name: string) => ipcRenderer.invoke(IPC.heroDismiss, name),
  /** 换一批：清掉今日/该分类的选片缓存重新挑 */
  heroRefresh: (cat?: string) => ipcRenderer.invoke(IPC.heroRefresh, cat ?? ''),
  /** 给当前 Hero 主片再找一次横版剧照，返回是否找到 */
  heroStillRetry: (name: string, year?: string, sub?: string) =>
    ipcRenderer.invoke(IPC.heroStillRetry, name, year ?? '', sub ?? ''),
  /** 数据源健康检查（采集站、弹幕节点、豆瓣、TMDB、AI） */
  healthCheck: () => ipcRenderer.invoke(IPC.healthCheck),
  /** 封面缓存读数与清理 */
  coverCacheStats: () => ipcRenderer.invoke(IPC.coverCacheStats),
  coverCacheClear: () => ipcRenderer.invoke(IPC.coverCacheClear),
  cacheUsage: () => ipcRenderer.invoke(IPC.cacheUsage),
  cacheClearAll: () => ipcRenderer.invoke(IPC.cacheClearAll),
  /** 本地崩溃日志：渲染层报错上报、读取、导出、清空 */
  crashReport: (kind: string, detail: string) => ipcRenderer.invoke(IPC.crashReport, kind, detail),
  crashRead: () => ipcRenderer.invoke(IPC.crashRead),
  crashExport: () => ipcRenderer.invoke(IPC.crashExport),
  crashClear: () => ipcRenderer.invoke(IPC.crashClear),
  search: (wd: string, streamId?: string) => ipcRenderer.invoke(IPC.search, wd, streamId),
  suggest: (wd: string) => ipcRenderer.invoke(IPC.suggest, wd),
  onSearchChunk: (fn: (streamId: string, bundles: unknown[]) => void) => {
    const handler = (_e: unknown, streamId: string, bundles: unknown[]): void => fn(streamId, bundles)
    ipcRenderer.on(IPC.searchChunk, handler)
    return () => ipcRenderer.off(IPC.searchChunk, handler)
  },
  detail: (siteId: string, vodId: string) => ipcRenderer.invoke(IPC.detail, siteId, vodId),
  play: (siteId: string, vodId: string) => ipcRenderer.invoke(IPC.play, siteId, vodId),
  others: (siteId: string, vodId: string, name: string, streamId?: string) =>
    ipcRenderer.invoke(IPC.others, siteId, vodId, name, streamId),
  onOthersChunk: (fn: (streamId: string, list: unknown[]) => void) => {
    const handler = (_e: unknown, streamId: string, list: unknown[]): void => fn(streamId, list)
    ipcRenderer.on(IPC.othersChunk, handler)
    return () => ipcRenderer.off(IPC.othersChunk, handler)
  },
  allLines: (siteId: string, vodId: string, name: string) =>
    ipcRenderer.invoke(IPC.allLines, siteId, vodId, name),
  probeLine: (siteId: string, vodId: string, lineIndex: number) =>
    ipcRenderer.invoke(IPC.probeLine, siteId, vodId, lineIndex),
  danmaku: (name: string, epLabel: string, epIndex: number, merge?: boolean, onlyDandan?: boolean) =>
    ipcRenderer.invoke(IPC.danmaku, name, epLabel, epIndex, merge, onlyDandan),
  danmakuSearch: (keyword: string, onlyDandan?: boolean) =>
    ipcRenderer.invoke(IPC.danmakuSearch, keyword, onlyDandan),
  danmakuPick: (
    animeId: number,
    name: string,
    animeTitle: string,
    epLabel: string,
    epIndex: number,
    onlyDandan?: boolean
  ) => ipcRenderer.invoke(IPC.danmakuPick, animeId, name, animeTitle, epLabel, epIndex, onlyDandan),
  danmakuForget: (name: string) => ipcRenderer.invoke(IPC.danmakuForget, name),
  resolve: (url: string, referer?: string) => ipcRenderer.invoke(IPC.resolve, url, referer),
  ip: {
    feed: (owner: 'marvel' | 'dc', force?: boolean) => ipcRenderer.invoke(IPC.ipFeed, owner, force)
  },
  /** 一键登录豆瓣，登录完自动把 cookie 存好 */
  doubanLogin: () => ipcRenderer.invoke(IPC.doubanLogin),
  /** 豆瓣里自己的「在看 / 想看 / 看过」 */
  doubanInterests: (status: 'doing' | 'mark' | 'done', force?: boolean) =>
    ipcRenderer.invoke(IPC.doubanInterests, status, force === true),
  /** 查某部片在豆瓣的当前标记 */
  doubanStatus: (id: string) => ipcRenderer.invoke(IPC.doubanStatus, id),
  /** 把状态写回豆瓣；none 表示清除标记 */
  doubanMark: (id: string, status: 'doing' | 'mark' | 'done' | 'none') =>
    ipcRenderer.invoke(IPC.doubanMark, id, status),
  /** 豆瓣标记为「看过」的轻量列表，首页自动过滤用 */
  doubanWatched: () => ipcRenderer.invoke(IPC.doubanWatched),
  /** 卡片右键：查询某张卡在豆瓣的状态（无 ID 时按片名 + 年份匹配） */
  doubanCardStatus: (ref: unknown) => ipcRenderer.invoke(IPC.doubanCardStatus, ref),
  /** 卡片右键：直接标记/取消豆瓣状态，返回实际写入的条目 ID */
  doubanCardMark: (ref: unknown, status: 'doing' | 'mark' | 'done' | 'none') =>
    ipcRenderer.invoke(IPC.doubanCardMark, ref, status),
  /** Bangumi 追番同步：账号 / 策略 / 列表 / 同步 / 卡片状态 */
  bangumi: {
    status: () => ipcRenderer.invoke(IPC.bangumiStatus),
    saveToken: (token: string) => ipcRenderer.invoke(IPC.bangumiSaveToken, token),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke(IPC.bangumiSetEnabled, enabled),
    setPriority: (priority: number) => ipcRenderer.invoke(IPC.bangumiSetPriority, priority),
    logout: () => ipcRenderer.invoke(IPC.bangumiLogout),
    list: () => ipcRenderer.invoke(IPC.bangumiList),
    syncNow: () => ipcRenderer.invoke(IPC.bangumiSyncNow),
    cardStatus: (ref: unknown) => ipcRenderer.invoke(IPC.bangumiCardStatus, ref),
    cardMark: (ref: unknown, status: string) => ipcRenderer.invoke(IPC.bangumiCardMark, ref, status),
    onEvent: (fn: (event: unknown) => void) => {
      const handler = (_e: unknown, event: unknown): void => fn(event)
      ipcRenderer.on(IPC.bangumiEvent, handler)
      return () => ipcRenderer.off(IPC.bangumiEvent, handler)
    }
  },
  /** 播放页手势：系统屏幕亮度 */
  display: {
    brightness: () => ipcRenderer.invoke(IPC.displayBrightness),
    setBrightness: (value: number) => ipcRenderer.invoke(IPC.displayBrightnessSet, value)
  },
  meta: {
    detail: (name: string, year: string) => ipcRenderer.invoke(IPC.metaDetail, name, year),
    comments: (name: string, year: string) => ipcRenderer.invoke(IPC.metaComments, name, year),
    credits: (subjectId: string, name?: string, year?: string) => ipcRenderer.invoke(IPC.metaCredits, subjectId, name, year),
    portraits: (names: string[]) => ipcRenderer.invoke(IPC.metaPortraits, names),
    actor: (actorId: string, name?: string, latin?: string) =>
      ipcRenderer.invoke(IPC.metaActor, actorId, name, latin),
    /** 首页榜单大卡背景：横版剧照（豆瓣 → 采集站横图 → TMDB/网络兜底） */
    backdrop: (vod: unknown) => ipcRenderer.invoke(IPC.metaBackdrop, vod),
    touch: (name: string, year: string, sub?: string) => ipcRenderer.invoke(IPC.metaTouch, name, year, sub),
    hints: (list: { name: string; year: string }[]) => ipcRenderer.invoke(IPC.metaHints, list),
    warm: (list: { name: string; year: string }[]) => ipcRenderer.invoke(IPC.metaWarm, list),
    onRating: (fn: (hint: { key: string; douban?: number; doubanCount?: number; tomato?: number }) => void) => {
      const handler = (
        _e: unknown,
        hint: { key: string; douban?: number; doubanCount?: number; tomato?: number }
      ): void => fn(hint)
      ipcRenderer.on(IPC.metaRating, handler)
      return () => ipcRenderer.off(IPC.metaRating, handler)
    }
  },
  library: {
    history: () => ipcRenderer.invoke(IPC.historyList),
    record: (item: unknown) => ipcRenderer.invoke(IPC.historyRecord, item),
    removeHistory: (siteId: string, vodId: string) => ipcRenderer.invoke(IPC.historyRemove, siteId, vodId),
    clearHistory: () => ipcRenderer.invoke(IPC.historyClear),
    favorites: () => ipcRenderer.invoke(IPC.favList),
    addFavorite: (item: unknown) => ipcRenderer.invoke(IPC.favAdd, item),
    removeFavorite: (siteId: string, vodId: string) => ipcRenderer.invoke(IPC.favRemove, siteId, vodId)
  },
  follow: {
    list: () => ipcRenderer.invoke(IPC.followList),
    add: (input: unknown) => ipcRenderer.invoke(IPC.followAdd, input),
    remove: (siteId: string, vodId: string) => ipcRenderer.invoke(IPC.followRemove, siteId, vodId),
    setPaused: (siteId: string, vodId: string, paused: boolean) =>
      ipcRenderer.invoke(IPC.followPause, siteId, vodId, paused),
    check: () => ipcRenderer.invoke(IPC.followCheck),
    testNotify: () => ipcRenderer.invoke(IPC.followTestNotify),
    syncStatus: () => ipcRenderer.invoke(IPC.followSyncStatus),
    syncNow: () => ipcRenderer.invoke(IPC.followSyncNow),
    syncSet: (patch: { url?: string; user?: string; code?: string; on?: boolean }) =>
      ipcRenderer.invoke(IPC.followSyncSet, patch),
    onChange: (fn: () => void) => {
      const handler = (): void => fn()
      ipcRenderer.on(IPC.followChanged, handler)
      return () => ipcRenderer.off(IPC.followChanged, handler)
    },
    onOpen: (fn: () => void) => {
      const handler = (): void => fn()
      ipcRenderer.on(IPC.followOpen, handler)
      return () => ipcRenderer.off(IPC.followOpen, handler)
    }
  },
  live: (refresh?: boolean) => ipcRenderer.invoke(IPC.live, refresh),
  liveSpeed: (urls: string[]) => ipcRenderer.invoke(IPC.liveSpeed, urls),
  liveImport: () => ipcRenderer.invoke(IPC.liveImport),
  liveImportText: (content: string, name?: string) =>
    ipcRenderer.invoke(IPC.liveImportText, content, name),
  /** 站点健康度：读全部账本、记一次播放成败 */
  stats: {
    get: () => ipcRenderer.invoke(IPC.statsGet),
    hit: (siteId: string, ok: boolean, ms?: number) => ipcRenderer.invoke(IPC.statsHit, siteId, ok, ms)
  },
  /** 数据备份：整包导出成 .json，导入后重启生效 */
  backup: {
    export: () => ipcRenderer.invoke(IPC.backupExport),
    /** 不传路径就弹选择框；传了就按这个文件还原（方便从别处直接塞进来） */
    import: (file?: string) => ipcRenderer.invoke(IPC.backupImport, file)
  },
  /** 本地视频：拖进来 / 打开文件 / 同目录播放列表 */
  local: {
    /** 弹系统选择框，返回同目录播放列表 */
    open: () => ipcRenderer.invoke(IPC.localOpen),
    /** 给一个文件或文件夹路径，扫出同目录的视频列表 */
    folder: (path: string) => ipcRenderer.invoke(IPC.localFolder, path),
    reveal: (path: string) => ipcRenderer.invoke(IPC.localReveal, path),
    /** 改文件名（只要名字，后缀没写就沿用原来的），返回重扫后的播放列表 */
    rename: (path: string, name: string) => ipcRenderer.invoke(IPC.localRename, path, name),
    /** 拖文件进来时拿真实磁盘路径（渲染层只有 File 对象，拿不到路径） */
    pathOf: (file: File): string => {
      try {
        return webUtils.getPathForFile(file)
      } catch {
        return ''
      }
    },
    /** 双击视频文件 / 右键打开：主进程把路径推过来 */
    onOpen: (fn: (path: string) => void) => {
      const handler = (_e: unknown, p: string): void => fn(p)
      ipcRenderer.on(IPC.localOpenPath, handler)
      return () => ipcRenderer.off(IPC.localOpenPath, handler)
    }
  },
  /** 下载：队列读写 + 事件推送 */
  dl: {
    list: () => ipcRenderer.invoke(IPC.dlList),
    add: (req: unknown) => ipcRenderer.invoke(IPC.dlAdd, req),
    pause: (id: string) => ipcRenderer.invoke(IPC.dlPause, id),
    resume: (id: string) => ipcRenderer.invoke(IPC.dlResume, id),
    cancel: (id: string) => ipcRenderer.invoke(IPC.dlCancel, id),
    retry: (id: string) => ipcRenderer.invoke(IPC.dlRetry, id),
    remove: (id: string) => ipcRenderer.invoke(IPC.dlRemove, id),
    reveal: (id: string) => ipcRenderer.invoke(IPC.dlReveal, id),
    dir: () => ipcRenderer.invoke(IPC.dlDir),
    setDir: (dir: string) => ipcRenderer.invoke(IPC.dlSetDir, dir),
    pickDir: () => ipcRenderer.invoke(IPC.dlPickDir),
    pump: () => ipcRenderer.invoke(IPC.dlPump),
    /** 下载目录所在磁盘剩余空间 */
    disk: () => ipcRenderer.invoke(IPC.dlDisk),
    onState: (fn: (s: unknown) => void) => {
      const handler = (_e: unknown, s: unknown): void => fn(s)
      ipcRenderer.on(IPC.dlEvent, handler)
      return () => ipcRenderer.off(IPC.dlEvent, handler)
    }
  },
  /** FFmpeg：分片流合成 mp4 才用得到，按需安装 */
  ff: {
    status: () => ipcRenderer.invoke(IPC.ffStatus),
    install: () => ipcRenderer.invoke(IPC.ffInstall),
    remove: () => ipcRenderer.invoke(IPC.ffRemove),
    onProgress: (fn: (s: unknown) => void) => {
      const handler = (_e: unknown, s: unknown): void => fn(s)
      ipcRenderer.on(IPC.ffEvent, handler)
      return () => ipcRenderer.off(IPC.ffEvent, handler)
    }
  },
  /** 当前帧 AI 超分（Real-CUGAN / Real-ESRGAN）：执行、查状态、打开输出目录、接收进度 */
  upscaleAi: {
    status: () => ipcRenderer.invoke(IPC.aiUpscaleStatus),
    run: (payload: { model: string; dataUrl: string }) => ipcRenderer.invoke(IPC.aiUpscaleRun, payload),
    cancel: () => ipcRenderer.invoke(IPC.aiUpscaleCancel),
    openDir: () => ipcRenderer.invoke(IPC.aiUpscaleOpenDir),
    reveal: (file: string) => ipcRenderer.invoke(IPC.aiUpscaleReveal, file),
    onProgress: (fn: (s: unknown) => void) => {
      const handler = (_e: unknown, s: unknown): void => fn(s)
      ipcRenderer.on(IPC.aiUpscaleEvent, handler)
      return () => ipcRenderer.off(IPC.aiUpscaleEvent, handler)
    }
  },
  /** AI 找片：key 在主进程，这里只负责转发（支持多套 BYOK 配置） */
  ai: {
    config: () => ipcRenderer.invoke(IPC.aiConfig),
    setConfig: (patch: unknown) => ipcRenderer.invoke(IPC.aiConfigSet, patch),
    models: () => ipcRenderer.invoke(IPC.aiModels),
    chat: (payload: unknown) => ipcRenderer.invoke(IPC.aiChat, payload)
  },
  /** 云同步：同步目录里的 library/subs/danmaku-pick 与本机双向合并 */
  sync: {
    now: () => ipcRenderer.invoke(IPC.syncNow),
    status: () => ipcRenderer.invoke(IPC.syncStatus),
    pickDir: () => ipcRenderer.invoke(IPC.syncPickDir),
    onDone: (fn: (r: unknown) => void) => {
      const handler = (_e: unknown, r: unknown): void => fn(r)
      ipcRenderer.on(IPC.syncDone, handler)
      return () => ipcRenderer.off(IPC.syncDone, handler)
    }
  },
  /** 托盘：关窗行为 + 上报在放什么 + 接菜单发回的动作 */
  tray: {
    closeGet: () => ipcRenderer.invoke(IPC.trayCloseGet),
    closeSet: (action: 'ask' | 'tray' | 'quit') => ipcRenderer.invoke(IPC.trayCloseSet, action),
    media: (np: { title: string; sub?: string; playing: boolean }) =>
      ipcRenderer.send(IPC.trayMedia, np),
    onCommand: (fn: (cmd: 'play' | 'pause' | 'next' | 'prev') => void) => {
      const handler = (_e: unknown, cmd: 'play' | 'pause' | 'next' | 'prev'): void => fn(cmd)
      ipcRenderer.on(IPC.trayCommand, handler)
      return () => ipcRenderer.off(IPC.trayCommand, handler)
    }
  },
  update: {
    check: () => ipcRenderer.invoke(IPC.updateCheck),
    download: (info: unknown) => ipcRenderer.invoke(IPC.updateDownload, info),
    install: (file: string) => ipcRenderer.invoke(IPC.updateInstall, file),
    status: (info?: unknown) => ipcRenderer.invoke(IPC.updateStatus, info ?? null),
    cancel: () => ipcRenderer.invoke(IPC.updateCancel),
    openDir: (file?: string) => ipcRenderer.invoke(IPC.updateOpenDir, file ?? ''),
    android: () => ipcRenderer.invoke(IPC.androidLatest),
    releases: (which: string, force?: boolean) =>
      ipcRenderer.invoke(IPC.updateReleases, which, Boolean(force)),
    onProgress: (fn: (p: { downloaded: number; total: number; percent: number }) => void) => {
      const handler = (_e: unknown, p: { downloaded: number; total: number; percent: number }): void => fn(p)
      ipcRenderer.on(IPC.updateProgress, handler)
      return () => ipcRenderer.off(IPC.updateProgress, handler)
    }
  },
  win: {
    min: () => ipcRenderer.invoke(IPC.winMin),
    max: () => ipcRenderer.invoke(IPC.winMax),
    close: () => ipcRenderer.invoke(IPC.winClose),
    state: () => ipcRenderer.invoke(IPC.winState),
    pin: () => ipcRenderer.invoke(IPC.winPin),
    play: (on: boolean) => ipcRenderer.invoke(IPC.winPlay, on),
    pad: (dy: number) => ipcRenderer.invoke(IPC.winPad, dy),
    answerClose: (action: 'exit' | 'tray', remember: boolean) =>
      ipcRenderer.invoke(IPC.winCloseAnswer, action, remember),
    onCloseRequest: (fn: () => void) => {
      const handler = (): void => fn()
      ipcRenderer.on(IPC.winCloseRequest, handler)
      return () => ipcRenderer.off(IPC.winCloseRequest, handler)
    },
    onState: (fn: (s: { maximized: boolean; fullScreen: boolean; pinned: boolean }) => void) => {
      const handler = (
        _e: unknown,
        s: { maximized: boolean; fullScreen: boolean; pinned: boolean }
      ): void => fn(s)
      ipcRenderer.on(IPC.winStateChanged, handler)
      return () => ipcRenderer.off(IPC.winStateChanged, handler)
    },
    /** 鼠标侧键：上侧键 back、下侧键 forward */
    onMouseNav: (fn: (dir: 'back' | 'forward') => void) => {
      const handler = (_e: unknown, dir: 'back' | 'forward'): void => fn(dir)
      ipcRenderer.on(IPC.navMouse, handler)
      return () => ipcRenderer.off(IPC.navMouse, handler)
    }
  }
}

contextBridge.exposeInMainWorld('api', api)

export type PreloadApi = typeof api
