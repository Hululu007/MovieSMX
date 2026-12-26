import { BrowserWindow, clipboard, dialog, ipcMain, screen, shell } from 'electron'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { IPC } from '@shared/types'
import type { CatFilter } from '@shared/catfilter'
import type {
  AiConfigPatch,
  AiTurn,
  AppSettings,
  BangumiCardRef,
  BangumiStatus,
  CatKey,
  DoubanCardRef,
  FavoriteItem,
  FollowInput,
  HistoryItem,
  NasSourceInput,
  UpdateInfo,
  ReleaseRepo,
  DlRequest,
  Vod
} from '@shared/types'
import { resolvePlayUrl } from './resolve'
import { catPawWebsiteUrl } from './runtime'
import { fetchDanmaku, fetchDanmakuFrom, forgetPick, searchDanmaku } from './danmaku'
import {
  cancelUpdateDownload,
  checkAndroidReleases,
  checkForUpdate,
  downloadUpdate,
  installUpdate,
  listReleases,
  openUpdateDir,
  updateStatus
} from './updater'
import { doubanLogin } from './douban-login'
import {
  doubanCardMark,
  doubanCardStatus,
  doubanInterests,
  doubanStatusOf,
  doubanWatched,
  resetDoubanUserCache,
  setDoubanStatus
} from './douban-user'
import { getDisplayBrightness, setDisplayBrightness } from './brightness'
import * as meta from './meta'
import { coverCacheStats, clearCoverCache, prefetchCovers } from './covers'
import * as svc from './service'
import * as ipfeed from './ipfeed'
import { getStats, hit as statsHit } from './sourceStats'
import { exportBackup, importBackup } from './backup'
import { pickLocal, renameLocal, revealLocal, scanLocal } from './local'
import {
  dlAdd,
  dlCancel,
  dlDir,
  dlPause,
  dlRemove,
  dlResume,
  dlRetry,
  dlState,
  dlTaskById,
  dlDiskInfo,
  pump,
  save as saveDl,
  setDlDir
} from './downloads'
import { ffInstall, ffRemove, ffState } from './ffmpeg'
import { aiUpscaleOutDir, aiUpscaleStatus, cancelAiUpscale, runAiUpscale } from './upscaleTools'
import { aiChat, aiModels, getAiConfig, setAiConfig } from './ai'
import { lastSync, setSyncDir, syncDirOf, syncNow, syncStatus } from './sync'
import { browseNas, listNas, listSmbShares, removeNas, saveNas, searchNas, testNas } from './nas'
import { createP2POffer, p2pStatus, receiveP2PFiles, resolveP2PCode } from './p2p'
import { notifyFollow } from './followNotify'
import { checkSourceHealth } from './health'
import { appendCrash, clearCrashLog, exportCrashLog, readCrashLog } from './crash'
import { cacheUsage, clearAllCache } from './cacheManage'
import { followSyncNow, followSyncStatus, notifyLocalFollowChange, setFollowSyncConfig } from './followSync'
import {
  bangumiCardMark,
  bangumiCardStatus,
  bangumiList,
  bangumiState,
  bangumiSyncNow,
  logoutBangumi,
  saveBangumiToken,
  setBangumiEnabled,
  setBangumiPriority,
  setBangumiSink
} from './bangumi'

function stateOf(win: BrowserWindow): { maximized: boolean; fullScreen: boolean; pinned: boolean } {
  return { maximized: win.isMaximized(), fullScreen: win.isFullScreen(), pinned }
}

/** 用户点的图钉：把整个窗口置顶在所有窗口之上（主界面也能用） */
let pinned = false

export function togglePin(win: BrowserWindow): boolean {
  if (win.isDestroyed()) return false
  pinned = !pinned
  if (pinned) {
    win.setAlwaysOnTop(true, 'screen-saver')
    win.moveTop()
  } else {
    win.setAlwaysOnTop(false)
  }
  win.webContents.send(IPC.winStateChanged, stateOf(win))
  return pinned
}

/** 主页的最小尺寸：再小卡片和侧栏就挤成一团了 */
const HOME_MIN: [number, number] = [640, 400]
/** 播放页可以拉到这么小，够看清画面和控制条就行 */
const PLAY_MIN: [number, number] = [520, 300]

