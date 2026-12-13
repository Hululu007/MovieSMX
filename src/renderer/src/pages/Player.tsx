import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import Artplayer from 'artplayer'
import Hls from 'hls.js'
import type { DanmakuHit, DanmakuResult, DanmakuSourceStat, PlayPayload, Vod } from '@shared/types'
import { Icon } from '@/components/Icon'
import { Danmaku } from '@/components/Danmaku'
import { fmtTime, lineLabel } from '@/lib/format'
import { dmAreaPct } from '@/lib/danmaku'
import { recordHistory, updateSettings, useStore } from '@/store'

/** m3u8 走 hls.js，并带上 Referer（不少 CDN 会校验来源） */
function hlsLoader(referer?: string) {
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
      maxBufferLength: 30,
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
      art.notice.show = `播放出错：${data.details}`
    })

    art.on('destroy', () => hls.destroy())
  }
}

/** 控制条图标：和 Icon 组件同一套 24 网格线性风格，直接内联成字符串给 Artplayer */
const ICON_PATH = {
  left: '<path d="m14 5-7 7 7 7"/>',
  right: '<path d="m10 5 7 7-7 7"/>',
  /** 上一集：竖线 + 双左三角（skip back） */
  skipPrev: '<path d="M6 5v14"/><path d="M18 6.5 9.5 12l8.5 5.5z"/>',
  /** 下一集：右三角 + 竖线（skip next） */
  skipNext: '<path d="M18 5v14"/><path d="M6 6.5 14.5 12 6 17.5z"/>',
  layers: '<path d="m12 3 8 4.5-8 4.5-8-4.5z"/><path d="m4 12 8 4.5 8-4.5M4 16.5 12 21l8-4.5"/>',
  /**
   * 画面下移：顶上一条实线是画面让出来的那片黑带，底下压一块实心方片是画面。
   * 方块和横条同宽（都从 5.2 到 18.8），上下对齐成一条竖直的「画面」，
   * 一眼就是画面沉到底、上面空出一条。
   */
  shift:
    '<path d="M5.2 5.5h13.6" stroke-width="2.4"/><rect x="5.2" y="10.1" width="13.6" height="7.7" rx="1.7" fill="currentColor" stroke="none"/>'
} as const

function ctlHtml(icon: keyof typeof ICON_PATH, label: string, size = 15): string {
  const svg = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICON_PATH[icon]}</svg>`
  return `<span class="mx-ctl">${svg}<span class="mx-ctl-txt">${label}</span></span>`
}

/** 只有图标的按钮（上一集 / 下一集） */
function ctlIcon(icon: keyof typeof ICON_PATH): string {
  const svg = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON_PATH[icon]}</svg>`
  return `<span class="mx-ctl mx-ctl-ico">${svg}</span>`
}

/** 齿轮角标（设置按钮右下角）：实心齿轮，缩到 11px 也读得出是齿轮 */
const GEAR =
  'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z'
const DM_CHECK = '<path d="m5 12.5 4.5 4.5L19 7"/>'

/** 开关按钮右下角的小标记：只有开着才挂对勾，关着光板 */
function dmFlagSvg(): string {
  return `<svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="3.8" stroke-linecap="round" stroke-linejoin="round">${DM_CHECK}</svg>`
}

/**
 * 弹幕按钮：圆角方框里一个「弹」字，右下角压一枚小徽章——
 * 开关只在开启时挂对勾，设置挂齿轮（hover 会转）。
 */
function dmCtlHtml(kind: 'switch' | 'gear', on: boolean): string {
  const flag =
    kind === 'gear'
      ? `<em class="mx-dm-flag gear"><svg viewBox="0 0 24 24" width="12.5" height="12.5" fill="currentColor" stroke="none"><path d="${GEAR}"/></svg></em>`
      : `<em class="mx-dm-flag switch">${on ? dmFlagSvg() : ''}</em>`
  return `<span class="mx-ctl"><span class="mx-dm-ic${on && kind === 'switch' ? ' on' : ''}${
    kind === 'gear' ? ' gear' : ''
  }"><i>弹</i>${flag}</span></span>`
}

