import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import Artplayer from 'artplayer'
import Hls from 'hls.js'
import type {
  DanmakuHit,
  DanmakuResult,
  DanmakuSourceStat,
  PlayPayload,
  SiteHealthMap,
  Vod
} from '@shared/types'
import { healthLabel, rankByHealth } from '@shared/health'
import { Icon } from '@/components/Icon'
import { Danmaku } from '@/components/Danmaku'
import { PlayerBar, rememberTitleVolume } from '@/components/PlayerBar'
import { DlDrawer } from '@/components/DlDrawer'
import { DlPickDialog } from '@/components/DlPickDialog'
import { fmtTime, lineLabel } from '@/lib/format'
import { dmAreaPct } from '@/lib/danmaku'
import { computeStage, dockPad } from '@/lib/stageLayout'
import { useAnime4kUpscale } from '@/lib/anime4k/useUpscale'
import { normalizeUpscaleTier } from '@/lib/anime4k/options'
import { useAiUpscale } from '@/lib/anime4k/useAiUpscale'
import { AiUpscaleOverlay } from '@/components/AiUpscaleOverlay'
import { recordHistory, updateSettings, useStore } from '@/store'

/** HLS 前向缓冲秒数，设置里可调（30 标准 / 60 大 / 120 超大 / 240 / 360），hlsLoader 直接读这个 */
let HLS_BUF = 30

const BRIGHT_MAX = 100

/** 画面亮度用视频滤镜压暗，与显示器硬件亮度互不影响 */
function applyVideoDim(video: HTMLVideoElement | null | undefined, percent: number): void {
  if (!video) return
  const p = Math.min(BRIGHT_MAX, Math.max(0, Math.round(percent)))
  video.style.filter = p >= 100 ? '' : `brightness(${(p / 100).toFixed(3)})`
}

/** 选集列表视图：把「第1集 初见 / 01 初见 / 第1集：初见」拆成集数和集标题 */
function splitEpisodeTitle(name: string): { no: string; title: string } {
  const raw = (name ?? '').trim()
  if (!raw) return { no: '', title: '' }
  let m = /^(第\s*\d+\s*[集话話期回部篇])\s*[·:：\-—]?\s*(.*)$/.exec(raw)
  if (m) return { no: m[1].replace(/\s+/g, ''), title: m[2].trim() }
  m = /^(\d{1,4})\s*(?:[.、:：\-—]\s*|\s+)(.+)$/.exec(raw)
  if (m) return { no: `第${Number(m[1])}集`, title: m[2].trim() }
  return { no: raw, title: '' }
}

/** 把 HLS 致命错误归成人能看懂的失败原因，区分 CDN 拒绝、404 和媒体解码失败 */
function hlsFatalReason(data: {
  type?: string
  details?: string
  response?: { code?: number }
}): string {
  const code = data.response?.code
  if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
    if (code === 403) return 'm3u8 加载失败（HTTP 403，CDN 拒绝访问）'
    if (code === 404 || code === 410) return `m3u8 加载失败（HTTP ${code}，播放地址已失效）`
    if (code) return `m3u8 加载失败（HTTP ${code}）`
    return `m3u8/网络加载失败：${data.details || '连接异常'}`
  }
  if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
    return `播放器解码失败：${data.details || '媒体格式异常'}`
  }
  return `播放出错：${data.details || '未知错误'}`
}

function mediaErrorReason(video?: HTMLVideoElement): string {
  const code = video?.error?.code
  if (code === 1) return '视频加载被中止，换个片源试试'
  if (code === 2) return '视频网络加载失败（地址不可达或连接被重置）'
  if (code === 3) return '播放器解码失败（视频编码损坏或设备不支持）'
  if (code === 4) return '视频格式不支持，或播放地址 403/404'
  return '视频加载失败：地址可能失效、需要 Referer，或者需要解析接口'
}

/** m3u8 走 hls.js，并带上 Referer（不少 CDN 会校验来源） */
function hlsLoader(referer?: string, onFatal?: (reason: string) => void) {
  return function play(video: HTMLVideoElement, url: string, art: Artplayer): void {
    const host = art as Artplayer & { __hls?: Hls }
    if (host.__hls) {
      host.__hls.destroy()
      host.__hls = undefined
    }
    if (!Hls.isSupported()) {
      if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = url
      else art.notice.show = '这个环境不支持 HLS'
      return
    }
    const hls = new Hls({
      maxBufferLength: HLS_BUF,
      maxMaxBufferLength: Math.max(HLS_BUF * 2, 60),
      manifestLoadingTimeOut: 15000,
      manifestLoadingMaxRetry: 3,
      levelLoadingMaxRetry: 4,
      fragLoadingMaxRetry: 4,
      abrEwmaDefaultEstimate: 4_000_000,
      xhrSetup: referer
        ? (xhr): void => {
            try {
              xhr.setRequestHeader('Referer', referer)
            } catch {
              /* 某些环境禁止设置，忽略 */
            }
          }
        : undefined
    })
    hls.loadSource(url)
    hls.attachMedia(video)
    host.__hls = hls

    // 多档清晰度直接挑最高的那档起播
    hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
      if (data.levels.length < 2) return
      let best = 0
      let score = -1
      data.levels.forEach((lv, i) => {
        const s = (lv.height ?? 0) * 1e6 + (lv.bitrate ?? 0)
        if (s > score) {
          score = s
          best = i
        }
      })
      hls.nextLevel = best
    })

    let recovered = 0
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal) return
      if (recovered < 2) {
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          recovered++
          hls.startLoad()
          return
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          recovered++
          hls.recoverMediaError()
          return
        }
      }
      const reason = hlsFatalReason(data)
      if (onFatal) onFatal(reason)
      else art.notice.show = reason
    })

    art.on('destroy', () => hls.destroy())
  }
}


/**
 * 「来源为 …」的写法：
 * 单源就报名字，两源用「+」连起来，三源以上报前两个再补一句「等 N 个站」，
 * 别把一长串站名全铺在控制条上。
 */