/**
 * 播放态：进来时记下当前窗口大小，把最小尺寸放开到 PLAY_MIN，让人能拖成浮窗大小；
 * 退出（返回键 / Esc）时恢复主页最小尺寸，并且把窗口还原成进来前的样子。
 */
let playBackup: { bounds: Electron.Rectangle; maximized: boolean } | null = null

export function isPlayMode(): boolean {
  return playBackup !== null
}

export function enterPlayMode(win: BrowserWindow): void {
  if (win.isDestroyed() || playBackup) return
  playBackup = { bounds: win.getNormalBounds(), maximized: win.isMaximized() }
  win.setMinimumSize(PLAY_MIN[0], PLAY_MIN[1])
}

export function exitPlayMode(win: BrowserWindow): void {
  if (win.isDestroyed() || !playBackup) return
  const { bounds, maximized } = playBackup
  playBackup = null
  win.setMinimumSize(HOME_MIN[0], HOME_MIN[1])
  const cur = win.getBounds()
  // 播放时拖小了才还原；人自己放大的就留给他，别硬拽回去
  if (cur.width < HOME_MIN[0] || cur.height < HOME_MIN[1] || maximized) {
    if (maximized) {
      win.maximize()
    } else {
      win.setBounds(bounds)
    }
  }
}

