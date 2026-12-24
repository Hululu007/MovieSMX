import { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, session, shell } from 'electron'
import { mkdirSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { IPC } from '@shared/types'
import type { FollowItem, NowPlaying, TrayCommand } from '@shared/types'
import { latestEpisodeText } from '@shared/follow'
import { isBiliHost } from './bili'
import { registerIpc, isPlayMode } from './ipc'
import { installImageCache, registerImageScheme } from './covers'
import { installLocalFiles, isVideoFile, registerLocalScheme } from './local'
import { installNasProtocol, registerNasScheme } from './nas'
import { dlState, initDownloads, setDlPush } from './downloads'
import { ensureDanmakuService } from './danmakuService'
import { checkFollows, ensureInternalCatPaw, ensurePresetTestSites, getSettings, listFollows, migrateOnce, repairLocalSubs, seedPreset, setFollowPush, warmFeeds } from './service'
import { notifyFollow, setFollowOpenHandler } from './followNotify'
import { lastSync, setSyncPush, syncNow } from './sync'
import * as meta from './meta'
import { JsonFile } from './store'
import { warmIpFeeds } from './ipfeed'
import { installCrashHandlers } from './crash'
import { followSyncNow, notifyLocalFollowChange } from './followSync'

let win: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false

// 本地崩溃日志：主进程异常、渲染进程崩溃都记到 data\crash.log
installCrashHandlers()
// 自定义图片协议必须在 app ready 之前登记
registerImageScheme()
// 本地视频协议（拖进来的 mp4 走它播放，自带 Range 支持）
registerLocalScheme()
// NAS 远程媒体代理协议（WebDAV / Emby / Jellyfin / Plex）
registerNasScheme()

/**
 * 缓存和单实例锁都放进自己的 data\profile，
 * 这样和旧版 SMX 影厅装在一起也不会互相抢窗口、抢缓存。
 * 打包版的 data 放在 %APPDATA%\MovieSMX\data，卸载 / 覆盖升级不会丢。
 */
function bindProfile(): void {
  try {
    const base = app.isPackaged
      ? join(app.getPath('appData'), 'MovieSMX', 'data')
      : join(app.getAppPath(), 'data')
    const profile = join(base, 'profile')
    mkdirSync(profile, { recursive: true })
    app.setPath('userData', profile)
    app.setPath('sessionData', profile)
  } catch {
    /* 目录写不了就用系统默认 */
  }
}
bindProfile()

/**
 * 解码方式必须在 Chromium 初始化之前决定：软解时关掉硬件视频解码，
 * 避免个别显卡/驱动花屏、绿屏、音画不同步；默认仍走硬解。
 * 这里只读 raw settings.json，避免在 app ready 前拉起整套 service。
 */
function applyEarlyDecodeMode(): void {
  try {
    const dir = app.isPackaged
      ? join(app.getPath('appData'), 'MovieSMX', 'data')
      : join(app.getAppPath(), 'data')
    const raw = readFileSync(join(dir, 'settings.json'), 'utf8')
    const parsed = JSON.parse(raw) as { decodeMode?: string }
    if (parsed.decodeMode === 'soft') {
      app.commandLine.appendSwitch('disable-accelerated-video-decode')
      app.commandLine.appendSwitch('disable-accelerated-video-encode')
    }
  } catch {
    /* 没有设置文件 / 读不了：按默认硬解启动 */
  }
}
applyEarlyDecodeMode()

interface WinState {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
  /** 点关闭时怎么处理：ask 每次问、tray 缩到托盘、quit 直接退出 */
  closeAction?: 'ask' | 'tray' | 'quit'
}

let winStore: JsonFile<WinState> | null = null
function winState(): JsonFile<WinState> {
  if (!winStore) winStore = new JsonFile<WinState>('window.json', { width: 1280, height: 800, maximized: false })
  return winStore
}

function saveBounds(): void {
  if (!win || win.isDestroyed() || win.isFullScreen()) return
  // 播放时拖成的小窗口不是常态尺寸，别写进配置
  if (isPlayMode()) return
  const b = win.getNormalBounds()
  const maximized = win.isMaximized()
  winState().update((cur) => ({
    ...cur,
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    maximized
  }))
}

/** 托盘：点一下把窗口叫回来，右键能退出 */
function showWindow(): void {
  if (!win || win.isDestroyed()) {
    createWindow()
    return
  }
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/** 缩到托盘：窗口留着，点托盘图标就回来 */
function hideToTray(): void {
  if (!win || win.isDestroyed()) return
  win.hide()
  try {
    tray?.displayBalloon({
      title: 'MovieSMX 还在后台',
      content: '点托盘图标可以重新打开，右键可退出。',
      iconType: 'info'
    })
  } catch {
    /* 有些系统设了不弹气泡，忽略 */
  }
}

/** 界面确认框的答复：exit 直接退，tray 缩托盘 */
export function answerClose(action: 'exit' | 'tray', remember: boolean): void {
  if (remember) {
    winState().update((cur) => ({ ...cur, closeAction: action === 'exit' ? 'quit' : 'tray' }))
    winState().flush()
    refreshTrayMenu()
  }
  if (action === 'exit') {
    quitting = true
    app.quit()
    return
  }
  hideToTray()
}

/** 托盘菜单要知道「现在在放什么」：界面每换一集 / 暂停就推一次 */
let nowPlaying: NowPlaying = { title: '', playing: false }

function sendTray(cmd: TrayCommand): void {
  if (!win || win.isDestroyed()) return
  win.webContents.send(IPC.trayCommand, cmd)
}

/** 关闭行为：ask 每次问、tray 缩到托盘、quit 直接退出（存在 window.json 里） */
function closeAction(): 'ask' | 'tray' | 'quit' {
  return winState().get().closeAction ?? 'ask'
}

function setCloseAction(next: 'ask' | 'tray' | 'quit'): void {
  winState().update((cur) => ({ ...cur, closeAction: next }))
  winState().flush()
  refreshTrayMenu()
}

let trayMenu: Menu | null = null

function refreshTrayMenu(): void {
  if (!tray) return
  const act = closeAction()
  const np = nowPlaying
  const has = Boolean(np.title)
  trayMenu = Menu.buildFromTemplate([
    {
      label: has ? `正在播放：${np.title}${np.sub ? ` · ${np.sub}` : ''}` : 'MovieSMX · 待机中',
      enabled: false
    },
    { type: 'separator' },
    { label: '显示窗口', click: () => showWindow() },
    {
      label: np.playing ? '暂停' : '播放',
      enabled: has,
      click: () => sendTray(np.playing ? 'pause' : 'play')
    },
    { label: '下一集', enabled: has, click: () => sendTray('next') },
    { label: '上一集', enabled: has, click: () => sendTray('prev') },
    { type: 'separator' },
    {
      label: '点关闭时',
      submenu: [
        { label: '每次问我', type: 'radio', checked: act === 'ask', click: () => setCloseAction('ask') },
        { label: '缩到托盘', type: 'radio', checked: act === 'tray', click: () => setCloseAction('tray') },
        { label: '直接退出', type: 'radio', checked: act === 'quit', click: () => setCloseAction('quit') }
      ]
    },
    { type: 'separator' },
    {
      label: '退出 MovieSMX',
      click: () => {
        quitting = true
        app.quit()
      }
    }
  ])
  tray.setContextMenu(trayMenu)
  tray.setToolTip(has ? `MovieSMX · ${np.title}` : 'MovieSMX')
}

function loadTrayIcon(): Electron.NativeImage {
  const res = (name: string): string =>
    app.isPackaged ? join(process.resourcesPath, name) : join(app.getAppPath(), 'build', name)
  // 托盘按 1x/2x 两档给图：Windows 直接取 16px 那档，避免把大图缩到 16px 发糊
  const img16 = nativeImage.createFromPath(res('tray-16.png'))
  const img32 = nativeImage.createFromPath(res('tray-32.png'))
  if (!img16.isEmpty() && !img32.isEmpty()) {
    const img = nativeImage.createEmpty()
    img.addRepresentation({ scaleFactor: 1, dataURL: img16.toDataURL() })
    img.addRepresentation({ scaleFactor: 2, dataURL: img32.toDataURL() })
    return img
  }
  return nativeImage.createFromPath(res('icon.ico'))
}

function createTray(): void {
  if (tray) return
  tray = new Tray(loadTrayIcon())
  tray.setToolTip('MovieSMX')
  refreshTrayMenu()
  tray.on('click', () => showWindow())
  tray.on('double-click', () => showWindow())
  console.log('[tray] ready')
}

/** 双击视频文件 / 右键「用 MovieSMX 打开」时，命令行里带的就是它 */
function fileArgOf(argv: string[]): string {
  for (const a of argv.slice(1)) {
    if (!a || a.startsWith('-')) continue
    if (isVideoFile(a) && existsSync(a)) return a
  }
  return ''
}

let followLastCheck = 0
let followRunning: Promise<void> | null = null

function showFollowNotifications(items: FollowItem[]): void {
  if (!items.length) return
  if (items.length === 1) {
    const it = items[0] as FollowItem
    const seen = Number(it.seenEpisodes) || 0
    notifyFollow(
      `《${it.name}》有更新`,
      `${latestEpisodeText(it)}${seen > 0 ? ` · 你看到第 ${seen} 集` : ' · 点击去看看'}`
    )
    return
  }
  const names = items.slice(0, 3).map((it) => `《${it.name}》${latestEpisodeText(it)}`).join('、')
  const more = items.length > 3 ? ` 等 ${items.length} 部` : ''
  notifyFollow(`追剧更新 · ${items.length} 部`, `${names}${more}`)
}

/**
 * 追剧更新检查：软件启动、回到前台、以及运行期间按设置的间隔各查一次。
 * 只在软件开着的时候跑；关闭 / 退出后不会在后台常驻检查。
 */
async function autoFollowCheck(mode: 'startup' | 'focus' | 'timer'): Promise<void> {
  const st = getSettings()
  if (st.followNotify === false) return
  if (!listFollows().length) return
  const now = Date.now()
  const gap = mode === 'startup' ? 0 : mode === 'focus' ? 60_000 : Math.max(5, Number(st.followMins ?? 30)) * 60_000
  if (now - followLastCheck < gap) return
  if (followRunning) return followRunning
  followLastCheck = now
  followRunning = (async () => {
    try {
      const r = await checkFollows(true)
      if (r.notifyItems?.length) showFollowNotifications(r.notifyItems)
    } catch {
      /* 单个失败不影响软件 */
    } finally {
      followRunning = null
    }
  })()
  return followRunning
}

/** B站 mp4 直链校验 Referer，不带就 403；302 到的 PCDN 镜像域名由 isBiliHost 动态识别 */
function installBiliReferer(): void {
  session.defaultSession.webRequest.onBeforeSendHeaders(
    {
      urls: ['*://*/*']
    },
    (details, callback) => {
      try {
        const host = new URL(details.url).hostname
        if (isBiliHost(host)) {
          details.requestHeaders.Referer = 'https://www.bilibili.com/'
        }
      } catch {
        /* ignore malformed url */
      }
      callback({ requestHeaders: details.requestHeaders })
    }
  )
}

// 窗口最小尺寸：按当前常用窗口 1010×690 锁定，再小分类栏和顶栏会挤坏、露馅
const MIN_WIN_W = 1010
const MIN_WIN_H = 690

function createWindow(): void {
  // 上次的位置和大小；屏幕拔掉/分辨率变了就退回默认，别开到屏幕外
  const saved = winState().get()
  const onScreen =
    typeof saved.x === 'number' &&
    typeof saved.y === 'number' &&
    saved.x > -1000 &&
    saved.y > -1000 &&
    saved.x < 20000 &&
    saved.y < 20000
  win = new BrowserWindow({
    width: Math.max(MIN_WIN_W, saved.width || 1280),
    height: Math.max(MIN_WIN_H, saved.height || 800),
    ...(onScreen ? { x: saved.x, y: saved.y } : {}),
    minWidth: MIN_WIN_W,
    minHeight: MIN_WIN_H,
    show: false,
    frame: false,
    icon: app.isPackaged
      ? join(process.resourcesPath, 'icon.ico')
      : join(app.getAppPath(), 'build', 'icon.png'),
    backgroundColor: '#0b0d10',
    title: 'MovieSMX',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true
    }
  })

  win.once('ready-to-show', () => {
    if (win && saved.maximized) win.maximize()
    win?.show()
    if (win) win.webContents.send(IPC.winStateChanged, {
      maximized: win.isMaximized(),
      fullScreen: win.isFullScreen(),
      pinned: win.isAlwaysOnTop()
    })
    // 启动就把五个榜单的第一页铺进缓存，切哪个分类都是秒出；顺带把这一页的评分排队查好
    setTimeout(() => {
      if (!win || win.isDestroyed()) return
      // 命令行带进来的视频（双击 mp4 / 右键打开）：界面起来后直接播它
      const boot = fileArgOf(process.argv)
      if (boot && win) win.webContents.send(IPC.localOpenPath, boot)
      void warmFeeds((items) => {
        meta.metaWarm(
          items.map((v) => ({ name: v.name, year: v.year ?? '', sub: v.sub ?? '' })),
          (hint) => {
            if (win && !win.isDestroyed()) win.webContents.send(IPC.metaRating, hint)
          }
        )
      })
    }, 1500)
  })

  let boundsTimer: NodeJS.Timeout | null = null
  const laterSave = (): void => {
    if (boundsTimer) clearTimeout(boundsTimer)
    boundsTimer = setTimeout(saveBounds, 400)
  }
  win.on('resize', laterSave)
  win.on('move', laterSave)
  win.on('focus', () => {
    void autoFollowCheck('focus')
    void followSyncNow(false)
  })
  /* 最小化就收到托盘（设置里开），任务栏别留个占位 */
  win.on('minimize', () => {
    if (getSettings().trayMin === true) hideToTray()
  })
  win.on('close', (e) => {
    saveBounds()
    winState().flush()
    if (quitting) return

    const saved = winState().get().closeAction ?? 'ask'
    if (saved === 'quit') return

    e.preventDefault()
    if (saved === 'tray') {
      hideToTray()
      return
    }
    // ask：交给界面里那个跟软件风格一致的确认框，别弹系统灰框
    if (!win || win.webContents.isCrashed()) {
      quitting = true
      app.quit()
      return
    }
    win.webContents.send(IPC.winCloseRequest)
  })

  const pushState = (): void => {
    if (!win) return
    win.webContents.send(IPC.winStateChanged, {
      maximized: win.isMaximized(),
      fullScreen: win.isFullScreen(),
      pinned: win.isAlwaysOnTop()
    })
  }
  win.on('maximize', pushState)
  win.on('unmaximize', pushState)
  win.on('enter-full-screen', pushState)
  win.on('leave-full-screen', pushState)

  // 鼠标侧键：Windows 把它当「浏览器后退/前进」发 app-command，
  // 这里只转发给界面，真正的跳转由 react-router 处理（首页 idx=0 时界面会忽略后退）
  win.on('app-command', (_e, command) => {
    if (!win || win.isDestroyed()) return
    if (command === 'browser-backward') win.webContents.send(IPC.navMouse, 'back')
    else if (command === 'browser-forward') win.webContents.send(IPC.navMouse, 'forward')
  })

  // 站外链接一律丢给系统浏览器，别在播放器里开网页
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  ipcMain.handle(IPC.winCloseAnswer, (_e, action: 'exit' | 'tray', remember: boolean) =>
    answerClose(action, remember)
  )
  // ---- 托盘：关窗行为读写 + 界面报「在放什么」
  ipcMain.handle(IPC.trayCloseGet, () => closeAction())
  ipcMain.handle(IPC.trayCloseSet, (_e, action: 'ask' | 'tray' | 'quit') => {
    setCloseAction(action === 'tray' || action === 'quit' ? action : 'ask')
    return closeAction()
  })
  ipcMain.on(IPC.trayMedia, (_e, np: NowPlaying) => {
    nowPlaying = {
      title: String(np?.title ?? ''),
      sub: String(np?.sub ?? ''),
      playing: np?.playing === true
    }
    refreshTrayMenu()
  })
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  // 再点一次图标就把已有窗口叫到前面，而不是开第二个（两个实例会抢同一个数据文件）
  app.on('second-instance', (_e, argv) => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    // 已经开着的时候再双击一个视频：把新文件丢给界面播，而不是开第二个窗口
    const next = fileArgOf(argv)
    if (next && !win.isDestroyed()) win.webContents.send(IPC.localOpenPath, next)
  })

  app.whenReady().then(() => {
    app.setAppUserModelId('com.smx.moviesmx')
    installBiliReferer()
    installImageCache()
    installLocalFiles()
    installNasProtocol()
    migrateOnce()
    repairLocalSubs()
    ensurePresetTestSites()
    seedPreset()
    void ensureInternalCatPaw()
    createWindow()
    createTray()
    registerIpc(win!)
    // 漫威 / DC 片池随包内置：开机就读进内存并预热封面，进分类零等待
    warmIpFeeds()
    // 下载队列：队列一变就推给界面；上次没下完的起来接着排
    setDlPush(() => {
      if (!win || win.isDestroyed()) return
      win.webContents.send(IPC.dlEvent, dlState())
    })
    initDownloads()
    // 云同步：同步完把新片库推给界面；开了自动同步就开机跑一次，之后按间隔跑
    setSyncPush(() => {
      if (!win || win.isDestroyed()) return
      win.webContents.send(IPC.syncDone, lastSync())
    })
    // 追剧：任何地方改了追剧数据都推给界面刷新，顺便触发一次跨设备同步
    setFollowPush(() => {
      notifyLocalFollowChange()
      if (!win || win.isDestroyed()) return
      win.webContents.send(IPC.followChanged)
    })
    setFollowOpenHandler(() => {
      showWindow()
      if (win && !win.isDestroyed()) win.webContents.send(IPC.followOpen)
    })
    setTimeout(() => void autoFollowCheck('startup'), 6000)
    setInterval(() => void autoFollowCheck('timer'), 30_000)
    // 追剧跨设备同步：开机后拉一次，之后 5 分钟看一次；本地改动会另外防抖触发
    setTimeout(() => void followSyncNow(false), 9000)
    setInterval(() => void followSyncNow(false), 5 * 60_000)
    const autoSync = (): void => {
      const st = getSettings()
      if (st.syncOn !== true) return
      if (!String(st.syncDir ?? '').trim()) return
      void syncNow()
    }
    setTimeout(autoSync, 6000)
    // 自动同步的间隔是设置里的 syncMins，这里 5 分钟醒一次，按设置判断该不该真跑
    setInterval(() => {
      const st = getSettings()
      if (st.syncOn !== true) return
      const mins = Math.max(2, Number(st.syncMins ?? 10))
      const at = Number(st.syncAt ?? 0)
      if (Date.now() - at < mins * 60_000) return
      void syncNow()
    }, 5 * 60_000)
    // 弹幕服务不在线就顺手拉起来，界面不用等它；
    // 刚开机那一下没起来（解压、杀毒扫描都会拖）就隔一会儿再拉，最多补 3 次
    const warmDanmaku = (tries = 0): void => {
      void ensureDanmakuService().then((ok) => {
        if (!ok && tries < 3) setTimeout(() => warmDanmaku(tries + 1), 20_000)
      })
    }
    warmDanmaku()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
}

app.on('before-quit', () => {
  quitting = true
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