function srcSummary(srcs: DanmakuSourceStat[]): string {
  const names = srcs.map((s) => s.name)
  if (!names.length) return '弹弹play'
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]} + ${names[1]}`
  return `${names[0]} + ${names[1]} 等 ${names.length} 个站`
}

/** 面板里的一条滑杆设置 */
function DmxSlider(props: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onChange: (v: number) => void
}): JSX.Element {
  const pct = ((props.value - props.min) / Math.max(1, props.max - props.min)) * 100
  return (
    <div className="dmx-card">
      <div className="dmx-card-head">
        <span>{props.label}</span>
        <b className="dmx-pill">
          {props.value}
          {props.unit ?? ''}
        </b>
      </div>
      <div className="dmx-slider">
        <div className="dmx-ticks" />
        <input
          type="range"
          min={props.min}
          max={props.max}
          step={props.step ?? 1}
          value={props.value}
          style={{ '--pct': `${pct}%` } as CSSProperties}
          onChange={(e) => props.onChange(Number(e.target.value))}
        />
      </div>
    </div>
  )
}

export function Player(): JSX.Element {
  const { siteId = '', vodId = '', line = '0', ep = '0' } = useParams()
  const lineIndex = Number(line) || 0
  const epIndex = Number(ep) || 0
  const navigate = useNavigate()
  const location = useLocation()
  /** 片名可以从 URL 带过来：源站整个挂了也有名字去别的站找 */
  const nameFromUrl = new URLSearchParams(location.search).get('n') ?? ''
  const navState = location.state

  const history = useStore((s) => s.history)
  const subs = useStore((s) => s.subs)
  const settings = useStore((s) => s.settings)
  const upscaleTier = normalizeUpscaleTier(settings.upscale)
  const autoNext = settings.autoNext
  const dmOn = settings.danmaku
  const dmOnlyDandan = settings.danmakuOnlyDandan === true

  const [payload, setPayload] = useState<PlayPayload | null>(null)
  const [others, setOthers] = useState<Vod[]>([])
  const [art, setArt] = useState<Artplayer | null>(null)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [dm, setDm] = useState<DanmakuResult | null>(null)
  /** 弹幕面板里那句「来源为 …」：合并多源时列出前三个 */
  const dmSrcs = (dm?.sources ?? []).filter((s) => s.key !== 'unknown' && s.count > 0)
  const dmSrcText = srcSummary(dmSrcs)
  const [error, setError] = useState('')
  const [retryTick, setRetryTick] = useState(0)
  const [hint, setHint] = useState('')
  /** 长按调速 / 左右上下拖动时的提示胶囊（null = 不显示） */
  const [holdPill, setHoldPill] = useState<{
    value: string
    text: string
    dir: 'up' | 'down' | 'none'
  } | null>(null)
  /** 自动换源时给 loading 页一句人话，别让人对着黑屏猜 */
  const [swapNote, setSwapNote] = useState('')
  const [drawer, setDrawer] = useState(false)
  /** 当前正在播放的直链（给进度条拖动预览用，不参与主播放器逻辑） */
  const [stream, setStream] = useState<{ url: string; referer?: string } | null>(null)
  /** 选集排列：列表（显示每集标题）/ 宫格（原来的排列），记住上次选择 */
  const [epView, setEpView] = useState<'list' | 'grid'>(() => {
    try {
      return localStorage.getItem('smx.epView') === 'grid' ? 'grid' : 'list'
    } catch {
      return 'list'
    }
  })
  const toggleEpView = (): void => {
    setEpView((v) => {
      const next = v === 'list' ? 'grid' : 'list'
      try {
        localStorage.setItem('smx.epView', next)
      } catch {
        /* 存不了就只影响下次默认 */
      }
      return next
    })
  }
  /** 右侧下载抽屉：不跳页，播放器原地继续放 */
  const [dlOpen, setDlOpen] = useState(false)
  /** 点「下载」先弹的选集确认窗 */
  const [dlPick, setDlPick] = useState(false)
  const [tab, setTab] = useState<'ep' | 'src'>('ep')
  const [dmPanel, setDmPanel] = useState(false)
  const [dmTab, setDmTab] = useState<'look' | 'play'>('look')
  /** 片名对不上时的手动搜索弹窗 */
  const [dmFind, setDmFind] = useState(false)
  const [findKw, setFindKw] = useState('')
  const [findHits, setFindHits] = useState<DanmakuHit[] | null>(null)
  const [findBusy, setFindBusy] = useState(false)
  const [findErr, setFindErr] = useState('')
  /** 画面出第一帧之前一直盖着「正在加载此片源」，别对着黑屏发呆 */
  const [started, setStarted] = useState(false)
  /** 起播等了多久（秒），超过几秒才显示出来让人有底 */
  const [waited, setWaited] = useState(0)
  /** 画面贴底后顶部黑带的高度（px）；null = 没开或算不出来 */
  const [dmBand, setDmBand] = useState<number | null>(null)
  /** 右键「下移」按钮弹出的那个小菜单（屏幕坐标），null = 收着 */
  const [shiftMenu, setShiftMenu] = useState<{ x: number; y: number } | null>(null)
  /** 站点健康度账本：换源时按它排序，界面上打「成功率 / 首帧」 */
  const [health, setHealth] = useState<SiteHealthMap>({})
  /** 起播浮层备选源的实时可播性探测结果：可播的排前面 */
  const [quickProbes, setQuickProbes] = useState<
    Record<string, { status: 'probing' | 'ok' | 'bad'; reason?: string }>
  >({})
  const quickProbeTried = useRef<Set<string>>(new Set())
  const quickProbeNav = useRef('')
  const othersStreamRef = useRef('')

  /* 同名备选源分批到达：不等全部站点搜完，先到先铺进换源列表 */
  useEffect(() => {
    const off = window.api.onOthersChunk((streamId, list) => {
      if (streamId && streamId === othersStreamRef.current && Array.isArray(list)) {
        setOthers(list)
      }
    })
    return () => {
      off()
      othersStreamRef.current = ''
    }
  }, [])

  /** 起播看门狗：12 秒没画面就换源 */
  const watchdogRef = useRef(0)
  const stageRef = useRef<HTMLDivElement>(null)
  const artRef = useRef<Artplayer | null>(null)
  /** 独立黑条模式下已经给窗口加高了多少（0 = 没加），退出播放页要还回去 */
  const padRef = useRef(0)
  /** 最大化/全屏时窗口长不了，这一次就别再反复试 */
  const padSkipRef = useRef(false)
  /** 窗口恢复成普通状态后要重跑一次布局，把这次没加成的那块补上 */
  const applyRef = useRef<() => void>(() => {})
  /** 加高落地那一刻的窗口高；人自己拖过窗口就跟它差开，说明垫的这块没了 */
  const padStampRef = useRef(0)
  /** 人拖过窗口之后别再自动长高，否则就是跟人抢尺寸 */
  const manualRef = useRef(false)
  const lastSaveRef = useRef(0)
  /** 记一次播放结果后立刻要知道最新账本，不等 React 重渲染 */
  const healthRef = useRef<SiteHealthMap>({})
  healthRef.current = health
  /** 播放器事件回调里读设置，别依赖闭包里的旧值 */
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  /** 播放页手势里拿当前片名，避免大 effect 闭包里拿到旧标题 */
  const titleKeyRef = useRef('')
  /** 画面亮度 / 显示器亮度 / 音量手势正在操作的分区，松手清空 */
  const [zoneHint, setZoneHint] = useState<null | {
    kind: 'video' | 'hw' | 'volume'
  }>(null)
  /** 显示器硬件亮度现状：supported=true 调系统，false 时左侧硬件分区回退为画面亮度 */
  const hwBrightRef = useRef<{ supported: boolean; value: number }>({ supported: false, value: 100 })
  /** 画面滤镜亮度 0~100，和硬件亮度分开保存 */
  const videoBrightRef = useRef<number>(100)

  useEffect(() => {
    let alive = true
    let savedVideo = 100
    try {
      const raw = localStorage.getItem('smx.brightness.video') ?? localStorage.getItem('smx.brightness')
      const parsed = Number(raw ?? 100)
      if (Number.isFinite(parsed)) savedVideo = Math.min(BRIGHT_MAX, Math.max(0, Math.round(parsed)))
    } catch {
      /* ignore */
    }
    videoBrightRef.current = savedVideo
    applyVideoDim(artRef.current?.video, savedVideo)
    window.api.display
      .brightness()
      .then((st) => {
        if (!alive) return
        hwBrightRef.current = {
          supported: Boolean(st.supported),
          value: Math.min(BRIGHT_MAX, Math.max(0, Math.round(st.value)))
        }
      })
      .catch(() => {
        /* 读不到硬件亮度时保留默认 100，手势内硬件分区会自动回退画面亮度 */
      })
    return () => {
      alive = false
    }
  }, [])

  /* 播放界面默认开启弹幕：从别的页面进来时如果上次关过，只在这里校准一次；
     播放过程中用户手动关掉不会被反复打开。 */
  useEffect(() => {
    if (settingsRef.current.danmaku !== true) updateSettings({ danmaku: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* 缓冲档位是模块级变量，hlsLoader 在建 Hls 时读它；设置一变也同步到当前正在播的 Hls 实例 */
  useEffect(() => {
    const sec = settings.bufSec ?? 30
    HLS_BUF = sec
    const hls = (art as unknown as { __hls?: Hls } | null)?.__hls
    if (hls) {
      try {
        hls.config.maxBufferLength = sec
        hls.config.maxMaxBufferLength = Math.max(sec * 2, 60)
      } catch {
        /* 播放器销毁中，忽略 */
      }
    }
  }, [settings.bufSec, art])

  /** 记一次站点成败；顺带把账本刷进 state，抽屉里的读数跟着变 */
  const recordHealth = useCallback((id: string, ok: boolean, ms = 0): void => {
    if (!id) return
    window.api.stats
      .hit(id, ok, ms)
      .then((m) => setHealth(m ?? {}))
      .catch(() => {
        /* 记账失败不影响播放 */
      })
  }, [])

  useEffect(() => {
    let alive = true
    window.api.stats
      .get()
      .then((m) => {
        if (alive) setHealth(m ?? {})
      })
      .catch(() => {
        /* 第一次用还没有账本，正常的 */
      })
    return () => {
      alive = false
    }
  }, [])

  /** 换源抽屉、起播浮层、「换个更快的源」都按健康度排：又快又稳的站排前面 */
  const rankedOthers = useMemo(() => rankByHealth(others, health), [others, health])

  const detail = payload?.detail ?? null
  titleKeyRef.current = detail?.name ?? nameFromUrl ?? ''
  const lines = detail?.lines ?? []
  const currentLine = lines[lineIndex]
  const episode = currentLine?.episodes[epIndex]
  const prev = epIndex > 0 ? epIndex - 1 : -1
  const next = currentLine && epIndex < currentLine.episodes.length - 1 ? epIndex + 1 : -1
  const shiftOn = Boolean(settings.danmakuShift)
  /** 底栏弹幕按钮左侧的小字：有数据报条数，加载中提示，没弹幕/没源也明确说明 */
  const dmText = !detail?.name || !episode?.name
    ? ''
    : !dm
      ? '弹幕加载中…'
      : dm.ok
        ? dm.count > 0
          ? `本片共 ${dm.count} 条弹幕`
          : '本片无弹幕源'
        : '本片无弹幕源'

  /** 下载：抽屉里勾了哪几集（下标），以及加进队列后的一句提示 */
  const [dlSel, setDlSel] = useState<number[]>([])
  const [dlTip, setDlTip] = useState('')
  const dlTipTimer = useRef(0)

  const refererOf = useCallback((): string | undefined => {
    try {
      const api = payload?.siteApi ?? ''
      return api ? `${new URL(api).origin}/` : undefined
    } catch {
      return undefined
    }
  }, [payload?.siteApi])

  /** 底栏/下载控件的一句话提示，4 秒后自己消失 */
  const showDlTip = useCallback((text: string): void => {
    setDlTip(text)
    window.clearTimeout(dlTipTimer.current)
    dlTipTimer.current = window.setTimeout(() => setDlTip(''), 4200)
  }, [])

  /* 4K 超分：绑定当前 Artplayer 实例；切换档位复用同一个 WebGL 引擎和已编译的着色器 */
  const { busy: upscaleBusy } = useAnime4kUpscale(art, upscaleTier, showDlTip)

  /* 当前帧 AI 超分（Real-CUGAN / Real-ESRGAN）：暂停截帧 → 主进程推理 → 浮层预览 */
  const aiUpscale = useAiUpscale(art, showDlTip)

  const startDownload = useCallback(
    async (eps: { name: string; url: string }[]): Promise<void> => {
      const list = eps.filter((e) => e && e.url)
      if (!list.length) return
      try {
        const r = await window.api.dl.add({
          title: detail?.name ?? nameFromUrl ?? '未命名',
          year: detail?.year ?? '',
          referer: refererOf(),
          episodes: list
        })
        if (r?.added) {
          showDlTip(`已加入下载：${r.added} 集，去左边「下载」看进度`)
        } else {
          showDlTip('这一集已经在下载列表里了，不会重复下')
        }
      } catch (e) {
        showDlTip(`加下载失败：${String((e as Error).message ?? e)}`)
      }
    },
    [detail?.name, detail?.year, nameFromUrl, refererOf, showDlTip]
  )

  /** 换线路 / 换片就把勾选清掉，别带着上一部片的序号下错集 */
  useEffect(() => {
    setDlSel([])
  }, [siteId, vodId, lineIndex])

  /*
   * 画面贴底（给弹幕让位）。
   *
   * 16:9 的片子塞进方形或竖一点的窗口，本来上下各留一条黑边；开这个开关不动画面尺寸，
   * 只把它整体落到容器底部 —— 上下两条黑边合并成顶上一条带，弹幕只在这条带里跑，
   * 画面一帧都不裁。窗口本身就比片子还扁（本来没有黑边）时，才把画面等比缩一点，
   * 腾出同一条带。
   *
   * 另有一个开关（右键「下移」按钮里的勾）：底部要不要留一条独立黑条放进度条和按钮。
   * 默认不留，底栏完全透明，控件浮在画面下缘、静置跟着一起收。
   * 勾上才留：黑条实心黑、常驻可点，窗口往下临时加高这一条，画面尺寸不变。
   *
   * 分辨率每一集都可能不一样（16:9 剧、2.35:1 电影、4:3 老片、竖屏短剧），
   * 所以每次都从 video 的 videoWidth/videoHeight 现读，再用容器的实时宽高算 contain，
   * 不在任何地方缓存比例；loadedmetadata / resize / 进出全屏都重算一遍。
   */
  useEffect(() => {
    const a = art
    if (!a) return
    const box = stageRef.current?.querySelector<HTMLElement>('.art-video-player')
    const v = a.video as HTMLVideoElement | undefined
    if (!box || !v) return
    const on = Boolean(settings.danmakuShift)
    const dock = settings.dockBar === true
    padSkipRef.current = false
    manualRef.current = false

    const apply = (): void => {
      /* 独立黑条模式下先量出底栏实际高度：它的高度跟着字号和窗口宽度变，写死会差几像素。
         注意顺序——先把 mx-dockbar 挂上，底栏才会从「盖满全屏」收成一条，
         量到的是收好以后的高度；反过来的话第一次量到的是整屏高，视频区就被算成负数。 */
      document.body.classList.toggle('mx-dockbar', dock)
      /* 底栏现在是我们自己画的 .player-bar，量它的实高（进度条 + 按钮行 + 内边距）。
         注意它不是 .player-stage 的子节点（就挂在播放页那一层），得从 document 上找。 */
      const barEl = document.querySelector<HTMLElement>('.player-bar')
      const barH = dock ? Math.round(barEl?.getBoundingClientRect().height ?? 0) : 0
      /* 独立黑条这条高度不从画面里抠，而是把窗口往下长同样一块（最大化/全屏长不了，
         那就退回老做法：画面可用区让一条，反正画面也不会被控件压住）。
         量完 barH 先补窗口高度，等 resize 回来再落画面尺寸，这一帧先不动，
         免得先缩一下再弹回去。 */
      const wantPad = dockPad(dock, barH)
      /* 人把窗口拖矮了（比垫高落地时矮），说明垫的那 69px 已经不在：账本归零，别跟他抢尺寸。
         往大变（最大化、拖高）不算——最大化回来还是原来那个高度，账本得留着，不然关黑条时就缩不回去。 */
      if (padRef.current && padStampRef.current && window.innerHeight < padStampRef.current - 3) {
        padRef.current = 0
        manualRef.current = true
      }
      /* 收的时候 barH 本来就是 0，别用 barH>0 当门槛，否则缩不回去 */
      if (wantPad !== padRef.current && !padSkipRef.current && !manualRef.current && (!dock || barH > 0)) {
        const dy = wantPad - padRef.current
        const from = padRef.current
        padRef.current = wantPad
        void window.api.win.pad(dy).then((r) => {
          if (!r.ok) {
            padRef.current = from
            padSkipRef.current = true
          } else {
            padRef.current = from + r.dy
            padStampRef.current = window.innerHeight
          }
          apply()
        })
        return
      }
      /* 几何全交给 stageLayout 的纯函数算，这儿只负责把结果落到 DOM 上。
         用例在 scripts/test-stage.mjs 里钉着（npm run test:layout）。 */
      const stage = computeStage({
        w: box.clientWidth,
        h: box.clientHeight - barH,
        vw: v.videoWidth,
        vh: v.videoHeight,
        shift: on
      })
      if (!stage.sync) {
        // 元数据还没到 / 可用区是负的：这一帧先别动视频，等下一次 apply
        setDmBand(null)
        return
      }
      /* 画面缩放：最终把 video 放进一个明确的矩形里，统一由 CSS 变量控制位置和尺寸，
         兼容下移弹幕带、16:9/4:3 强制比例、填充、原始尺寸和裁剪。 */
      const zoom = settings.videoZoom ?? 'default'
      const areaW = box.clientWidth
      const areaH = stage.videoH
      const topBase = stage.band ?? 0
      let left = 0
      let top = topBase
      let vwBox = areaW
      let vhBox = areaH
      let fit: 'contain' | 'fill' | 'cover' = 'contain'
      if (zoom === 'fill') {
        fit = 'fill'
      } else if (zoom === 'crop') {
        fit = 'cover'
      } else if (zoom === 'original' && v.videoWidth > 0 && v.videoHeight > 0) {
        vwBox = v.videoWidth
        vhBox = v.videoHeight
        left = (areaW - vwBox) / 2
        top = topBase + (areaH - vhBox) / 2
        fit = 'fill'
      }
      box.classList.add('mx-geom')
      if (stage.band != null) box.classList.add('mx-shift')
      else box.classList.remove('mx-shift')
      box.style.setProperty('--mx-band', stage.band != null ? `${stage.band}px` : '0px')
      box.style.setProperty('--mx-video-top', `${top}px`)
      box.style.setProperty('--mx-video-left', `${left}px`)
      box.style.setProperty('--mx-video-w', `${vwBox}px`)
      box.style.setProperty('--mx-video-h', `${vhBox}px`)
      box.style.setProperty('--mx-video-fit', fit)
      v.style.transform = ''
      setDmBand(stage.band)
    }

    apply()
    applyRef.current = apply
    a.on('video:loadedmetadata', apply)
    a.on('resize', apply)
    /* 同一个 Artplayer 实例切集时，元数据要重新读一次；全屏进出容器尺寸也会跳 */
    const vv = a.video as HTMLVideoElement | undefined
    vv?.addEventListener('loadedmetadata', apply)
    a.on('fullscreen', apply)
    a.on('webFullscreen', apply)
    return () => {
      a.off('video:loadedmetadata', apply)
      a.off('resize', apply)
      a.off('fullscreen', apply)
      a.off('webFullscreen', apply)
      vv?.removeEventListener('loadedmetadata', apply)
    }
  }, [art, settings.danmakuShift, settings.dockBar, settings.videoZoom])

  /* 原生全屏只渲染 playerRoot 子树：全屏时把弹层 portal 进去，窗口模式保持原 DOM 不动 */
  useEffect(() => {
    if (!art) {
      setIsFullscreen(false)
      return
    }
    const sync = (state?: boolean): void => {
      setIsFullscreen(
        typeof state === 'boolean'
          ? state
          : Boolean((art as unknown as { fullscreen?: boolean }).fullscreen)
      )
    }
    sync()
    art.on('fullscreen', sync)
    return () => {
      art.off('fullscreen', sync)
    }
  }, [art])

  /* 退出播放页把加高的那块还回去，不然窗口就永久高了一截 */
  useEffect(
    () => () => {
      const pad = padRef.current
      padRef.current = 0
      if (pad) void window.api.win.pad(-pad)
    },
    []
  )

  /* 最大化/全屏时补不上那块，退回普通窗口以后重算一遍，该补的补上。
     延迟一下再动：正好在最大化的动画中间改尺寸，窗口和画面会对不上账。 */
  useEffect(() => {
    let t = 0
    const off = window.api.win.onState((s) => {
      if (s.maximized || s.fullScreen) return
      window.clearTimeout(t)
      t = window.setTimeout(() => {
        padSkipRef.current = false
        applyRef.current()
      }, 320)
    })
    return () => {
      window.clearTimeout(t)
      off()
    }
  }, [])

  /*
   * 鼠标停一会儿就只留画面：上边（返回键、剧集名、置顶/最小化/最大化/关闭）和下边
   * （播放、下一集、弹幕、设置这些）必须同一帧一起走，所以两边的计时都收在这儿一份。
   * 鼠标压在控制条或顶栏上就不收，免得正要按的那一下没了。
   */
  useEffect(() => {
    let timer = 0
    let lastX = -1
    let lastY = -1
    const IDLE = 2800
    const overUi = (): boolean => {
      if (lastX < 0) return false
      const el = document.elementFromPoint(lastX, lastY)
      /* 只有真的压在能点的东西上才不收：按钮、进度条、顶栏、各种弹窗。
         以前写的是整个 .art-bottom（连它上面那层渐变空白也算），画面贴底之后
         控制条正好盖在画面下缘，鼠标停在画面下部就会被当成「还在操作」而不收。 */
      return Boolean(
        el?.closest(
          '.pb-btn, .pb-prog, .player-top, .win-bar, .rate-menu, .rate-item, .upscale-menu, .dmx-panel, .drawer, .ctx-menu, .ai-up-overlay'
        )
      )
    }
    const hide = (): void => {
      /* 倍速菜单是挂底栏里的子节点，底栏一淡出菜单就跟着看不见、也点不动了。
         菜单开着就当还在操作，别收。 */
      if (document.querySelector('.player-bar.is-menu-open')) {
        timer = window.setTimeout(hide, 800)
        return
      }
      /* 下载抽屉开着也别收底栏：收下去之后下载进度块就点不到了，
         想再点一下把抽屉收回会像「点了没反应」。 */
      if (document.querySelector('.dlp-panel')) {
        timer = window.setTimeout(hide, 800)
        return
      }
      if (overUi()) {
        timer = window.setTimeout(hide, 800)
        return
      }
      document.body.classList.add('mx-idle')
      /* 控制条一收，右键「下移」留下的那个小菜单就没根了：按钮都看不见了，菜单还杵在画面上。
         黑条模式下底栏常驻、按钮不会消失，菜单就留着，点空白处才收。 */
      if (!document.body.classList.contains('mx-dockbar')) setShiftMenu(null)
    }
    const wake = (e?: MouseEvent): void => {
      if (e && e.clientX >= 0) {
        lastX = e.clientX
        lastY = e.clientY
      }
      document.body.classList.remove('mx-idle')
      window.clearTimeout(timer)
      timer = window.setTimeout(hide, IDLE)
    }
    /* 指针离开窗口以后收不到 mousemove，最后一次的位置会一直留在 lastX/lastY 上；
       要是那一下正好压在控制条上，就会判成「鼠标还在 UI 上」，控制条永远不收。
       离开时把位置清掉，按「不在 UI 上」处理。 */
    const leave = (): void => {
      lastX = -1
      lastY = -1
      wake()
    }
    wake()
    const onMove = (e: Event): void => wake(e as MouseEvent)
    const onAny = (): void => wake()
    window.addEventListener('mousemove', onMove)
    window.addEventListener('pointerdown', onAny)
    window.addEventListener('wheel', onAny, { passive: true })
    window.addEventListener('keydown', onAny)
    document.addEventListener('mouseleave', leave)
    // 暂停/继续都会重新计时：暂停时先亮 2.8 秒，之后照样收，别一直压在画面上
    document.addEventListener('play', onAny, true)
    document.addEventListener('pause', onAny, true)
    return () => {
      window.clearTimeout(timer)
      document.body.classList.remove('mx-idle')
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('pointerdown', onAny)
      window.removeEventListener('wheel', onAny)
      window.removeEventListener('keydown', onAny)
      document.removeEventListener('mouseleave', leave)
      document.removeEventListener('play', onAny, true)
      document.removeEventListener('pause', onAny, true)
    }
  }, [])

  // 这次的进度记录（同一站点/影片/线路/集）
  const saved = useMemo(() => {
    for (const g of history) {
      const hit = g.items.find(
        (i) => i.siteId === siteId && i.vodId === vodId && i.lineIndex === lineIndex && i.epIndex === epIndex
      )
      if (hit) return hit
    }
    return null
  }, [history, siteId, vodId, lineIndex, epIndex])

  /* ---------------- 自动换源 ----------------
   * 片源挂着不动是最难受的体验：进来先黑屏、等半天、再手动点重试、再手动去「换片源」。
   * 这里改成播不了就自己往后找：本机已经知道哪些站有这部片（others），
   * 逐个试过去，全部试完才把错误摆到脸上。
   */
  const triedRef = useRef<Set<string>>(new Set())
  const swapLock = useRef(false)
  /** 换源前记下播到第几秒，新源接着播 */
  const carryRef = useRef(0)
  const swapMeta = useRef({
    others: [] as Vod[],
    siteId,
    vodId,
    lineIndex,
    epIndex,
    name: '',
    navigate,
    state: navState
  })
  swapMeta.current = {
    others,
    siteId,
    vodId,
    lineIndex,
    epIndex,
    name: detail?.name ?? saved?.name ?? nameFromUrl,
    navigate,
    state: navState
  }

  const tryAutoSwap = async (reason: string): Promise<boolean> => {
    if (swapLock.current) return false
    const m = swapMeta.current
    swapLock.current = true
    triedRef.current.add(m.siteId)
    // 走到换源这一步，说明这个站这次没播成：记一笔失败，下次排后面
    recordHealth(m.siteId, false)
    try {
      carryRef.current = Math.floor(artRef.current?.currentTime ?? 0)
      let list = m.others
      // 详情都没拿到（站整个挂了）时 others 是空的，这里拿历史里的片名现查一遍
      if (!list.length && m.name) {
        try {
          list = await window.api.others(m.siteId, m.vodId, m.name)
        } catch {
          list = []
        }
      }
      /* 候选源按健康度排：先试又快又稳的，别按订阅里的先后顺序盲试 */
      const cand = rankByHealth(list, healthRef.current).find((o) => !triedRef.current.has(o.siteId))
      if (!cand) return false
      triedRef.current.add(cand.siteId)
      setError('')
      setSwapNote(`${reason}，正在自动切到「${cand.siteName || cand.siteId}」`)
      const q = m.name ? `?n=${encodeURIComponent(m.name)}` : ''
      m.navigate(
        `/play/${encodeURIComponent(cand.siteId)}/${encodeURIComponent(cand.vodId)}/${m.lineIndex}/${m.epIndex}${q}`,
        { replace: true, state: m.state }
      )
      return true
    } catch {
      return false
    } finally {
      swapLock.current = false
    }
  }

  /* 取详情 + 同名片源 */
  useEffect(() => {
    let alive = true
    setPayload(null)
    setOthers([])
    setDm(null)
    setError('')
    // 主进程那边有 8 秒超时，这里再兜一层：万一 IPC 卡住，页面也别一直转圈
    const guard = new Promise<never>((_, reject) => {
      window.setTimeout(() => reject(new Error('片源久久没响应，换个片源试试')), 12000)
    })
    Promise.race([window.api.play(siteId, vodId), guard])
      .then((p) => {
        if (!alive) return
        setPayload(p)
        if (p.error) {
          void tryAutoSwap(p.error).then((swapped) => {
            if (!swapped && alive) setError(p.error ?? '片源没响应')
          })
        }
        if (p.detail?.name) {
          const streamId = `others-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
          othersStreamRef.current = streamId
          void window.api
            .others(siteId, vodId, p.detail.name, streamId)
            .then((list) => {
              if (alive && othersStreamRef.current === streamId) setOthers(list)
            })
        }
      })
      .catch((e: Error) => {
        if (!alive) return
        const msg = e.message || '片源没响应'
        void tryAutoSwap(msg).then((swapped) => {
          if (!swapped && alive) setError(msg)
        })
      })
    return () => {
      alive = false
    }
  }, [siteId, vodId, retryTick])

  /* 换片源过来时集数可能对不上（对面只有 12 集），越界就落到最后一集 */
  useEffect(() => {
    if (!detail) return
    if (lineIndex >= lines.length) {
      navigate(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/0/0`, {
        replace: true,
        state: navState
      })
      return
    }
    const n = currentLine?.episodes.length ?? 0
    if (n && epIndex >= n) {
      navigate(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/${lineIndex}/${n - 1}`, {
        replace: true,
        state: navState
      })
    }
  }, [detail, lines.length, lineIndex, currentLine, epIndex, navState, navigate, siteId, vodId])

  /* 弹幕：跟着片名 + 集数去本机弹幕库找 */
  useEffect(() => {
    const name = detail?.name
    const epLabel = episode?.name
    if (!name || !epLabel) return
    let alive = true
    let timer = 0
    let tries = 0
    setDm(null)

    /**
     * 刚开软件那一会儿弹幕服务还在起，第一次请求经常落空；
     * 落空就退几秒重来，最多 3 轮，别让新装机的人一进来就以为没弹幕。
     */
    const pull = (): void => {
      window.api
        .danmaku(name, epLabel, epIndex, settings.danmakuMerge !== false, dmOnlyDandan)
        .then((r) => {
          if (!alive) return
          if (r.ok) {
            setDm(r)
            return
          }
          if (tries < 3) {
            tries += 1
            timer = window.setTimeout(pull, 3000 * tries)
            return
          }
          setDm(r)
          // 开着弹幕却啥也没拿到时给一句人话，别让人以为是软件坏了
          if (dmOn) {
            setHint(`没取到弹幕：${r.error ?? '弹幕库里没这部'}`)
            window.setTimeout(() => setHint(''), 5000)
          }
        })
        .catch((e: Error) => {
          if (!alive) return
          if (tries < 3) {
            tries += 1
            timer = window.setTimeout(pull, 3000 * tries)
            return
          }
          setDm({ ok: false, count: 0, comments: [], error: e.message || '弹幕服务没响应' })
          if (dmOn) {
            setHint(`没取到弹幕：${e.message || '弹幕服务没响应'}`)
            window.setTimeout(() => setHint(''), 5000)
          }
        })
    }

    pull()
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
    // dmOn 只是给提示用的，不参与请求，别因为开关弹幕就重新拉一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.name, episode?.name, epIndex, dmOnlyDandan])

  /* 切集之后把滚动位置拉回顶部并收起抽屉 */
  useEffect(() => {
    setDrawer(false)
    document.body.classList.add('cinema')
    return () => document.body.classList.remove('cinema')
  }, [lineIndex, epIndex])

  /*
   * 播放态：这页里窗口最小尺寸放开到浮窗大小，可以拖成右下角那种小窗；
   * 一离开（返回键 / Esc / 换片）就还原成进来之前的尺寸。
   */
  useEffect(() => {
    void window.api.win.play(true)
    return () => {
      void window.api.win.play(false)
    }
  }, [])

  /* 下移右键菜单开着的时候把按钮的悬停气泡摁掉：
     菜单就在按钮上方，气泡会从菜单底下探出来半截，看着像两坨东西叠着。 */
  useEffect(() => {
    document.body.classList.toggle('mx-menu', shiftMenu !== null)
    return () => document.body.classList.remove('mx-menu')
  }, [shiftMenu])

  /* Esc：逐层收掉浮层——AI 超分（下载/推理中则取消）、下载确认、手动找弹幕、
     下移菜单、下载抽屉、弹幕设置、选集抽屉、底栏浮菜单；全都收完才退回上一页 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (aiUpscale.state) {
        aiUpscale.close()
        return
      }
      if (document.fullscreenElement) return
      if (dlPick) {
        setDlPick(false)
        return
      }
      if (dmFind) {
        setDmFind(false)
        return
      }
      if (shiftMenu) {
        setShiftMenu(null)
        return
      }
      if (dlOpen) {
        setDlOpen(false)
        return
      }
      if (dmPanel) {
        setDmPanel(false)
        return
      }
      if (drawer) {
        setDrawer(false)
        return
      }
      /* 倍速 / 4K / 片头片尾跳过这些小菜单由 PlayerBar 自己收，别穿透去退出播放页 */
      if (document.querySelector('.player-bar.is-menu-open, .player-bar .rate-menu')) return
      navigate(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [aiUpscale.state, aiUpscale.close, dlPick, dmFind, shiftMenu, dlOpen, dmPanel, drawer, navigate])

  /* 点空白处收掉弹幕设置 */
  useEffect(() => {
    if (!dmPanel) return
    const onDown = (e: MouseEvent): void => {
      const el = e.target as HTMLElement
      if (el.closest('.dmx-panel') || el.closest('.art-control')) return
      setDmPanel(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [dmPanel])

  const goTo = useCallback(
    (li: number, ei: number): void => {
      navigate(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/${li}/${ei}`, {
        replace: true,
        state: navState
      })
    },
    [navState, navigate, siteId, vodId]
  )

  /** 点顶栏片名去影片详情页；从详情页点进来的直接退回去，不重复压一层历史 */
  const openDetail = useCallback(() => {
    const fromDetail = Boolean((navState as { fromDetail?: boolean } | null)?.fromDetail)
    const idx = Number((window.history.state as { idx?: number } | null)?.idx ?? 0)
    if (fromDetail && idx > 0) {
      navigate(-1)
      return
    }
    navigate(`/detail/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}`, {
      state: detail ?? undefined,
      replace: true
    })
  }, [detail, navState, navigate, siteId, vodId])

  /* ---------------- 系统媒体控制 ----------------
   * 开关在设置里，默认关。
   * 打开后：片名/封面/进度出现在 Windows 音量弹层和锁屏控件，耳机与键盘上的
   * 播放、暂停、上下曲、快退快进直接转到我们的播放器上。
   * 关掉时把 metadata 和按键全清空，系统那边立刻恢复成「没在放东西」。
   */
  useEffect(() => {
    const ms = navigator.mediaSession
    if (!ms) return
    const ACTIONS: MediaSessionAction[] = [
      'play',
      'pause',
      'seekbackward',
      'seekforward',
      'seekto',
      'previoustrack',
      'nexttrack'
    ]
    const clear = (): void => {
      for (const a of ACTIONS) {
        try {
          ms.setActionHandler(a, null)
        } catch {
          /* 这个动作不支持就算了 */
        }
      }
      ms.metadata = null
    }
    if (settings.mediaSession !== true) {
      clear()
      return clear
    }

    const title = `${detail?.name || nameFromUrl || '在线播放'}${
      episode?.name ? ` · ${episode.name}` : ''
    }`
    try {
      ms.metadata = new MediaMetadata({
        title,
        artist: `MovieSMX · ${detail?.siteName ?? '在线播放'}`,
        album: episode?.name ?? '',
        artwork: detail?.pic ? [{ src: detail.pic, sizes: '512x512', type: 'image/jpeg' }] : []
      })
    } catch {
      /* 没有 MediaMetadata 就只接管按键 */
    }

    const seek = (delta: number): void => {
      const v = artRef.current?.video
      if (!v) return
      const dur = Number.isFinite(v.duration) ? v.duration : 0
      const to = Math.min(Math.max(0, v.currentTime + delta), dur || Infinity)
      v.currentTime = to
    }
    const set = (a: MediaSessionAction, fn: MediaSessionActionHandler): void => {
      try {
        ms.setActionHandler(a, fn)
      } catch {
        /* ignore */
      }
    }
    set('play', () => artRef.current?.play())
    set('pause', () => artRef.current?.pause())
    set('seekbackward', (d) => seek(-(d.seekOffset ?? 10)))
    set('seekforward', (d) => seek(d.seekOffset ?? 10))
    set('seekto', (d) => {
      const v = artRef.current?.video
      if (!v || typeof d.seekTime !== 'number') return
      v.currentTime = d.seekTime
    })
    set('previoustrack', () => {
      if (prev >= 0) goTo(lineIndex, prev)
    })
    set('nexttrack', () => {
      if (next >= 0) goTo(lineIndex, next)
    })
    return clear
  }, [settings.mediaSession, detail?.name, detail?.siteName, detail?.pic, episode?.name, prev, next, lineIndex, goTo, nameFromUrl, art])

  /* ---------------- 托盘驻留（43） ----------------
   * 播到哪一集、是不是暂停着，都实时报给主进程：托盘 tooltip 能看到片名，
   * 右键菜单里能直接暂停 / 上一集 / 下一集，不用把窗口叫回前台。
   */
  const [trayPlaying, setTrayPlaying] = useState(false)

  useEffect(() => {
    const a = art
    if (!a) return
    const onPlay = (): void => setTrayPlaying(true)
    const onPause = (): void => setTrayPlaying(false)
    a.on('video:play', onPlay)
    a.on('video:pause', onPause)
    setTrayPlaying(!a.video.paused)
    return () => {
      a.off('video:play', onPlay)
      a.off('video:pause', onPause)
    }
  }, [art])

  useEffect(() => {
    const title = detail?.name ?? nameFromUrl ?? ''
    window.api.tray.media({ title, sub: episode?.name ?? '', playing: trayPlaying })
  }, [detail?.name, nameFromUrl, episode?.name, trayPlaying])

  // 离开播放页：托盘里那条「正在播放」要清掉，否则菜单还挂着上一部片
  useEffect(() => {
    return () => {
      window.api.tray.media({ title: '', playing: false })
    }
  }, [])

  useEffect(() => {
    return window.api.tray.onCommand((cmd) => {
      if (cmd === 'play') void artRef.current?.play()
      else if (cmd === 'pause') artRef.current?.pause()
      else if (cmd === 'next' && next >= 0) goTo(lineIndex, next)
      else if (cmd === 'prev' && prev >= 0) goTo(lineIndex, prev)
    })
  }, [next, prev, lineIndex, goTo])

  /* 打开「换片源」抽屉时拉一次最新账本：别拿几分钟前的旧数字给人看 */
  useEffect(() => {
    if (!drawer || tab !== 'src') return
    let alive = true
    window.api.stats
      .get()
      .then((m) => {
        if (alive) setHealth(m ?? {})
      })
      .catch(() => {
        /* ignore */
      })
    return () => {
      alive = false
    }
  }, [drawer, tab])

  /* 起播计时：只是给浮层写一句「已等 N 秒」，画面一出来就归零 */
  useEffect(() => {
    setWaited(0)
    if (started || error || !episode) return
    const t = window.setInterval(() => setWaited((n) => n + 1), 1000)
    return () => window.clearInterval(t)
  }, [started, error, episode?.url])

  /*
   * 起播浮层上的备选源：同站别的线路 + 别的站点。
   * 先列出来（先探测前几个的来源），探测结果回来后可播的排前面。
   */
  const quickCandidates = ((): {
    key: string
    name: string
    sub: string
    go: () => void
    probeSiteId: string
    probeVodId: string
    probeLine: number
  }[] => {
    const arr: {
      key: string
      name: string
      sub: string
      go: () => void
      probeSiteId: string
      probeVodId: string
      probeLine: number
    }[] = []
    lines.forEach((l, i) => {
      if (i === lineIndex || !l.episodes.length) return
      const ei = Math.min(epIndex, Math.max(0, l.episodes.length - 1))
      arr.push({
        key: `l${i}`,
        name: lineLabel(l.name, i),
        sub: `同一站点 · 第 ${ei + 1} 集`,
        go: () => goTo(i, ei),
        probeSiteId: siteId,
        probeVodId: vodId,
        probeLine: i
      })
    })
    const nm = detail?.name || nameFromUrl
    rankedOthers.forEach((o) => {
      arr.push({
        key: `s${o.siteId}`,
        name: o.siteName || o.siteId,
        sub: healthLabel(health[o.siteId]) || o.remarks || '换这个站点',
        go: () =>
          navigate(
            `/play/${encodeURIComponent(o.siteId)}/${encodeURIComponent(o.vodId)}/0/${epIndex}${
              nm ? `?n=${encodeURIComponent(nm)}` : ''
            }`,
            { replace: true, state: navState }
          ),
        probeSiteId: o.siteId,
        probeVodId: o.vodId,
        probeLine: 0
      })
    })
    return arr.slice(0, 8)
  })()
  const quickCandKey = quickCandidates
    .map((c) => `${c.key}@${c.probeSiteId}|${c.probeVodId}|${c.probeLine}`)
    .join(',')


  /* 接着上次的进度播：历史是异步来的，等它到了再 seek */
  const seekedRef = useRef(false)
  useEffect(() => {
    seekedRef.current = false
  }, [siteId, vodId, lineIndex, epIndex])

  useEffect(() => {
    if (!art || seekedRef.current) return
    // 有历史就用历史进度；刚换过源没有历史，就接着上一个源播到的位置
    const pos = saved?.position || carryRef.current
    if (!pos || pos <= 5) return
    const trySeek = (): boolean => {
      const d = art.video.duration
      if (!Number.isFinite(d) || d <= 0) return false
      if (pos >= d - 15) return true // 已经看到尾巴了，从头放
      art.currentTime = pos
      seekedRef.current = true
      carryRef.current = 0
      setHint(`已从 ${fmtTime(pos)} 继续播放`)
      window.setTimeout(() => setHint(''), 4000)
      return true
    }
    if (trySeek()) return
    const onMeta = (): void => {
      if (trySeek()) art.off('video:loadedmetadata', onMeta)
    }
    art.on('video:loadedmetadata', onMeta)
    const timer = window.setTimeout(onMeta, 3000)
    return () => {
      art.off('video:loadedmetadata', onMeta)
      window.clearTimeout(timer)
    }
  }, [art, saved])

  /* 起播放器 */
  useEffect(() => {
    if (!episode || !stageRef.current) return
    const stage = stageRef.current
    let alive = true
    let art: Artplayer | null = null
    /** 慢源宽限只给一次，别一直等下去 */
    let watchdogGrace = false
    setError('')
    setHint('')
    setSwapNote('')
    setStarted(false)
    /** 从「进这一集」到「出第一帧」花了多久，记进站点健康度 */
    const t0 = Date.now()
    let okLogged = false
    const logOk = (): void => {
      if (okLogged) return
      okLogged = true
      recordHealth(siteId, true, Date.now() - t0)
    }

    /*
     * 「真的在放了」的判断：有画面、进度在走。
     * 慢源经常这样——看门狗 12 秒先判了死刑（或者分片报了错），可再过一两秒它自己就好了，
     * 画面明明白白在放，底下却挂着一条红字「这个源加载不出画面」，看着就像软件坏了。
     * 所以每次确认在放，都把报错收掉；反过来，真要报错前也先看一眼是不是已经在放了。
     */
    const playingNow = (): boolean => {
      const v = art?.video
      // 只认「有画面 + 播过半秒」，不要求正在播：用户按下暂停时也不该把真报错留着
      return Boolean(v && v.readyState >= 2 && v.currentTime > 0.5 && v.videoWidth > 0)
    }
    const clearFail = (): void => {
      if (!playingNow()) return
      setError((prev) => (prev ? '' : prev))
      setHint('')
      setSwapNote('')
    }

    /* 系统媒体中心那边的进度条：只有「系统媒体控制」开了才写，否则一层多余 IPC 都不做 */
    const pushPosition = (): void => {
      if (settingsRef.current.mediaSession !== true) return
      const v = art?.video
      const ms = navigator.mediaSession
      if (!v || !ms) return
      if (!Number.isFinite(v.duration) || v.duration <= 0) return
      try {
        ms.setPositionState({
          duration: v.duration,
          playbackRate: v.playbackRate > 0 ? v.playbackRate : 1,
          position: Math.min(Math.max(0, v.currentTime), v.duration)
        })
      } catch {
        /* 个别版本对边界值挑剔，写不进去就算了，播放不受影响 */
      }
    }

    const referer = (() => {
      const api = payload?.siteApi ?? ''
      try {
        return api ? `${new URL(api).origin}/` : undefined
      } catch {
        return undefined
      }
    })()

    const save = (force = false): void => {
      if (!art) return
      const { currentTime, duration } = art.video
      // 元数据还没来、或者还停在第 0 秒，别把之前的进度覆盖成 0
      if (!Number.isFinite(currentTime) || !Number.isFinite(duration) || duration <= 0) return
      if (currentTime < 1) return
      const now = Date.now()
      if (!force && now - lastSaveRef.current < 5000) return
      lastSaveRef.current = now
      const histItem = {
        siteId,
        siteName: detail?.siteName ?? '',
        vodId,
        name: detail?.name ?? '',
        pic: detail?.pic ?? '',
        year: detail?.year ?? '',
        area: detail?.area ?? '',
        typeName: detail?.typeName ?? '',
        lineIndex,
        epIndex,
        epName: episode.name,
        position: Math.floor(currentTime),
        duration: Number.isFinite(duration) ? Math.floor(duration) : 0,
        updatedAt: now
      }
      // 隐藏订阅只在隐私空间里出现：播放进度只记进隐私历史，不能漏到外面的「继续观看」
      const hiddenOnly =
        subs.some((s) => s.hidden && s.sites?.some((x) => x.id === siteId)) &&
        !subs.some((s) => !s.hidden && s.enabled && s.sites?.some((x) => x.id === siteId && x.enabled))
      if (!hiddenOnly) void recordHistory(histItem)
      // 隐私空间解锁时额外存一份独立历史；没解锁主进程会直接忽略
      void window.api.privacy.record(histItem).catch(() => undefined)
    }

    const mount = (url: string): void => {
      const isHls = /\.m3u8(\?|$)/i.test(url)
      /* 关掉 Artplayer 自带的右键菜单（静态开关，没有对应的 option）。
         它监听在播放器根节点上，右键从底栏按钮冒上来时会被它先接住，弹出
         「播放速度 / 画面比例」那张 z-120 的菜单，把底栏自己的右键菜单
         （下移按钮的黑条开关、弹幕按钮的弹幕设置）压在下面 —— 看起来就是右键没反应。
         这两样我们自己的面板里都有，不要它这一份。 */
      Artplayer.CONTEXTMENU = false
      art = new Artplayer({
        container: stage,
        url,
        ...(isHls
          ? {
              type: 'm3u8' as const,
              customType: {
                m3u8: hlsLoader(referer, (reason) => {
                  if (playingNow()) return
                  void tryAutoSwap(reason).then((swapped) => {
                    if (!swapped && alive && !playingNow()) setError(reason)
                  })
                })
              }
            }
          : {}),
        autoplay: true,
        volume: Number(localStorage.getItem('smx.volume') ?? 0.8) || 0.8,
        pip: false,
        fullscreen: true,
        fullscreenWeb: false,
        /* 不要 Artplayer 的设置面板：里面只有播放速度和画面比例，速度我们自己做了个倍速菜单，
           画面比例用不上（画面按 contain 自适应，还有下移的几何要管） */
        setting: false,
        hotkey: true,
        playbackRate: true,
        aspectRatio: true,
        miniProgressBar: true,
        theme: '#3b82f6',
        lang: 'zh-CN',
        moreVideoAttr: referer ? { crossOrigin: 'anonymous' } : {}
      })
      artRef.current = art
      setArt(art)
      setStream({ url, referer })
      applyVideoDim(art.video, videoBrightRef.current)


      art.on('video:timeupdate', () => save())
      art.on('video:pause', () => save(true))
      art.on('video:error', () => {
        // 已经在放了就别报错：HLS 掉一两片会自己补上，这时候弹红字纯属吓人
        if (playingNow()) return
        const reason = mediaErrorReason(art?.video)
        void tryAutoSwap(reason).then((swapped) => {
          if (!swapped && alive && !playingNow()) setError(reason)
        })
      })
      art.on('volumeChange', () => {
        try {
          localStorage.setItem('smx.volume', String(art?.volume ?? 0.8))
        } catch {
          /* ignore */
        }
      })
      art.on('video:ended', () => {
        save(true)
        if (autoNext && next >= 0) {
          setHint('本集播完，2 秒后自动下一集')
          window.setTimeout(() => {
            if (alive) goTo(lineIndex, next)
          }, 2000)
        }
      })

      /*
       * 最难处理的一种「卡」不是报错，是一直转圈：
       * 地址解析出来了、播放器也挂上了，但读不出数据，界面就永远停在加载动画上。
       * 给它 12 秒，还没有一帧画面就换下一个源。
       *
       * 但「慢」和「死」要分开：metadata 已经读到（readyState ≥ 1）说明地址是活的，
       * 只是分片慢，这时候再宽限一轮，否则会把能播的源一个个换掉，永远起不来。
       */
      const stopWatchdog = (): void => {
        if (watchdogRef.current) {
          window.clearTimeout(watchdogRef.current)
          watchdogRef.current = 0
        }
      }
      const armWatchdog = (): void => {
        stopWatchdog()
        watchdogRef.current = window.setTimeout(() => {
          watchdogRef.current = 0
          const v = art?.video
          if (!v || v.readyState >= 3 || v.currentTime > 0.5) return
          if (!watchdogGrace && v.readyState >= 1) {
            watchdogGrace = true
            armWatchdog()
            return
          }
          void tryAutoSwap('片源一直转圈出不来画面').then((swapped) => {
            if (!swapped && alive && !playingNow()) setError('这个源一直加载不出画面，换个片源试试')
          })
        }, 12000)
      }
      /*
       * Artplayer 的转圈经常赖着不走：HLS 流常停在 readyState 2，
       * 它就一直认为还在加载，画面明明已经在放了，中间还挂个圈。
       * 播起来就在根元素上打个标记，CSS 里把那个圈压掉；暂停再放开。
       */
      const markPlaying = (): void => {
        stage.querySelector('.art-video-player')?.classList.add('mx-playing')
      }
      const unmarkPlaying = (): void => {
        stage.querySelector('.art-video-player')?.classList.remove('mx-playing')
      }

      art.on('video:playing', () => {
        watchdogGrace = false
        stopWatchdog()
        markPlaying()
        setStarted(true)
        clearFail()
        logOk()
      })
      art.on('video:timeupdate', () => {
        stopWatchdog()
        markPlaying()
        setStarted(true)
        clearFail()
        logOk()
        pushPosition()
      })
      // 有画面了就直接上屏，不用等 playing 事件（有的源第一帧来了不给事件）
      art.on('video:canplay', () => {
        stopWatchdog()
        if ((art?.video.readyState ?? 0) >= 3) {
          setStarted(true)
          clearFail()
          logOk()
        }
      })
      art.on('video:pause', unmarkPlaying)
      armWatchdog()

      /*
       * 播放画面手势：
       * 1) 长按约 350ms 进「长按加速」：左右移动线性调速（0.1× ~ 5×），松手回原速；
       * 2) 按下后直接上下拖：左半屏再一分为二，最左 1/4 调显示器亮度，中间 1/4 调画面亮度，右半边调音量；
       * 3) 两种手势共用画面下方那颗胶囊提示，拖动时额外显示当前分区的浅框，松手消失。
       * 提示胶囊和分区框由 JSX 里 portal 进 .art-video-player，全屏时才不会被顶层挡在外面。
       * 松手后的 click 一定要吞掉：Artplayer 区域是「点一下暂停/播放」，
       * 不吞就变成「手势结束 → 直接暂停」。
       */
      const RATE_MIN = 0.1
      const RATE_MAX = 5
      let holdTimer = 0
      let holding = false
      let restoreRate = 1
      let holdFromX = 0
      let lastHoldRate = 0
      let holdDir: 'up' | 'down' | 'none' = 'none'
      /** 刚刚结束一次手势：紧接着的那个 click 是尾巴，得拦掉 */
      let swallowClick = false
      let startX = 0
      let startY = 0
      /** 只有按下画面后才允许手势响应 pointermove，不然光标随便一晃就会触发调亮度/音量 */
      let pressed = false
      let adjusting: null | 'video' | 'hw' | 'volume' = null
      let adjustStartVal = 0
      let adjustSpan = 400
      let adjustPct = 0
      let lastAppliedPct = -1
      let adjustDir: 'up' | 'down' | 'none' = 'none'

      const adjustLabel = (kind: 'video' | 'hw' | 'volume'): string =>
        kind === 'hw' ? '显示器亮度' : kind === 'video' ? '画面亮度' : '音量'

      const putRate = (raw: number, initial = false): void => {
        const v = art?.video
        if (!v) return
        const rate = Math.min(RATE_MAX, Math.max(RATE_MIN, Math.round(raw * 10) / 10))
        if (initial) {
          holdDir = 'none'
        } else if (rate > lastHoldRate + 0.001) {
          holdDir = 'up'
        } else if (rate < lastHoldRate - 0.001) {
          holdDir = 'down'
        }
        lastHoldRate = rate
        v.playbackRate = rate
        const text =
          holdDir === 'up'
            ? '加速 →'
            : holdDir === 'down'
              ? '← 减速'
              : initial
                ? '长按加速中 · 左右移动调速'
                : rate >= RATE_MAX
                  ? '已达最高倍速'
                  : rate <= RATE_MIN
                    ? '已达最低倍速'
                    : '左右移动调速'
        setHoldPill({ value: `${rate.toFixed(1)}×`, text, dir: holdDir })
      }

      const putAdjust = (kind: 'video' | 'hw' | 'volume', raw: number): void => {
        const pct = Math.min(100, Math.max(0, raw))
        if (pct > adjustPct + 0.2) adjustDir = 'up'
        else if (pct < adjustPct - 0.2) adjustDir = 'down'
        adjustPct = pct
        const rounded = Math.round(pct)
        if (rounded !== lastAppliedPct) {
          lastAppliedPct = rounded
          if (kind === 'hw') {
            hwBrightRef.current.value = rounded
            void window.api.display.setBrightness(rounded).catch(() => undefined)
          } else if (kind === 'video') {
            videoBrightRef.current = rounded
            applyVideoDim(art?.video, rounded)
            try {
              localStorage.setItem('smx.brightness.video', String(rounded))
              localStorage.removeItem('smx.brightness')
            } catch {
              /* ignore */
            }
          } else {
            const nv = rounded / 100
            if (art) {
              art.volume = nv
              if (nv > 0 && art.muted) art.muted = false
            }
            try {
              localStorage.setItem('smx.volume', String(nv))
            } catch {
              /* ignore */
            }
            rememberTitleVolume(titleKeyRef.current, nv)
          }
        }
        setHoldPill({
          value: `${rounded}%`,
          text: adjustLabel(kind),
          dir: adjustDir
        })
      }

      const startHold = (e: PointerEvent): void => {
        if (e.button !== 0) return
        const t = e.target as HTMLElement | null
        if (t?.closest('.pb-btn, .pb-prog, .player-bar, .player-top, .win-bar, .drawer, .ctx-menu')) return
        const v = art?.video
        if (!v) return
        pressed = true
        startX = e.clientX
        startY = e.clientY
        holdFromX = e.clientX
        window.clearTimeout(holdTimer)
        holdTimer = window.setTimeout(() => {
          if (adjusting || holding) return
          const cur = art?.video
          // 暂停着的时候长按加速没有意义（也没有画面在动）
          if (!cur || cur.paused) return
          holding = true
          restoreRate = cur.playbackRate || 1
          lastHoldRate = 0
          holdDir = 'none'
          putRate(settingsRef.current.holdRate ?? 2, true)
        }, 350)
      }

      const initAdjust = (e: PointerEvent): void => {
        const rect = stage.getBoundingClientRect()
        adjustSpan = Math.max(260, Math.min(520, rect.height * 0.45))
        if (adjusting === 'hw') {
          adjustStartVal = hwBrightRef.current.value
        } else if (adjusting === 'video') {
          adjustStartVal = videoBrightRef.current
        } else {
          const v = art?.video
          const curVol = v ? (art?.muted ? 0 : v.volume) : 0.8
          adjustStartVal = Math.round(Math.min(1, Math.max(0, curVol)) * 100)
        }
        adjustPct = adjustStartVal
        lastAppliedPct = Math.round(adjustStartVal)
        adjustDir = 'none'
        if (adjusting) {
          putAdjust(adjusting, adjustStartVal + ((startY - e.clientY) / adjustSpan) * 100)
        }
      }

      const moveHold = (e: PointerEvent): void => {
        if (!pressed && !holding && !adjusting) return
        if (adjusting) {
          const delta = ((startY - e.clientY) / adjustSpan) * 100
          putAdjust(adjusting, adjustStartVal + delta)
          return
        }
        if (holding) {
          // 每 120px 差 1 倍速：从 2× 往右 360px 到 5×，往左 230px 到 0.1×
          putRate((settingsRef.current.holdRate ?? 2) + (e.clientX - holdFromX) / 120)
          return
        }
        const dx = e.clientX - startX
        const dy = e.clientY - startY
        // 还没到长按时间：明显是上下拖，就按按下位置分三个区域调画面亮度/显示器亮度/音量
        if (Math.abs(dy) >= 8 && Math.abs(dy) > Math.abs(dx) * 1.15) {
          window.clearTimeout(holdTimer)
          const rect = stage.getBoundingClientRect()
          const ratio = (startX - rect.left) / Math.max(1, rect.width)
          if (ratio < 0.25) {
            // 本机没有硬件调光时，最左这条也退回画面亮度，避免拖了没反应
            adjusting = hwBrightRef.current.supported ? 'hw' : 'video'
          } else if (ratio < 0.5) {
            adjusting = 'video'
          } else {
            adjusting = 'volume'
          }
          setZoneHint({ kind: adjusting })
          initAdjust(e)
        }
      }

      const endHold = (): void => {
        window.clearTimeout(holdTimer)
        pressed = false
        const wasHolding = holding
        const wasAdjusting = adjusting
        if (!wasHolding && !wasAdjusting) return
        holding = false
        adjusting = null
        swallowClick = true
        if (wasHolding) {
          const v = art?.video
          if (v) v.playbackRate = restoreRate
        }
        setHoldPill(null)
        setZoneHint(null)
        // 松手后的 click 一般几十毫秒内就到，留一点余量再放开
        window.setTimeout(() => {
          swallowClick = false
        }, 300)
      }

      /** 捕获阶段把长按尾巴的那个 click 拦掉，别让它冒到 Artplayer 的「点击暂停」上 */
      const clickGuard = (e: MouseEvent): void => {
        if (!swallowClick) return
        e.stopPropagation()
        e.preventDefault()
      }

      stage.addEventListener('pointerdown', startHold)
      window.addEventListener('pointermove', moveHold)
      window.addEventListener('pointerup', endHold)
      window.addEventListener('pointercancel', endHold)
      window.addEventListener('blur', endHold)
      stage.addEventListener('click', clickGuard, true)
      art.on('destroy', () => {
        stage.removeEventListener('pointerdown', startHold)
        window.removeEventListener('pointermove', moveHold)
        window.removeEventListener('pointerup', endHold)
        window.removeEventListener('pointercancel', endHold)
        window.removeEventListener('blur', endHold)
        stage.removeEventListener('click', clickGuard, true)
        setHoldPill(null)
        setZoneHint(null)
      })
    }

    /* 起播前预检（设置里可开）：先探一下地址通不通，不通直接换源，省得干等转圈 */
    const probe = async (url: string): Promise<{ ok: boolean; reason?: string }> => {
      try {
        const ctl = new AbortController()
        const timer = window.setTimeout(() => ctl.abort(), 6000)
        const res = await fetch(url, { method: 'GET', signal: ctl.signal, cache: 'no-store' })
        window.clearTimeout(timer)
        if (res.ok || res.status === 206) return { ok: true }
        if (res.status === 403) return { ok: false, reason: '地址预检失败（HTTP 403，CDN 拒绝访问）' }
        if (res.status === 404 || res.status === 410) return { ok: false, reason: `地址预检失败（HTTP ${res.status}，播放地址已失效）` }
        return { ok: false, reason: `地址预检失败（HTTP ${res.status}）` }
      } catch (err) {
        const name = (err as Error)?.name ?? ''
        return { ok: false, reason: /abort/i.test(name) ? '地址预检超时（6 秒没响应）' : '地址预检失败（网络不可达）' }
      }
    }

    const mountChecked = (url: string): void => {
      if (settingsRef.current.preverify !== true || !/^https?:/i.test(url)) {
        mount(url)
        return
      }
      void probe(url).then((r) => {
        if (!alive) return
        if (r.ok) {
          mount(url)
          return
        }
        const reason = r.reason ?? '地址预检不通'
        void tryAutoSwap(reason).then((swapped) => {
          if (!swapped && alive) setError(reason)
        })
      })
    }

    window.api
      .resolve(episode.url, referer)
      .then((r) => {
        if (!alive) return
        if (r.ok && r.url) mountChecked(r.url)
        else {
          const msg = r.error ?? '这个地址没能解析出可播地址'
          void tryAutoSwap(msg).then((swapped) => {
            if (!swapped && alive) setError(msg)
          })
        }
      })
      .catch((err: Error) => {
        if (!alive) return
        void tryAutoSwap(err.message || '播放地址解析失败').then((swapped) => {
          if (!swapped && alive) setError(err.message)
        })
      })

    return () => {
      alive = false
      if (watchdogRef.current) {
        window.clearTimeout(watchdogRef.current)
        watchdogRef.current = 0
      }
      save(true)
      artRef.current = null
      setArt(null)
      setStream(null)
      if (art) {
        try {
          art.destroy()
        } catch {
          /* 已经销毁过 */
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episode?.url])

  /*
   * 还在等详情（从继续观看点进来就是这条路）也照样是播放页的样子，
   * 只在中间摆一张小卡片；不再整页丢一句「正在准备播放…」。
   */
  const preparing = !started && !error && (!payload || Boolean(episode))

  /* 起播浮层备选源实时探测：可播的排前面，不可播的沉底 */
  useEffect(() => {
    if (!preparing || !quickCandidates.length) return
    const navKey = `${siteId}|${vodId}|${lineIndex}|${epIndex}`
    if (quickProbeNav.current !== navKey) {
      quickProbeNav.current = navKey
      quickProbeTried.current = new Set()
      setQuickProbes({})
    }
    const todo = quickCandidates.filter((c) => !quickProbeTried.current.has(c.key))
    if (!todo.length) return
    let alive = true
    const done = new Set<string>()
    todo.forEach((c) => quickProbeTried.current.add(c.key))
    setQuickProbes((prev) => {
      const next = { ...prev }
      for (const c of todo) if (!next[c.key]) next[c.key] = { status: 'probing' }
      return next
    })
    const queue = [...todo]
    const worker = async (): Promise<void> => {
      while (alive) {
        const item = queue.shift()
        if (!item) return
        let res: { ok: boolean; reason?: string }
        try {
          res = await window.api.probeLine(item.probeSiteId, item.probeVodId, item.probeLine)
        } catch (e) {
          res = { ok: false, reason: String((e as Error)?.message || '检测失败') }
        }
        if (!alive) return
        done.add(item.key)
        setQuickProbes((prev) => ({
          ...prev,
          [item.key]: { status: res.ok ? 'ok' : 'bad', reason: res.reason }
        }))
      }
    }
    for (let i = 0; i < 3; i++) void worker()
    return () => {
      alive = false
      for (const c of todo) if (!done.has(c.key)) quickProbeTried.current.delete(c.key)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preparing, quickCandKey, siteId, vodId, lineIndex, epIndex])

  const quickSources = [...quickCandidates]
    .map((c, i) => {
      const st = quickProbes[c.key]?.status
      const rank = st === 'ok' ? 0 : st === 'bad' ? 2 : 1
      return { c, i, rank }
    })
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .slice(0, 5)
    .map((x) => x.c)
  const loadTitle = swapNote || (payload ? '正在加载此片源…' : '正在准备播放…')
  const loadSub = [
    detail?.siteName,
    episode?.name,
    !payload ? nameFromUrl : '',
    waited >= 3 ? `已等 ${waited} 秒` : ''
  ]
    .filter(Boolean)
    .join(' · ')

  /* 手动搜弹幕：先按名字搜候选，用户挑一个就直接用它的弹幕，并把选择记住 */
  const doFind = useCallback(async (): Promise<void> => {
    const kw = findKw.trim()
    if (!kw) return
    setFindBusy(true)
    setFindErr('')
    setFindHits(null)
    try {
      setFindHits(await window.api.danmakuSearch(kw, dmOnlyDandan))
    } catch (e) {
      setFindErr(`搜索失败：${(e as Error).message}`)
    } finally {
      setFindBusy(false)
    }
  }, [findKw, dmOnlyDandan])

  const doPick = useCallback(
    async (hit: DanmakuHit): Promise<void> => {
      setFindBusy(true)
      setFindErr('')
      try {
        const r = await window.api.danmakuPick(
          hit.animeId,
          detail?.name ?? '',
          hit.animeTitle,
          episode?.name ?? '正片',
          epIndex,
          dmOnlyDandan
        )
        if (r.ok) {
          setDm(r)
          setDmFind(false)
          setHint(`已换成「${hit.animeTitle}」的弹幕，共 ${r.count} 条，以后这部片自动用它`)
          window.setTimeout(() => setHint(''), 4500)
        } else {
          setFindErr(r.error ?? '这个条目没取到弹幕')
        }
      } catch (e) {
        setFindErr(`取弹幕失败：${(e as Error).message}`)
      } finally {
        setFindBusy(false)
      }
    },
    [detail?.name, episode?.name, epIndex, dmOnlyDandan]
  )

  /* 撤销手动指定，回到按片名自动匹配 */
  const doForget = useCallback(async (): Promise<void> => {
    const name = detail?.name ?? ''
    if (!name) return
    setFindBusy(true)
    try {
      await window.api.danmakuForget(name)
      const r = await window.api.danmaku(
        name,
        episode?.name ?? '正片',
        epIndex,
        settings.danmakuMerge !== false,
        dmOnlyDandan
      )
      if (r.ok) {
        setDm(r)
        setHint(`已恢复自动匹配，当前 ${r.count} 条弹幕`)
      } else {
        // 自动匹配这步没结果就别把屏幕上现有的弹幕一起清掉，看着像点坏了
        setHint('已恢复自动匹配，但这部片没匹配到弹幕')
      }
      window.setTimeout(() => setHint(''), 4000)
    } finally {
      setFindBusy(false)
    }
  }, [detail?.name, episode?.name, epIndex, settings.danmakuMerge, dmOnlyDandan])

  const playerRoot = art
    ? ((art as unknown as { template?: { $player?: HTMLElement | null } }).template?.$player ?? null)
    : null
  const overlayHost = isFullscreen && playerRoot ? playerRoot : null
  /** 全屏时原生 fullscreen 只渲染 playerRoot，弹层不 portal 进去就会整块消失 */
  const inOverlay = (node: ReactNode): ReactNode =>
    overlayHost ? createPortal(node, overlayHost) : node

  return (
    <div className="player-page">
      <div className="player-stage" ref={stageRef} />

      {/*
       * 起播浮层：解析完地址、播放器挂上了，但还没出画面的那几秒原来是纯黑的。
       * 盖一张小卡片说清楚在等哪个源、等了几秒，顺手把别的线路/站点摆出来。
       */}
      {preparing ? (
        <div className="stage-load">
          <div className="sl-card">
            <div className="sl-head">
              <span className="sl-spin" />
              <div className="sl-text">
                <div className="sl-title">{loadTitle}</div>
                <div className="sl-sub">{loadSub}</div>
              </div>
            </div>
            {quickSources.length ? (
              <>
                <div className="sl-label">不想等就换一个：</div>
                <div className="sl-list">
                  {quickSources.map((q, qi) => {
                    const p = quickProbes[q.key]
                    const st = p?.status ?? 'probing'
                    const statusText =
                      st === 'ok' ? '可播' : st === 'bad' ? `不可播${p?.reason ? `：${p.reason}` : ''}` : '检测中…'
                    const sub = st === 'ok' ? `可播 · ${q.sub}` : st === 'bad' ? '不可播' : q.sub
                    return (
                      <button
                        type="button"
                        key={`${qi}-${q.key}-${q.probeSiteId}-${q.probeVodId}-${q.probeLine}`}
                        className={`sl-item is-${st}`}
                        onClick={q.go}
                        title={statusText}
                      >
                        <span className="sl-item-name">
                          <span className={`line-dot ${st}`} />
                          {q.name}
                        </span>
                        <span className="sl-item-sub">{sub}</span>
                      </button>
                    )
                  })}
                </div>
              </>
            ) : null}
            {payload ? <div className="sl-foot">太久没画面会自动换源，不用退出去重新找片</div> : null}
          </div>
        </div>
      ) : null}
      <Danmaku
        art={art}
        items={dm?.comments ?? []}
        enabled={dmOn && Boolean(dm?.ok)}
        opacity={settings.danmakuOpacity ?? 0.85}
        area={settings.danmakuArea ?? 0.2}
        fontSize={settings.danmakuFontSize ?? 25}
        lineGap={settings.danmakuLineGap ?? 1.6}
        speed={settings.danmakuSpeed ?? 150}
        noOverlap={settings.danmakuNoOverlap ?? true}
        band={dmBand}
      />

      {/* 整条自研底栏：进度条 + 播放键 + 音量 + 时间 + 那几个自研按钮 */}
      <PlayerBar
        art={art}
        dock={settings.dockBar === true}
        shift={shiftOn}
        dmOn={dmOn}
        dmText={dmText}
        prev={prev}
        next={next}
        epOpen={drawer}
        onPrev={() => prev >= 0 && goTo(lineIndex, prev)}
        onNext={() => next >= 0 && goTo(lineIndex, next)}
        onToggleDm={() => updateSettings({ danmaku: !dmOn })}
        onOpenDmSet={() => setDmPanel((v) => !v)}
        onToggleShift={() => updateSettings({ danmakuShift: !shiftOn })}
        onShiftContext={(e) => {
          /* 菜单摆在这一排按钮的上面，别压住进度条和按钮：
             压着的话，静置收起时菜单先消失，被它盖住的按钮会露一下再淡掉，
             看着就像控制条往外弹了一下。 */
          const rowTop = e.currentTarget.parentElement?.getBoundingClientRect().top
          const y = rowTop ? Math.min(e.clientY, Math.round(rowTop) - 6) : e.clientY
          setShiftMenu({ x: e.clientX, y })
        }}
        onOpenEp={() => setDrawer((v) => !v)}
        onDownload={() => setDlPick(true)}
        dlTitle={detail?.name ?? nameFromUrl ?? ''}
        dlEp={episode?.name ?? ''}
        onOpenDl={() => setDlOpen((v) => !v)}
        onNotice={showDlTip}
        upscale={upscaleTier}
        upscaleBusy={upscaleBusy}
        onUpscale={(tier) => updateSettings({ upscale: tier })}
        onAiUpscale={(model) => void aiUpscale.run(model)}
        aiUpscaleBusy={aiUpscale.busy}
        zoom={settings.videoZoom ?? 'default'}
        onZoom={(mode) => updateSettings({ videoZoom: mode })}
        decodeMode={settings.decodeMode ?? 'hard'}
        onDecodeMode={(mode) => updateSettings({ decodeMode: mode })}
        bufSec={settings.bufSec ?? 30}
        onBufSec={(sec) => updateSettings({ bufSec: sec })}
        titleKey={detail?.name ?? nameFromUrl ?? ''}
        previewUrl={stream?.url ?? ''}
        previewReferer={stream?.referer}
      />

      <div className="player-top">
        <button type="button" className="player-back" title="返回（Esc）" onClick={() => navigate(-1)}>
          <Icon name="left" size={20} />
        </button>
        <button type="button" className="player-title" title="查看影片详情" onClick={openDetail}>
          <span className="pt-name">{detail?.name ?? nameFromUrl ?? (error ? '加载失败' : '加载中')}</span>
          <span className="pt-sub">{episode?.name ?? ''}</span>
          <Icon name="chevron-right" size={14} className="pt-arrow" />
        </button>
      </div>

      {dlTip ? inOverlay(<div className="dl-tip">{dlTip}</div>) : null}

      {dmFind ? inOverlay(
        <div
          className="dms-mask"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDmFind(false)
          }}
        >
          <div className="dms-panel" role="dialog" aria-label="手动搜索弹幕">
            <div className="dms-head">
              <span>手动找弹幕</span>
              <button type="button" className="dms-x" onClick={() => setDmFind(false)} title="关闭">
                <Icon name="close" size={13} />
              </button>
            </div>
            <div className="dms-body">
              <div className="dms-tip">片名打错字、或者弹幕库里叫法不一样时，填个准确名字再搜一次。</div>
              <div className="dms-row">
                <input
                  className="dms-input"
                  value={findKw}
                  placeholder="片名，比如 超人：钢铁之躯"
                  onChange={(e) => setFindKw(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void doFind()
                  }}
                />
                <button
                  type="button"
                  className="btn btn-sm dms-go"
                  disabled={findBusy || !findKw.trim()}
                  onClick={() => void doFind()}
                >
                  {findBusy ? '搜索中…' : '搜索'}
                </button>
              </div>
              <div className="dms-ep">
                正在看：{detail?.name ?? ''}
                {episode?.name ? ` · ${episode.name}` : ''}
              </div>
              {dm?.picked ? (
                <div className="dms-picked">
                  <span>当前手动指定：{dm.picked}</span>
                  <button
                    type="button"
                    className="dms-clear"
                    disabled={findBusy}
                    onClick={() => void doForget()}
                  >
                    恢复自动匹配
                  </button>
                </div>
              ) : null}
              {findErr ? <div className="dms-err">{findErr}</div> : null}
              {findHits ? (
                findHits.length ? (
                  <div className="dms-list">
                    {findHits.map((h) => (
                      <button
                        type="button"
                        key={h.animeId}
                        className="dms-item"
                        disabled={findBusy}
                        onClick={() => void doPick(h)}
                      >
                        <span className="dms-item-name">{h.animeTitle}</span>
                        <span className="dms-item-sub">
                          {[h.typeDescription, h.episodeCount ? `${h.episodeCount} 集` : '', h.source]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="dms-empty">没搜到，换个写法再试（比如去掉副标题、只留主名）</div>
                )
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {dmPanel ? inOverlay(
        <div className="dmx-panel" role="dialog" aria-label="弹幕设置">
          <div className="dmx-head">
            <span>弹幕设置</span>
            <button type="button" className="dmx-close" onClick={() => setDmPanel(false)} title="关闭">
              <Icon name="close" size={13} />
            </button>
          </div>

          <div className="dmx-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              className={dmTab === 'look' ? 'on' : ''}
              aria-selected={dmTab === 'look'}
              onClick={() => setDmTab('look')}
            >
              外观
            </button>
            <button
              type="button"
              role="tab"
              className={dmTab === 'play' ? 'on' : ''}
              aria-selected={dmTab === 'play'}
              onClick={() => setDmTab('play')}
            >
              播放
            </button>
          </div>

          {dmTab === 'look' ? (
            <>
              <div className="dmx-label">显示效果</div>
              <DmxSlider
                label="字体大小"
                value={settings.danmakuFontSize ?? 25}
                min={16}
                max={40}
                unit="px"
                onChange={(v) => updateSettings({ danmakuFontSize: v })}
              />
              <DmxSlider
                label="不透明度"
                value={Math.round((settings.danmakuOpacity ?? 0.85) * 100)}
                min={20}
                max={100}
                step={5}
                unit="%"
                onChange={(v) => updateSettings({ danmakuOpacity: v / 100 })}
              />
              <DmxSlider
                label="显示区域"
                value={dmAreaPct(settings.danmakuArea)}
                min={10}
                max={100}
                step={5}
                unit="%"
                onChange={(v) => updateSettings({ danmakuArea: v / 100 })}
              />
              {settings.danmakuShift ? (
                <div className="dmx-note">
                  已开「画面下移」，弹幕只跑在画面上方的黑带里，这条「显示区域」暂时不起作用
                </div>
              ) : null}
              <DmxSlider
                label="行间距"
                value={Number((settings.danmakuLineGap ?? 1.6).toFixed(1))}
                min={1.2}
                max={3}
                step={0.1}
                onChange={(v) => updateSettings({ danmakuLineGap: v })}
              />
            </>
          ) : (
            <>
              <div className="dmx-label">播放</div>
              <div className="dmx-card dmx-row">
                <span>显示弹幕</span>
                <button
                  type="button"
                  className={`toggle${dmOn ? ' on' : ''}`}
                  onClick={() => updateSettings({ danmaku: !dmOn })}
                  aria-pressed={dmOn}
                >
                  <span />
                </button>
              </div>
              <div className="dmx-card dmx-row">
                <span>
                  防止重叠
                  <i className="dmx-hint">没空位就等一等，不让字叠在一起</i>
                </span>
                <button
                  type="button"
                  className={`toggle${(settings.danmakuNoOverlap ?? true) ? ' on' : ''}`}
                  onClick={() =>
                    updateSettings({ danmakuNoOverlap: !(settings.danmakuNoOverlap ?? true) })
                  }
                  aria-pressed={settings.danmakuNoOverlap ?? true}
                >
                  <span />
                </button>
              </div>
              <div className="dmx-card dmx-row">
                <span>
                  少了自动补源
                  <i className="dmx-hint">本集弹幕少于 1500 条时，去别的平台补同集的弹幕</i>
                </span>
                <button
                  type="button"
                  className={`toggle${(settings.danmakuMerge ?? true) ? ' on' : ''}`}
                  onClick={() => updateSettings({ danmakuMerge: !(settings.danmakuMerge ?? true) })}
                  aria-pressed={settings.danmakuMerge ?? true}
                >
                  <span />
                </button>
              </div>
              <div className="dmx-card dmx-row">
                <span>
                  仅使用弹弹play
                  <i className="dmx-hint">
                    只用弹弹play匹配片名和分集，不走其他平台聚合；匹配更准，设置会保存
                  </i>
                </span>
                <button
                  type="button"
                  className={`toggle${dmOnlyDandan ? ' on' : ''}`}
                  onClick={() => updateSettings({ danmakuOnlyDandan: !dmOnlyDandan })}
                  aria-pressed={dmOnlyDandan}
                >
                  <span />
                </button>
              </div>
              <DmxSlider
                label="滚动速度"
                value={settings.danmakuSpeed ?? 150}
                min={60}
                max={300}
                step={10}
                onChange={(v) => updateSettings({ danmakuSpeed: v })}
              />
              <div className="dmx-foot">
                <div className="dmx-note">
                  {dm ? (
                    dm.ok ? (
                      <>
                        {`本集共有 ${dm.count} 条弹幕`}
                        <span className="dmx-src">{`（来源为 ${dmSrcText}）`}</span>
                      </>
                    ) : (
                      dm.error || '这一集没找到弹幕'
                    )
                  ) : dmOnlyDandan ? (
                    '正在从弹弹play匹配弹幕…'
                  ) : settings.danmakuMerge !== false ? (
                    '正在聚合多源弹幕…'
                  ) : (
                    '弹幕加载中…'
                  )}
                </div>
                <button
                  type="button"
                  className="dmx-find"
                  title={dm?.picked ? `当前手动匹配到「${dm.picked}」，点这里重新搜` : '片名对不上时手搜一次'}
                  onClick={() => {
                    setFindKw((v) => v || detail?.name || '')
                    setFindErr('')
                    setFindHits([])
                    setDmPanel(false)
                    setDmFind(true)
                  }}
                >
                  <Icon name="search" size={13} />
                  手动搜弹幕
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}

      {/*
       * 右键「下移」按钮弹出的小菜单：只有一项——画面下方要不要留一条独立黑条。
       * 外面盖一层全屏透明遮罩收点击，点别处就关。
       */}
      {shiftMenu ? inOverlay(
        <>
          <div className="shift-mask" onMouseDown={() => setShiftMenu(null)} />
          <div
            className="shift-menu"
            style={{
              left: Math.max(138, Math.min(shiftMenu.x, window.innerWidth - 138)),
              top: shiftMenu.y
            }}
          >
            <button
              type="button"
              className={`shift-item${settings.dockBar === true ? ' on' : ''}`}
              onClick={() => updateSettings({ dockBar: settings.dockBar !== true })}
            >
              <span className="shift-box">
                {settings.dockBar === true ? <Icon name="check" size={11} /> : null}
              </span>
              <span className="shift-txt">在画面下方留一条独立黑条</span>
            </button>
            <div className="shift-tip">
              {settings.dockBar === true
                ? '已留黑条：进度条和按钮住在里面，窗口往下多出一块，画面尺寸不变'
                : '默认不留：底栏完全透明，进度条和按钮浮在画面上，静置一起淡出'}
            </div>
          </div>
        </>
      ) : null}

      {hint ? inOverlay(<div className="player-hint">{hint}</div>) : null}
      {/* 拖动分区浅框：和提示胶囊一样挂进 .art-video-player，全屏时也在 */}
      {zoneHint && playerRoot
        ? createPortal(
            <div
              className={`zone-hint is-${zoneHint.kind}`}
              style={{
                left: `${zoneHint.kind === 'hw' ? 0 : zoneHint.kind === 'video' ? 25 : 50}%`,
                width: `${zoneHint.kind === 'volume' ? 50 : 25}%`
              }}
              aria-hidden="true"
            />,
            playerRoot
          )
        : null}
      {/* 提示胶囊挂进 .art-video-player：原生全屏只渲染全屏元素的子树，留在外面全屏会消失 */}
      {holdPill && playerRoot
        ? createPortal(
            <div
              className={`hold-rate-pill${holdPill.dir === 'up' ? ' is-up' : holdPill.dir === 'down' ? ' is-down' : ''}`}
              aria-live="polite"
            >
              <b>{holdPill.value}</b>
              <i>{holdPill.text}</i>
            </div>,
            playerRoot
          )
        : null}
      {error ? inOverlay(
        <div className="player-error">
          <span className="pe-row">
            <span>{error}</span>
            <button
              type="button"
              className="pe-retry"
              onClick={() => {
                // 手动重试等于把自动换源的次数重新算一遍
                triedRef.current.clear()
                setRetryTick((n) => n + 1)
              }}
            >
              重试
            </button>
            {rankedOthers.length ? (
              <button
                type="button"
                className="pe-retry"
                title={`按历史成功率挑一个最稳的：${rankedOthers[0].siteName || rankedOthers[0].siteId}`}
                onClick={() => {
                  const o = rankedOthers[0]
                  const nm = detail?.name || nameFromUrl
                  triedRef.current.clear()
                  navigate(
                    `/play/${encodeURIComponent(o.siteId)}/${encodeURIComponent(o.vodId)}/0/${epIndex}${
                      nm ? `?n=${encodeURIComponent(nm)}` : ''
                    }`,
                    { replace: true, state: navState }
                  )
                }}
              >
                换个更快的源
              </button>
            ) : null}
            {others.length > 1 ? (
              <button
                type="button"
                className="pe-retry"
                onClick={() => {
                  setTab('src')
                  setDrawer(true)
                }}
              >
                换片源
              </button>
            ) : null}
          </span>
          {triedRef.current.size > 1 ? (
            <span className="pe-note">已经自动试过 {triedRef.current.size} 个片源</span>
          ) : null}
        </div>
      ) : null}

      {dlOpen ? inOverlay(<DlDrawer onClose={() => setDlOpen(false)} onOpenPage={() => navigate('/downloads')} />) : null}

      {dlPick && currentLine?.episodes.length ? inOverlay(
        <DlPickDialog
          title={detail?.name ?? nameFromUrl ?? ''}
          episodes={currentLine.episodes}
          current={epIndex}
          onClose={() => setDlPick(false)}
          onConfirm={async (picked, dir) => {
            setDlPick(false)
            const cur = await window.api.dl.dir()
            if (dir && dir !== cur) await window.api.dl.setDir(dir)
            const all = currentLine.episodes
            void startDownload(
              picked.map((i) => all[i]).filter(Boolean).map((e) => ({ name: e.name, url: e.url }))
            )
          }}
        />
      ) : null}

      {inOverlay(<aside className={`drawer${drawer ? ' open' : ''}`}>
        <div className="drawer-head">
          <div className="drawer-tabs">
            <button
              type="button"
              className={tab === 'ep' ? 'on' : ''}
              onClick={() => setTab('ep')}
            >
              选集
            </button>
            <button
              type="button"
              className={tab === 'src' ? 'on' : ''}
              onClick={() => setTab('src')}
            >
              换片源
            </button>
          </div>
          {tab === 'ep' ? (
            <button
              type="button"
              className="ep-view-btn"
              onClick={toggleEpView}
              title={epView === 'list' ? '切换为宫格排列' : '切换为列表排列（显示每集标题）'}
              aria-label={epView === 'list' ? '切换为宫格排列' : '切换为列表排列'}
            >
              <Icon name={epView === 'list' ? 'grid' : 'list'} size={15} />
            </button>
          ) : null}
        </div>

        {tab === 'ep' ? (
          <div className="drawer-body">
            <div className="drawer-label">线路</div>
            <div className="chip-row">
              {lines.map((l, i) => (
                <button
                  type="button"
                  key={`${l.name}-${i}`}
                  className={`chip${i === lineIndex ? ' active' : ''}`}
                  onClick={() => goTo(i, 0)}
                >
                  {lineLabel(l.name, i)}
                </button>
              ))}
            </div>
            <div className="drawer-label">
              共 {currentLine?.episodes.length ?? 0} 集
              <span className="dl-pick">
                <button
                  type="button"
                  className="dl-mini"
                  onClick={() => {
                    const all = currentLine?.episodes ?? []
                    setDlSel(dlSel.length === all.length ? [] : all.map((_e, i) => i))
                  }}
                >
                  {dlSel.length && dlSel.length === (currentLine?.episodes.length ?? 0) ? '取消全选' : '全选'}
                </button>
                <button
                  type="button"
                  className="dl-mini is-main"
                  disabled={!dlSel.length}
                  onClick={() => {
                    const all = currentLine?.episodes ?? []
                    void startDownload(dlSel.map((i) => all[i]).filter(Boolean).map((e) => ({ name: e.name, url: e.url })))
                    setDlSel([])
                  }}
                >
                  下载选中{dlSel.length ? `(${dlSel.length})` : ''}
                </button>
              </span>
            </div>
            <div className={epView === 'list' ? 'episode-list' : 'episode-grid'}>
              {currentLine?.episodes.map((e, i) => {
                const ep = epView === 'list' ? splitEpisodeTitle(e.name) : null
                return (
                  <button
                    type="button"
                    key={`${e.url}-${i}`}
                    className={`episode${i === epIndex ? ' active' : ''}${dlSel.includes(i) ? ' is-picked' : ''}`}
                    title={e.name}
                    onClick={() => goTo(lineIndex, i)}
                    onContextMenu={(ev) => {
                      /* 右键直接勾选/取消，不下集 */
                      ev.preventDefault()
                      setDlSel((prev) => (prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i]))
                    }}
                  >
                    <i
                      className={`ep-chk${dlSel.includes(i) ? ' on' : ''}`}
                      role="checkbox"
                      aria-checked={dlSel.includes(i)}
                      onClick={(ev) => {
                        ev.stopPropagation()
                        setDlSel((prev) => (prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i]))
                      }}
                    />
                    {ep ? (
                      <>
                        <span className="episode-no">{ep.no}</span>
                        {ep.title ? <span className="episode-title">{ep.title}</span> : null}
                      </>
                    ) : (
                      e.name
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        ) : (
          <div className="drawer-body">
            <div className="drawer-label">同一部片 · {1 + others.length} 个站点</div>
            <div className="source-list">
              <div className="source-item active">
                <div>
                  <div className="source-name">{detail?.siteName}</div>
                  <div className="source-sub">当前正在播</div>
                </div>
                <Icon name="check" size={15} />
              </div>
              {rankedOthers.map((o) => {
                const badge = healthLabel(health[o.siteId])
                return (
                  <button
                    type="button"
                    className="source-item"
                    key={`${o.siteId}-${o.vodId}`}
                    onClick={() =>
                      navigate(
                        `/play/${encodeURIComponent(o.siteId)}/${encodeURIComponent(o.vodId)}/0/${epIndex}`,
                        { replace: true, state: navState }
                      )
                    }
                  >
                    <div>
                      <div className="source-name">
                        {o.siteName}
                        {badge ? <span className="source-badge">{badge}</span> : null}
                      </div>
                      <div className="source-sub">{o.remarks || '换这个站点播'}</div>
                    </div>
                    <Icon name="right" size={15} />
                  </button>
                )
              })}
            </div>
            <p className="muted fs-12" style={{ marginTop: 14 }}>
              换源会尽量停在同一集；每个站点的进度分开记，换过去播过的集数接着播。
            </p>
          </div>
        )}
      </aside>)}

      {drawer ? inOverlay(<div className="drawer-mask" onClick={() => setDrawer(false)} />) : null}

      {inOverlay(<AiUpscaleOverlay state={aiUpscale.state} onClose={aiUpscale.close} />)}
    </div>
  )
}