export function registerIpc(win: BrowserWindow): void {
  // ---- 窗口
  ipcMain.handle(IPC.winMin, () => win.minimize())
  ipcMain.handle(IPC.winMax, () => {
    if (win.isFullScreen()) {
      win.setFullScreen(false)
      return
    }
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.handle(IPC.winClose, () => win.close())
  ipcMain.handle(IPC.winState, () => stateOf(win))
  ipcMain.handle(IPC.winPin, () => togglePin(win))
  ipcMain.handle(IPC.winPlay, (_e, on: boolean) => {
    if (on) enterPlayMode(win)
    else exitPlayMode(win)
    return isPlayMode()
  })
  /*
   * 「下移时留独立黑条」那条底栏要占一条高，不能从画面里抠出来 —— 抠出来画面就小了。
   * 所以开的时候把窗口本身往下长同样一块，黑条落在多出来的地方，画面尺寸一帧不变。
   * 最大化/全屏改不动，直接回 ok:false，让界面退回「画面让一条」的老做法。
   */
  ipcMain.handle(IPC.winPad, (_e, dy: number) => {
    if (win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return { ok: false, dy: 0 }
    if (!Number.isFinite(dy) || Math.abs(dy) < 1) return { ok: true, dy: 0 }
    const b = win.getBounds()
    const wa = screen.getDisplayMatching(b).workArea
    let height = Math.round(b.height + dy)
    height = Math.max(PLAY_MIN[1], Math.min(Math.round(wa.height), height))
    /* 往下长别长出屏幕外：底边顶到工作区底就整块上移 */
    const y = Math.max(wa.y, Math.min(b.y, wa.y + wa.height - height))
    const applied = height - b.height
    if (applied === 0) return { ok: true, dy: 0 }
    win.setBounds({ x: b.x, y, width: b.width, height })
    return { ok: true, dy: applied }
  })

  // ---- 基础
  ipcMain.handle(IPC.info, () => svc.info())
  // 只放 http/https 出去，别让界面把命令行之类的东西丢给系统
  ipcMain.handle(IPC.openExternal, (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) return shell.openExternal(url)
    return undefined
  })
  // 复制文本（安卓 APK 直链这类），走主进程剪贴板，不受渲染层安全上下文限制
  ipcMain.handle(IPC.copyText, (_e, text: string) => {
    if (typeof text !== 'string' || !text) return false
    clipboard.writeText(text)
    return true
  })
  // 读取剪贴板文本（搜索框右键粘贴用），同样走主进程，避免渲染层权限限制
  ipcMain.handle(IPC.readClipboard, () => clipboard.readText())
  ipcMain.handle(IPC.updateCheck, () => checkForUpdate())
  ipcMain.handle(IPC.updateDownload, (_e, info: UpdateInfo) => downloadUpdate(win, info))
  ipcMain.handle(IPC.updateInstall, (_e, file: string) => installUpdate(file))
  ipcMain.handle(IPC.updateStatus, (_e, info?: UpdateInfo | null) => updateStatus(info))
  ipcMain.handle(IPC.updateCancel, () => cancelUpdateDownload())
  ipcMain.handle(IPC.updateOpenDir, (_e, file?: string) => openUpdateDir(file))
  ipcMain.handle(IPC.androidLatest, () => checkAndroidReleases())
  ipcMain.handle(IPC.updateReleases, (_e, which: ReleaseRepo, force?: boolean) =>
    listReleases(which, Boolean(force))
  )
  ipcMain.handle(IPC.coverPrefetch, (_e, urls: string[]) => {
    prefetchCovers(Array.isArray(urls) ? urls : [])
  })
  ipcMain.handle(IPC.pickBgImage, async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择软件背景底图',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'] }]
    })
    return r.canceled ? '' : r.filePaths[0] ?? ''
  })
  ipcMain.handle(IPC.settingsGet, () => svc.getSettings())
  ipcMain.handle(IPC.settingsSet, (_e, patch: Partial<AppSettings>) => {
    // 换了豆瓣 Cookie 就立刻解除风控冷却，让它马上生效
    if (Object.prototype.hasOwnProperty.call(patch, 'doubanCookie')) {
      meta.resetDoubanCool()
      resetDoubanUserCache()
    }
    return svc.setSettings(patch)
  })
  // 一键登录豆瓣：登录窗口里登完，自动把 cookie 存进设置
  ipcMain.handle(IPC.doubanLogin, async () => {
    const r = await doubanLogin(win)
    if (r.ok && r.cookie) {
      svc.setSettings({ doubanCookie: r.cookie })
      meta.resetDoubanCool()
      resetDoubanUserCache()
    }
    return r
  })
  // 豆瓣「在看 / 想看 / 看过」：列表读取 + 详情状态回显 + 写回标记
  ipcMain.handle(IPC.doubanInterests, (_e, status: 'doing' | 'mark' | 'done', force?: boolean) =>
    doubanInterests(status, force === true)
  )
  ipcMain.handle(IPC.doubanStatus, (_e, id: string) => doubanStatusOf(id))
  ipcMain.handle(IPC.doubanMark, (_e, id: string, status: 'doing' | 'mark' | 'done' | 'none') =>
    setDoubanStatus(id, status)
  )
  ipcMain.handle(IPC.doubanWatched, () => doubanWatched())
  ipcMain.handle(IPC.doubanCardStatus, (_e, ref: DoubanCardRef) => doubanCardStatus(ref))
  ipcMain.handle(
    IPC.doubanCardMark,
    (_e, ref: DoubanCardRef, status: 'doing' | 'mark' | 'done' | 'none') => doubanCardMark(ref, status)
  )
  // Bangumi 追番同步
  setBangumiSink((event) => {
    if (!win.isDestroyed()) win.webContents.send(IPC.bangumiEvent, event)
  })
  ipcMain.handle(IPC.bangumiStatus, () => bangumiState())
  ipcMain.handle(IPC.bangumiSaveToken, (_e, token: string) => saveBangumiToken(String(token ?? '')))
  ipcMain.handle(IPC.bangumiSetEnabled, (_e, enabled: boolean) => setBangumiEnabled(Boolean(enabled)))
  ipcMain.handle(IPC.bangumiSetPriority, (_e, priority: unknown) => setBangumiPriority(priority))
  ipcMain.handle(IPC.bangumiLogout, () => logoutBangumi())
  ipcMain.handle(IPC.bangumiList, () => bangumiList())
  ipcMain.handle(IPC.bangumiSyncNow, () => bangumiSyncNow())
  ipcMain.handle(IPC.bangumiCardStatus, (_e, ref: BangumiCardRef) => bangumiCardStatus(ref))
  ipcMain.handle(IPC.bangumiCardMark, (_e, ref: BangumiCardRef, status: BangumiStatus | 'none') =>
    bangumiCardMark(ref, status)
  )
  // 播放页左侧上下拖动：系统屏幕亮度（不支持时由渲染层走画面调暗兜底）
  ipcMain.handle(IPC.displayBrightness, () => getDisplayBrightness())
  ipcMain.handle(IPC.displayBrightnessSet, (_e, value: number) => setDisplayBrightness(value))

  // ---- 订阅
  ipcMain.handle(IPC.subsList, () => svc.listSubs())
  ipcMain.handle(IPC.subsAdd, async (_e, url: string, name?: string) => {
    const r = await svc.addSub(url, name)
    notifyLocalFollowChange()
    return r
  })
  ipcMain.handle(IPC.subsRemove, (_e, id: string) => {
    const r = svc.removeSub(id)
    notifyLocalFollowChange()
    return r
  })
  ipcMain.handle(IPC.subsToggle, (_e, id: string, enabled: boolean) => {
    const r = svc.toggleSub(id, enabled)
    notifyLocalFollowChange()
    return r
  })
  ipcMain.handle(IPC.subsHide, (_e, id: string, hidden: boolean) => svc.setSubHidden(id, Boolean(hidden)))
  ipcMain.handle(IPC.subsSync, async (_e, id: string) => {
    const r = await svc.syncSub(id)
    notifyLocalFollowChange()
    return r
  })
  ipcMain.handle(IPC.subsSyncAll, async () => {
    const r = await svc.syncAll()
    notifyLocalFollowChange()
    return r
  })
  ipcMain.handle(IPC.subsOpenCatPaw, async (_e, id: string) => {
    const sub = svc.listSubs().find((s) => s.id === id)
    if (!sub) throw new Error('订阅不存在')
    const url = await catPawWebsiteUrl(sub.url)
    await shell.openExternal(url)
    return url
  })

  // ---- 内容
  ipcMain.handle(IPC.home, () => svc.home())
  ipcMain.handle(IPC.homeCached, () => svc.homeCached())
  ipcMain.handle(IPC.categoryFeed, (_e, bucket: CatKey, page: number, filter?: Partial<CatFilter>) =>
    svc.categoryFeed(bucket, page, filter)
  )
  ipcMain.handle(IPC.categoryReseed, () => svc.reseedFeeds())
  ipcMain.handle(IPC.curated, (_e, bucket: CatKey, n: number, salt?: number) =>
    svc.curatedPicks(bucket, n, salt ?? 0)
  )
  ipcMain.handle(IPC.curatedMix, (_e, n: number, salt?: number) => svc.curatedMixPicks(n, salt ?? 0))
  ipcMain.handle(IPC.todayPicks, () => svc.todayPicks())
  ipcMain.handle(IPC.categoryHero, (_e, cat: string) => svc.categoryHero(cat))
  ipcMain.handle(IPC.categoryRankings, (_e, cat: string) => svc.categoryRankings(cat))
  ipcMain.handle(IPC.heroDismiss, (_e, name: string) => svc.heroDismiss(name))
  ipcMain.handle(IPC.heroRefresh, (_e, cat?: string) => svc.heroRefresh(cat || undefined))
  ipcMain.handle(IPC.heroStillRetry, (_e, name: string, year?: string, sub?: string) =>
    svc.heroStillRetry(name, year ?? '', sub ?? '')
  )
  ipcMain.handle(IPC.healthCheck, () => checkSourceHealth())
  ipcMain.handle(IPC.coverCacheStats, () => coverCacheStats())
  ipcMain.handle(IPC.coverCacheClear, () => clearCoverCache())
  ipcMain.handle(IPC.cacheUsage, () => cacheUsage())
  ipcMain.handle(IPC.cacheClearAll, () => clearAllCache())
  ipcMain.handle(IPC.crashReport, (_e, kind: string, detail: string) => {
    appendCrash(kind || 'renderer', detail || '')
    return true
  })
  ipcMain.handle(IPC.crashRead, () => readCrashLog())
  ipcMain.handle(IPC.crashExport, () => exportCrashLog(win))
  ipcMain.handle(IPC.crashClear, () => clearCrashLog())
  ipcMain.handle(IPC.search, (_e, wd: string, streamId?: string) =>
    svc.search(wd, (bundles) => {
      if (streamId && !win.isDestroyed()) win.webContents.send(IPC.searchChunk, streamId, bundles)
    })
  )
  ipcMain.handle(IPC.suggest, (_e, wd: string) => svc.suggest(String(wd ?? '')))
  ipcMain.handle(IPC.detail, (_e, siteId: string, vodId: string) => svc.detail(siteId, vodId))
  ipcMain.handle(IPC.play, (_e, siteId: string, vodId: string) => svc.playPayload(siteId, vodId))
  ipcMain.handle(IPC.others, (_e, siteId: string, vodId: string, name: string, streamId?: string) =>
    svc.otherSources(siteId, vodId, name, (list) => {
      if (streamId && !win.isDestroyed()) win.webContents.send(IPC.othersChunk, streamId, list)
    })
  )
  // 7 线路聚合：本站 + 别的站的全部线路，详情页下拉用
  ipcMain.handle(IPC.allLines, (_e, siteId: string, vodId: string, name: string) =>
    svc.allLines(siteId, vodId, name)
  )
  ipcMain.handle(IPC.probeLine, (_e, siteId: string, vodId: string, lineIndex: number) =>
    svc.probeLine(siteId, vodId, lineIndex)
  )
  ipcMain.handle(
    IPC.danmaku,
    (
      _e,
      name: string,
      epLabel: string,
      epIndex: number,
      merge = true,
      onlyDandan = false
    ) => fetchDanmaku(name, epLabel, epIndex, merge, onlyDandan === true)
  )
  // 片名对不上时，让用户自己搜一次、挑一个条目
  ipcMain.handle(IPC.danmakuSearch, (_e, keyword: string, onlyDandan = false) =>
    searchDanmaku(keyword, onlyDandan === true)
  )
  ipcMain.handle(
    IPC.danmakuPick,
    (
      _e,
      animeId: number,
      name: string,
      animeTitle: string,
      epLabel: string,
      epIndex: number,
      onlyDandan = false
    ) => fetchDanmakuFrom(animeId, epLabel, epIndex, { name, animeTitle }, onlyDandan === true)
  )
  ipcMain.handle(IPC.danmakuForget, (_e, name: string) => forgetPick(name))
  ipcMain.handle(IPC.resolve, async (_e, url: string, referer?: string) => {
    const r = await resolvePlayUrl(url, referer)
    return { ok: r.ok, url: r.url, direct: r.direct, error: r.error, parseName: '页面解析' }
  })

  // ---- 豆瓣 / 烂番茄
  ipcMain.handle(IPC.metaDetail, (_e, name: string, year: string) => meta.metaDetail(name, year))
  ipcMain.handle(IPC.metaComments, (_e, name: string, year: string) => meta.metaComments(name, year))
  ipcMain.handle(IPC.metaCredits, (_e, subjectId: string, name?: string, year?: string) => meta.metaCredits(subjectId, name, year))
  ipcMain.handle(IPC.metaPortraits, (_e, names: string[]) => meta.metaPortraits(names))
  ipcMain.handle(IPC.metaActor, (_e, actorId: string, name?: string, latin?: string) =>
    meta.metaActor(actorId, name, latin)
  )
  ipcMain.handle(IPC.metaBackdrop, (_e, vod: Vod) => svc.cardBackdrop(vod))
  ipcMain.handle(IPC.ipFeed, (_e, owner: 'marvel' | 'dc', force?: boolean) => ipfeed.ipFeed(owner, force))
  ipcMain.handle(IPC.metaHints, (_e, list: { name: string; year: string }[]) => meta.metaHints(list))
  ipcMain.handle(IPC.metaWarm, (_e, list: { name: string; year: string; sub?: string }[]) =>
    meta.metaWarm(list, (hint) => {
      if (!win.isDestroyed()) win.webContents.send(IPC.metaRating, hint)
    })
  )
  ipcMain.handle(IPC.metaTouch, (_e, name: string, year: string, sub?: string) => {
    const cached = meta.metaHint(name, year)
    if (cached) return cached
    meta.metaTouch(name, year, (hint) => {
      if (!win.isDestroyed()) win.webContents.send(IPC.metaRating, hint)
    }, sub)
    return null
  })

  // ---- 片库
  ipcMain.handle(IPC.historyList, () => svc.historyGroups())
  ipcMain.handle(IPC.historyRecord, (_e, item: HistoryItem) => {
    const r = svc.recordHistory(item)
    notifyLocalFollowChange()
    return r
  })
  ipcMain.handle(IPC.historyRemove, (_e, siteId: string, vodId: string) => {
    const r = svc.removeHistory(siteId, vodId)
    notifyLocalFollowChange()
    return r
  })
  ipcMain.handle(IPC.historyClear, () => {
    svc.clearHistory()
    notifyLocalFollowChange()
  })
  ipcMain.handle(IPC.favList, () => svc.favorites())
  ipcMain.handle(IPC.favAdd, (_e, item: FavoriteItem) => svc.addFavorite(item))
  ipcMain.handle(IPC.favRemove, (_e, siteId: string, vodId: string) => svc.removeFavorite(siteId, vodId))

  // ---- 追剧
  ipcMain.handle(IPC.followList, () => svc.listFollows())
  ipcMain.handle(IPC.followAdd, (_e, input: FollowInput) => svc.addFollow(input ?? ({} as FollowInput)))
  ipcMain.handle(IPC.followRemove, (_e, siteId: string, vodId: string) =>
    svc.removeFollow(String(siteId ?? ''), String(vodId ?? ''))
  )
  ipcMain.handle(IPC.followPause, (_e, siteId: string, vodId: string, paused: boolean) =>
    svc.setFollowPaused(String(siteId ?? ''), String(vodId ?? ''), paused === true)
  )
  ipcMain.handle(IPC.followCheck, () => svc.checkFollows(false))
  ipcMain.handle(IPC.followTestNotify, () =>
    notifyFollow('MovieSMX 追剧提醒', '这是一条测试通知，追的剧更新后会这样提醒你。')
  )
  ipcMain.handle(IPC.followSyncStatus, () => followSyncStatus())
  ipcMain.handle(IPC.followSyncNow, () => followSyncNow(true))
  ipcMain.handle(IPC.followSyncSet, (_e, patch: { url?: string; user?: string; code?: string; on?: boolean }) =>
    setFollowSyncConfig(patch ?? {})
  )

  // ---- 直播
  ipcMain.handle(IPC.live, (_e, refresh?: boolean) => svc.live(Boolean(refresh)))
  ipcMain.handle(IPC.liveRefresh, () => svc.live(true))
  // 47 测速归类
  ipcMain.handle(IPC.liveSpeed, (_e, urls: string[]) => svc.liveSpeed(Array.isArray(urls) ? urls : []))
  // 48 独立导入：系统文件选择框（可多选）
  ipcMain.handle(IPC.liveImport, async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '导入直播源（M3U / TXT / JSON）',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '直播源', extensions: ['m3u', 'm3u8', 'txt', 'json'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    if (r.canceled || !r.filePaths.length) return { ok: false, added: 0, groups: 0, channels: 0 }
    let added = 0
    let groups = 0
    let channels = 0
    const errors: string[] = []
    for (const f of r.filePaths) {
      try {
        const text = readFileSync(f, 'utf8')
        const name = f.split(/[\\/]/).pop()?.replace(/\.(m3u8?|txt|json)$/i, '') || '本地直播源'
        const res = svc.addLiveFromText(text, name)
        added += 1
        groups += res.groups
        channels += res.channels
      } catch (err) {
        errors.push(`${f.split(/[\\/]/).pop()}: ${(err as Error).message}`)
      }
    }
    if (added) svc.live(true).catch(() => undefined)
    return { ok: added > 0, added, groups, channels, errors }
  })
  // 48 粘贴文本 / 填 JSON 地址导入
  ipcMain.handle(IPC.liveImportText, async (_e, content: string, name?: string) => {
    const text = String(content ?? '')
    const trimmed = text.trim()
    if (/^https?:\/\//i.test(trimmed) && !/\n/.test(trimmed)) {
      const res = svc.addLiveFromText(`{"lives":[{"name":${JSON.stringify(name || '远程直播源')},"url":${JSON.stringify(trimmed)}}]}`, name)
      svc.live(true).catch(() => undefined)
      return { ok: true, added: 1, groups: res.groups, channels: res.channels }
    }
    const res = svc.addLiveFromText(text, name)
    svc.live(true).catch(() => undefined)
    return { ok: true, added: 1, groups: res.groups, channels: res.channels }
  })

  // ---- 站点健康度（换源排序用）
  ipcMain.handle(IPC.statsGet, () => getStats())
  ipcMain.handle(IPC.statsHit, (_e, siteId: string, ok: boolean, ms?: number) =>
    statsHit(siteId, ok === true, Number.isFinite(ms) ? Number(ms) : 0)
  )

  // ---- 数据一键导出 / 导入
  ipcMain.handle(IPC.backupExport, () => exportBackup(win))
  ipcMain.handle(IPC.backupImport, (_e, file?: string) => importBackup(win, file))

  // ---- 本地视频（拖进来 / 打开文件）
  ipcMain.handle(IPC.localOpen, () => pickLocal(win))
  ipcMain.handle(IPC.localFolder, (_e, path: string) => scanLocal(String(path ?? '')))
  ipcMain.handle(IPC.localReveal, (_e, path: string) => revealLocal(String(path ?? '')))
  ipcMain.handle(IPC.localRename, (_e, path: string, name: string) => renameLocal(String(path ?? ''), String(name ?? '')))

  // ---- 下载
  ipcMain.handle(IPC.dlList, () => dlState())
  ipcMain.handle(IPC.dlAdd, (_e, req: DlRequest) => dlAdd(req))
  ipcMain.handle(IPC.dlPause, (_e, id: string) => dlPause(String(id)))
  ipcMain.handle(IPC.dlResume, (_e, id: string) => dlResume(String(id)))
  ipcMain.handle(IPC.dlCancel, (_e, id: string) => dlCancel(String(id)))
  ipcMain.handle(IPC.dlRetry, (_e, id: string) => dlRetry(String(id)))
  ipcMain.handle(IPC.dlRemove, (_e, id: string) => {
    dlRemove(String(id))
    saveDl()
    return true
  })
  ipcMain.handle(IPC.dlDir, () => dlDir())
  ipcMain.handle(IPC.dlSetDir, (_e, dir: string) => setDlDir(String(dir ?? '')))
  /* 下载弹窗左下角「选择」用：弹系统目录选择框，选完直接存成默认下载目录 */
  ipcMain.handle(IPC.dlPickDir, async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择下载目录',
      defaultPath: dlDir(),
      properties: ['openDirectory', 'createDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return dlDir()
    return setDlDir(r.filePaths[0])
  })
  ipcMain.handle(IPC.dlReveal, (_e, id: string) => {
    const t = dlTaskById(String(id))
    if (t?.file) {
      try {
        return shell.showItemInFolder(t.file)
      } catch {
        /* 文件没了就退回去开目录 */
      }
    }
    void shell.openPath(dlDir())
    return true
  })

  // ---- FFmpeg（分片流合成 mp4 才用得到）
  ipcMain.handle(IPC.ffStatus, () => ffState())
  ipcMain.handle(IPC.ffInstall, async () => {
    try {
      const st = await ffInstall((p) => {
        if (!win.isDestroyed()) win.webContents.send(IPC.ffEvent, { ...ffState(), ...p })
      })
      return st
    } catch (e) {
      return { installed: false, installing: false, error: String((e as Error).message ?? e) }
    }
  })
  ipcMain.handle(IPC.ffRemove, () => ffRemove())

  // ---- 当前帧 AI 超分：按需下载 Real-CUGAN / Real-ESRGAN，执行后返回 PNG 路径与预览地址
  ipcMain.handle(IPC.aiUpscaleStatus, () => aiUpscaleStatus())
  ipcMain.handle(IPC.aiUpscaleRun, async (_e, payload: { model?: string; dataUrl?: string }) => {
    const model = payload?.model === 'realesrgan' ? 'realesrgan' : 'realcugan'
    return runAiUpscale(model, String(payload?.dataUrl ?? ''), (p) => {
      if (!win.isDestroyed()) win.webContents.send(IPC.aiUpscaleEvent, p)
    })
  })
  ipcMain.handle(IPC.aiUpscaleCancel, () => cancelAiUpscale())
  ipcMain.handle(IPC.aiUpscaleOpenDir, async () => {
    try {
      mkdirSync(aiUpscaleOutDir(), { recursive: true })
    } catch {
      /* ignore */
    }
    const err = await shell.openPath(aiUpscaleOutDir())
    return { ok: !err, error: err || undefined }
  })
  ipcMain.handle(IPC.aiUpscaleReveal, (_e, file: string) => {
    try {
      if (file && existsSync(file)) {
        shell.showItemInFolder(file)
        return true
      }
    } catch {
      /* ignore */
    }
    return false
  })
  // 队列卡住（比如上次异常退出）时手动踢一脚
  ipcMain.handle(IPC.dlPump, () => {
    pump()
    return true
  })
  ipcMain.handle(IPC.dlDisk, () => dlDiskInfo())

  // ---- AI 找片：key 只在主进程，渲染层只拿到「有没有配」和多套配置摘要
  ipcMain.handle(IPC.aiConfig, () => getAiConfig())
  ipcMain.handle(IPC.aiConfigSet, (_e, patch: AiConfigPatch) => setAiConfig(patch ?? {}))
  ipcMain.handle(IPC.aiModels, () => aiModels())
  ipcMain.handle(IPC.aiChat, (_e, payload: { messages: AiTurn[]; tools?: unknown[] }) =>
    aiChat(payload ?? { messages: [] })
  )

  // ---- 云同步（百度同步盘这类本地目录）
  ipcMain.handle(IPC.syncNow, () => syncNow())
  ipcMain.handle(IPC.syncStatus, () => ({ ...syncStatus(), last: lastSync() }))
  ipcMain.handle(IPC.syncPickDir, async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择同步目录（网盘里那个文件夹）',
      defaultPath: syncDirOf() || undefined,
      properties: ['openDirectory', 'createDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true }
    return setSyncDir(r.filePaths[0])
  })

  // ---- D5 NAS 片库
  ipcMain.handle(IPC.nasList, () => listNas())
  ipcMain.handle(IPC.nasSave, (_e, input: NasSourceInput) => saveNas(input ?? ({} as NasSourceInput)))
  ipcMain.handle(IPC.nasRemove, (_e, id: string) => removeNas(String(id ?? '')))
  ipcMain.handle(IPC.nasTest, (_e, input: NasSourceInput) => testNas(input ?? ({} as NasSourceInput)))
  ipcMain.handle(IPC.nasBrowse, (_e, id: string, folder?: string) => browseNas(String(id ?? ''), String(folder ?? '')))
  ipcMain.handle(IPC.nasSearch, (_e, query: string) => searchNas(String(query ?? '')))
  ipcMain.handle(IPC.nasShares, (_e, host: string) => listSmbShares(String(host ?? '')))

  // ---- D37 隐私空间
  ipcMain.handle(IPC.privacyStatus, () => svc.privacyStatus())
  ipcMain.handle(IPC.privacySetPin, (_e, pin: string, currentPin?: string) => svc.privacySetPin(pin, currentPin))
  ipcMain.handle(IPC.privacyUnlock, (_e, pin: string) => svc.privacyUnlock(pin))
  ipcMain.handle(IPC.privacyLock, () => {
    svc.privacyLock()
    return true
  })
  ipcMain.handle(IPC.privacyFavs, () => svc.privacyFavorites())
  ipcMain.handle(IPC.privacyFavAdd, (_e, item: FavoriteItem) => svc.privacyAddFavorite(item))
  ipcMain.handle(IPC.privacyFavRemove, (_e, siteId: string, vodId: string) => svc.privacyRemoveFavorite(siteId, vodId))
  ipcMain.handle(IPC.privacyHistory, () => svc.privacyHistory())
  ipcMain.handle(IPC.privacyRecord, (_e, item: HistoryItem) => svc.privacyRecordHistory(item))
  ipcMain.handle(IPC.privacySearch, (_e, wd: string) => svc.privacySearch(String(wd ?? '')))

  // ---- D36 局域网互传（5 分钟接收码）
  ipcMain.handle(IPC.p2pOffer, () => createP2POffer())
  ipcMain.handle(IPC.p2pStatus, () => p2pStatus())
  ipcMain.handle(IPC.p2pResolve, (_e, code: string) => resolveP2PCode(String(code ?? '')))
  ipcMain.handle(IPC.p2pReceive, (_e, code: string, ids?: string[]) =>
    receiveP2PFiles(String(code ?? ''), Array.isArray(ids) ? ids : undefined)
  )
}