/** ctl.add 返回的是内层节点，按钮的开关态要挂在外层 .art-control 上，按名字取 */
function ctlEl(name: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.art-control-${name}`)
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
  /** 片名可以从 URL 带过来：源站整个挂了也有名字去别的站找 */
  const nameFromUrl = new URLSearchParams(useLocation().search).get('n') ?? ''

  const history = useStore((s) => s.history)
  const settings = useStore((s) => s.settings)
  const autoNext = settings.autoNext
  const dmOn = settings.danmaku

  const [payload, setPayload] = useState<PlayPayload | null>(null)
  const [others, setOthers] = useState<Vod[]>([])
  const [art, setArt] = useState<Artplayer | null>(null)
  const [dm, setDm] = useState<DanmakuResult | null>(null)
  /** 弹幕面板里那句「来源为 …」：合并多源时列出前三个 */
  const dmSrcs = (dm?.sources ?? []).filter((s) => s.key !== 'unknown' && s.count > 0)
  const dmSrcText = srcSummary(dmSrcs)
  const [error, setError] = useState('')
  const [retryTick, setRetryTick] = useState(0)
  const [hint, setHint] = useState('')
  /** 自动换源时给 loading 页一句人话，别让人对着黑屏猜 */
  const [swapNote, setSwapNote] = useState('')
  const [drawer, setDrawer] = useState(false)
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
  /** 注入到 Artplayer 控制条里的四个按钮 */
  const ctlRef = useRef<Record<string, HTMLElement | undefined>>({})

  const detail = payload?.detail ?? null
  const lines = detail?.lines ?? []
  const currentLine = lines[lineIndex]
  const episode = currentLine?.episodes[epIndex]
  const prev = epIndex > 0 ? epIndex - 1 : -1
  const next = currentLine && epIndex < currentLine.episodes.length - 1 ? epIndex + 1 : -1

  /** 按钮的回调要读最新状态，闭包存不住 */
  const live = useRef({ prev: -1, next: -1, dmOn, dm, drawer, shift: false })
  live.current = {
    prev,
    next,
    dmOn,
    dm,
    drawer,
    shift: Boolean(settings.danmakuShift)
  }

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
      stageRef.current
        ?.querySelector<HTMLElement>('.art-control-mxShift .mx-ctl')
        ?.classList.toggle('on', on)
      /* 独立黑条模式下先量出底栏实际高度：它的高度跟着字号和窗口宽度变，写死会差几像素。
         注意顺序——先把 mx-dockbar 挂上，底栏才会从「盖满全屏」收成一条，
         量到的是收好以后的高度；反过来的话第一次量到的是整屏高，视频区就被算成负数。 */
      document.body.classList.toggle('mx-dockbar', dock)
      const barEl = box.querySelector<HTMLElement>('.art-bottom')
      const barH = dock ? Math.round(barEl?.getBoundingClientRect().height ?? 0) : 0
      /* 独立黑条这条高度不从画面里抠，而是把窗口往下长同样一块（最大化/全屏长不了，
         那就退回老做法：画面可用区让一条，反正画面也不会被控件压住）。
         量完 barH 先补窗口高度，等 resize 回来再落画面尺寸，这一帧先不动，
         免得先缩一下再弹回去。 */
      const wantPad = dock ? barH : 0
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
      const W = box.clientWidth
      const H = box.clientHeight - barH
      const vw = v.videoWidth
      const vh = v.videoHeight

      if (!on) {
        v.style.height = H > 0 ? `${H}px` : ''
        v.style.transform = ''
        setDmBand(null)
        return
      }
      if (!vw || !vh) {
        setDmBand(null)
        return
      }
      if (H <= 0) {
        setDmBand(null)
        return
      }
      /** contain 之后画面在可用区里实际占的高度 */
      const nat = Math.round(vh * Math.min(W / vw, H / vh))
      const free = Math.max(0, H - nat)
      /** 弹幕带至少放得下三四行；最多不超过可用高两成，别把画面压太小 */
      const want = Math.max(96, Math.min(240, Math.round(H * 0.18)))
      const band = free >= want ? free : Math.min(want, Math.round(H * 0.32))
      v.style.height = `${H - band}px`
      v.style.transform = `translateY(${band}px)`
      setDmBand(band)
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
  }, [art, settings.danmakuShift, settings.dockBar])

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
          '.art-control, .art-progress, .player-top, .win-bar, .art-settings, .art-contextmenus, .dmx-panel, .drawer'
        )
      )
    }
    const hide = (): void => {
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
    navigate
  })
  swapMeta.current = {
    others,
    siteId,
    vodId,
    lineIndex,
    epIndex,
    name: detail?.name ?? saved?.name ?? nameFromUrl,
    navigate
  }

  const tryAutoSwap = async (reason: string): Promise<boolean> => {
    if (swapLock.current) return false
    const m = swapMeta.current
    swapLock.current = true
    triedRef.current.add(m.siteId)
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
      const cand = list.find((o) => !triedRef.current.has(o.siteId))
      if (!cand) return false
      triedRef.current.add(cand.siteId)
      setError('')
      setSwapNote(`${reason}，正在自动切到「${cand.siteName || cand.siteId}」`)
      const q = m.name ? `?n=${encodeURIComponent(m.name)}` : ''
      m.navigate(
        `/play/${encodeURIComponent(cand.siteId)}/${encodeURIComponent(cand.vodId)}/${m.lineIndex}/${m.epIndex}${q}`,
        { replace: true }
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
          void window.api.others(siteId, vodId, p.detail.name).then((list) => {
            if (alive) setOthers(list)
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
      navigate(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/0/0`, { replace: true })
      return
    }
    const n = currentLine?.episodes.length ?? 0
    if (n && epIndex >= n) {
      navigate(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/${lineIndex}/${n - 1}`, {
        replace: true
      })
    }
  }, [detail, lines.length, lineIndex, currentLine, epIndex, navigate, siteId, vodId])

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
        .danmaku(name, epLabel, epIndex, settings.danmakuMerge !== false)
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
  }, [detail?.name, episode?.name, epIndex])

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

  /* Esc：先收弹幕设置，再收抽屉，最后退回上一页 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (document.fullscreenElement) return
      if (dmPanel) {
        setDmPanel(false)
        return
      }
      if (drawer) {
        setDrawer(false)
        return
      }
      navigate(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dmPanel, drawer, navigate])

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
      navigate(
        `/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/${li}/${ei}`
      )
    },
    [navigate, siteId, vodId]
  )

  /* 起播计时：只是给浮层写一句「已等 N 秒」，画面一出来就归零 */
  useEffect(() => {
    setWaited(0)
    if (started || error || !episode) return
    const t = window.setInterval(() => setWaited((n) => n + 1), 1000)
    return () => window.clearInterval(t)
  }, [started, error, episode?.url])

  /*
   * 起播浮层上的备选源：同站别的线路 + 别的站点。
   * 用户不用退出去重新搜片，在这儿点一下就地换。
   */
  const quickSources = ((): { key: string; name: string; sub: string; go: () => void }[] => {
    const arr: { key: string; name: string; sub: string; go: () => void }[] = []
    lines.forEach((l, i) => {
      if (i === lineIndex || !l.episodes.length) return
      const ei = Math.min(epIndex, Math.max(0, l.episodes.length - 1))
      arr.push({
        key: `l${i}`,
        name: lineLabel(l.name, i),
        sub: `同一站点 · 第 ${ei + 1} 集`,
        go: () => goTo(i, ei)
      })
    })
    const nm = detail?.name || nameFromUrl
    others.forEach((o) => {
      arr.push({
        key: `s${o.siteId}`,
        name: o.siteName || o.siteId,
        sub: o.remarks || '换这个站点',
        go: () =>
          navigate(
            `/play/${encodeURIComponent(o.siteId)}/${encodeURIComponent(o.vodId)}/0/${epIndex}${
              nm ? `?n=${encodeURIComponent(nm)}` : ''
            }`,
            { replace: true }
          )
      })
    })
    return arr.slice(0, 5)
  })()

  /* 控制条上那行「本集共有 xxx 条弹幕（来源为 …）」，跟着数据刷新 */
  useEffect(() => {
    const host = ctlEl('mxDmCount')
    const span = host?.querySelector<HTMLElement>('.mx-dm-count')
    if (!span) return
    if (dm?.ok) {
      const srcs = (dm.sources ?? []).filter((s) => s.key !== 'unknown' && s.count > 0)
      const srcText = srcSummary(srcs)
      span.textContent = `本集共有 ${dm.count} 条弹幕（来源为 ${srcText}）`
      span.classList.remove('is-empty')
    } else {
      span.textContent = ''
      span.classList.add('is-empty')
    }
  }, [art, dm])

  /* 控制条按钮的开关态：首/末集变暗，选集开着时高亮，弹幕开关换角标 */
  useEffect(() => {
    const mark = (el: HTMLElement | null, on: boolean, off: boolean): void => {
      if (!el) return
      el.classList.toggle('mx-on', on)
      el.classList.toggle('mx-off', off)
    }
    mark(ctlEl('mxPrev'), false, prev < 0)
    mark(ctlEl('mxNext'), false, next < 0)
    mark(ctlEl('mxEp'), drawer, false)
    // 弹幕开关关掉时只变淡，不能变成不可点
    const dmHost = ctlEl('mxDm')
    dmHost?.classList.remove('mx-on', 'mx-off')
    dmHost?.classList.toggle('mx-dm-off', !dmOn)
    // 角标直接按 DOM 取：Artplayer 有时会重建控制条，ref 上那个节点会是旧的
    const dmIc = dmHost?.querySelector<HTMLElement>('.mx-dm-ic')
    dmIc?.classList.toggle('on', dmOn)
    const flag = dmIc?.querySelector<HTMLElement>('.mx-dm-flag')
    if (flag) flag.innerHTML = dmOn ? dmFlagSvg() : ''
    /*
     * 选集要站在「设置」右边：Artplayer 内置设置键的 index 比我们挂的都大，
     * 光调 index 挤不过去，干脆把它挪过去（控制条重建后这里会再校一次）。
     */
    const ep = ctlEl('mxEp')
    const st = document.querySelector<HTMLElement>('.art-control-setting')
    if (ep && st && st.nextElementSibling !== ep) st.insertAdjacentElement('afterend', ep)
  }, [art, prev, next, dmOn, drawer])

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
      void recordHistory({
        siteId,
        siteName: detail?.siteName ?? '',
        vodId,
        name: detail?.name ?? '',
        pic: detail?.pic ?? '',
        lineIndex,
        epIndex,
        epName: episode.name,
        position: Math.floor(currentTime),
        duration: Number.isFinite(duration) ? Math.floor(duration) : 0,
        updatedAt: now
      })
    }

    const mount = (url: string): void => {
      const isHls = /\.m3u8(\?|$)/i.test(url)
      art = new Artplayer({
        container: stage,
        url,
        ...(isHls ? { type: 'm3u8' as const, customType: { m3u8: hlsLoader(referer) } } : {}),
        autoplay: true,
        volume: Number(localStorage.getItem('smx.volume') ?? 0.8) || 0.8,
        pip: false,
        fullscreen: true,
        fullscreenWeb: false,
        setting: true,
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

      /*
       * 底部按钮全部挂进 Artplayer 自己的控制条，高度自动跟播放键一致，也会
       * 跟着控制条一起淡出。样式见 .mx-ctl / .mx-dm-ic：透明底，只有图标和字形。
       *
       * 左区：上一集(5) 播放(10) 下一集(15) 音量(20) 时间(30)
       * 右区：选集(5) 弹幕开关(10) 弹幕设置(11) 截图(20) 设置(30) 画中画(40) 网页全屏(60) 全屏(70)
       */
      const ctl = art.controls
      ctlRef.current = {}
      const mountCtl = (
        name: string,
        index: number,
        position: 'left' | 'right',
        html: string,
        tooltip: string,
        onClick: () => void
      ): void => {
        const el = ctl.add({
          name,
          position,
          index,
          html,
          tooltip,
          click: () => onClick()
        })
        if (el) ctlRef.current[name] = el
      }
      mountCtl('mxPrev', 5, 'left', ctlIcon('skipPrev'), '上一集', () => {
        if (live.current.prev >= 0) goTo(lineIndex, live.current.prev)
      })
      mountCtl('mxNext', 15, 'left', ctlIcon('skipNext'), '下一集', () => {
        if (live.current.next >= 0) goTo(lineIndex, live.current.next)
      })
      mountCtl('mxDmCount', 9, 'right', '<span class="mx-dm-count"></span>', '', () => {})
      mountCtl('mxDm', 10, 'right', dmCtlHtml('switch', live.current.dmOn), '弹幕开关', () => {
        updateSettings({ danmaku: !live.current.dmOn })
      })
      mountCtl('mxDmSet', 11, 'right', dmCtlHtml('gear', false), '弹幕设置', () => {
        setDmPanel((v) => !v)
      })
      // 画面贴底：把画面落到容器底部，上方黑边全给弹幕，弹幕不再压画面
      mountCtl('mxShift', 12, 'right', ctlIcon('shift'), '画面下移（给弹幕让位，右键选底栏）', () => {
        updateSettings({ danmakuShift: !live.current.shift })
      })
      // 选集挪到设置右边（Artplayer 内置设置键在 20 附近，放 25 刚好排在它后面、全屏之前）
      mountCtl('mxEp', 25, 'right', ctlHtml('layers', '选集'), '选集', () =>
        setDrawer((v) => !v)
      )

      // 两个弹幕按钮都吃右键：开关右键直接跳设置面板
      const bindCtx = (name: string, fn: () => void): void => {
        // 绑在内层节点上，别让 Artplayer 自己的右键菜单先吃掉
        const el = ctlRef.current[name] ?? ctlEl(name)?.querySelector<HTMLElement>('.mx-ctl')
        if (!el) return
        el.addEventListener('contextmenu', (e) => {
          e.preventDefault()
          e.stopPropagation()
          fn()
        })
      }
      bindCtx('mxDmSet', () => setDmPanel((v) => !v))
      bindCtx('mxDm', () => setDmPanel(true))
      /*
       * 下移按钮的右键：一个勾选中放不放底栏。
       * 勾着（默认）= 画面一路铺到底，进度条和按钮浮在画面下缘，靠静置自动收起；
       * 不勾 = 底部先让出一条独立黑条，进度条和按钮住里头，画面在它上面结束，永不压画面。
       */
      const shiftEl =
        ctlRef.current.mxShift ?? ctlEl('mxShift')?.querySelector<HTMLElement>('.mx-ctl')
      if (shiftEl) {
        shiftEl.addEventListener('contextmenu', (e) => {
          e.preventDefault()
          e.stopPropagation()
          /* 弹窗一律摆在按钮那排的上面，别压住进度条和按钮：
             压着的话，静置收起时菜单先消失，被它盖住的那几个按钮会露一下再淡掉，
             看着就像控制条往外弹了一下。 */
          const rowTop = shiftEl.closest('.art-controls')?.getBoundingClientRect().top
          const y = rowTop ? Math.min(e.clientY, Math.round(rowTop) - 6) : e.clientY
          setShiftMenu({ x: e.clientX, y })
        })
      }

      art.on('video:timeupdate', () => save())
      art.on('video:pause', () => save(true))
      art.on('video:error', () => {
        void tryAutoSwap('本集视频加载失败').then((swapped) => {
          if (!swapped) setError('视频加载失败：地址可能失效、需要 Referer，或者需要解析接口')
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
            if (!swapped && alive) setError('这个源一直加载不出画面，换个片源试试')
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
      })
      art.on('video:timeupdate', () => {
        stopWatchdog()
        markPlaying()
        setStarted(true)
      })
      // 有画面了就直接上屏，不用等 playing 事件（有的源第一帧来了不给事件）
      art.on('video:canplay', () => {
        stopWatchdog()
        if ((art?.video.readyState ?? 0) >= 3) setStarted(true)
      })
      art.on('video:pause', unmarkPlaying)
      armWatchdog()
    }

    window.api
      .resolve(episode.url, referer)
      .then((r) => {
        if (!alive) return
        if (r.ok && r.url) mount(r.url)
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
      setFindHits(await window.api.danmakuSearch(kw))
    } catch (e) {
      setFindErr(`搜索失败：${(e as Error).message}`)
    } finally {
      setFindBusy(false)
    }
  }, [findKw])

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
          epIndex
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
    [detail?.name, episode?.name, epIndex]
  )

  /* 撤销手动指定，回到按片名自动匹配 */
  const doForget = useCallback(async (): Promise<void> => {
    const name = detail?.name ?? ''
    if (!name) return
    setFindBusy(true)
    try {
      await window.api.danmakuForget(name)
      const r = await window.api.danmaku(name, episode?.name ?? '正片', epIndex)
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
  }, [detail?.name, episode?.name, epIndex])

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
                  {quickSources.map((q) => (
                    <button type="button" key={q.key} className="sl-item" onClick={q.go} title={q.sub}>
                      <span className="sl-item-name">{q.name}</span>
                      <span className="sl-item-sub">{q.sub}</span>
                    </button>
                  ))}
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
        area={settings.danmakuArea ?? 0.5}
        fontSize={settings.danmakuFontSize ?? 25}
        lineGap={settings.danmakuLineGap ?? 1.6}
        speed={settings.danmakuSpeed ?? 150}
        noOverlap={settings.danmakuNoOverlap ?? true}
        band={dmBand}
      />

      <div className="player-top">
        <button type="button" className="player-back" title="返回（Esc）" onClick={() => navigate(-1)}>
          <Icon name="left" size={20} />
        </button>
        <div className="player-title">
          <span className="pt-name">{detail?.name ?? nameFromUrl ?? (error ? '加载失败' : '加载中')}</span>
          <span className="pt-sub">{episode?.name ?? ''}</span>
        </div>
      </div>

      {dmFind ? (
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

      {dmPanel ? (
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

      /*
       * 右键「下移」按钮弹出的小菜单：只有一项——画面下方要不要留一条独立黑条。
       * 外面盖一层全屏透明遮罩收点击，点别处就关。
       */
      {shiftMenu ? (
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

      {hint ? <div className="player-hint">{hint}</div> : null}
      {error ? (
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

      <aside className={`drawer${drawer ? ' open' : ''}`}>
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
            <div className="drawer-label">共 {currentLine?.episodes.length ?? 0} 集</div>
            <div className="episode-grid">
              {currentLine?.episodes.map((e, i) => (
                <button
                  type="button"
                  key={`${e.url}-${i}`}
                  className={`episode${i === epIndex ? ' active' : ''}`}
                  onClick={() => goTo(lineIndex, i)}
                >
                  {e.name}
                </button>
              ))}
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
              {others.map((o) => (
                <button
                  type="button"
                  className="source-item"
                  key={`${o.siteId}-${o.vodId}`}
                  onClick={() =>
                    navigate(
                      `/play/${encodeURIComponent(o.siteId)}/${encodeURIComponent(o.vodId)}/0/${epIndex}`
                    )
                  }
                >
                  <div>
                    <div className="source-name">{o.siteName}</div>
                    <div className="source-sub">{o.remarks || '换这个站点播'}</div>
                  </div>
                  <Icon name="right" size={15} />
                </button>
              ))}
            </div>
            <p className="muted fs-12" style={{ marginTop: 14 }}>
              换源会尽量停在同一集；每个站点的进度分开记，换过去播过的集数接着播。
            </p>
          </div>
        )}
      </aside>

      {drawer ? <div className="drawer-mask" onClick={() => setDrawer(false)} /> : null}
    </div>
  )
}
