import { useEffect, useRef, useState } from 'react'
import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent
} from 'react'
import { createPortal } from 'react-dom'
import type Artplayer from 'artplayer'
import Hls from 'hls.js'
import type { AiUpscaleModel, DecodeMode, UpscaleTier, VideoZoomMode } from '@shared/types'
import { fmtTime } from '@/lib/format'
import { DlControls } from './DlControls'
import { Icon } from './Icon'

/*
 * 底部控制条：整条自己画，不再往 Artplayer 的控制条里塞按钮。
 *
 * 以前「上一集/下一集/弹幕/选集/下移」都是 art.controls.add 注入的，
 * 位置、开关态、甚至兄弟节点的顺序都得靠 DOM 去改，Artplayer 一重建控制条就全乱。
 * 现在进度条、播放键、音量、时间、以及那几个自研按钮全在这一个组件里，
 * Artplayer 自己的 .art-controls / .art-progress 用 CSS 藏掉，
 * 只留 .art-settings（「显示设置」那张面板）继续由它来画。
 */

/** 和 Icon 组件同一套 24 网格线性风格。通用图标库里有槽位的都走 <Icon>，
 *  这里只剩「没有对应槽位」和「带数字徽标」的几个自绘字形。 */
const GLYPH = {
  /**
   * 画面下移：顶上一条实线是画面让出来的那片黑带，底下压一块实心方片是画面。
   * 方块和横条同宽，上下对齐成一条竖直的「画面」。
   */
  shift:
    '<path d="M5.2 5.5h13.6" stroke-width="2.4"/><rect x="5.2" y="10.1" width="13.6" height="7.7" rx="1.7" fill="currentColor" stroke="none"/>',
  /** 音量小 / 静音：直接用 lucide volume-1、volume-x 的路径（同族，不新增槽位） */
  volLow:
    '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/>',
  volMute:
    '<path d="M11 4.702a.7.7 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.7.7 0 0 0 11 19.298z"/><path d="m16.5 14.5 5-5"/><path d="m16.5 9.5 5 5"/>',
  /** 退出全屏：lucide minimize */
  fullExit:
    '<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>',
  /** 快进 80 秒：一圈顺时针箭头绕着一个「80」 */
  fwd80:
    '<path d="M20.7 8.6A9.3 9.3 0 1 1 15.2 3.06" style="fill:none" stroke-width="1.3"/><path d="M12.8 3.79 15.2 3.06 13.8 0.97" style="fill:none" stroke-width="1.3"/><text x="12" y="15.4" text-anchor="middle" font-size="9.4" font-weight="700" font-family="Arial, Helvetica, sans-serif" letter-spacing="-0.7" style="fill:currentColor;stroke:none">80</text>',
  /** 跳过片头广告：同一圈箭头，中间换成「17」（几个采集站的博彩广告大概 17 秒） */
  fwd17:
    '<path d="M20.7 8.6A9.3 9.3 0 1 1 15.2 3.06" style="fill:none" stroke-width="1.3"/><path d="M12.8 3.79 15.2 3.06 13.8 0.97" style="fill:none" stroke-width="1.3"/><text x="12" y="15.4" text-anchor="middle" font-size="9.4" font-weight="700" font-family="Arial, Helvetica, sans-serif" letter-spacing="-0.7" style="fill:currentColor;stroke:none">17</text>'
} as const

type GlyphName = keyof typeof GLYPH

function Glyph({ name, size = 18, weight = 1.8 }: { name: GlyphName; size?: number; weight?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={weight}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <g dangerouslySetInnerHTML={{ __html: GLYPH[name] }} />
    </svg>
  )
}

/** 齿轮角标（弹幕设置按钮右下角）：实心齿轮，缩到 12px 也读得出是齿轮 */
const GEAR_PATH =
  'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z'

/** 倍速菜单的档位：0.1× 最慢、5× 最快，中间常用的都留了 */
const RATES = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5] as const
const fmtRate = (r: number): string => `${Number.isInteger(r) ? r.toFixed(1) : String(r)}×`

/** 播放画面缩放/比例选项 */
const ZOOM_OPTIONS: { id: VideoZoomMode; label: string; desc: string }[] = [
  { id: 'default', label: '保持比例', desc: '按片源原始比例完整显示，不裁剪不变形' },
  { id: 'fill', label: '拉伸铺满', desc: '强制铺满整个播放画面，会拉伸变形，不补黑边' },
  { id: 'crop', label: '裁剪铺满', desc: '等比铺满并裁掉多余边缘，不拉伸变形' },
  { id: 'original', label: '原始尺寸', desc: '按片源像素尺寸显示' }
]

/** 解码方式选项 */
const DECODE_OPTIONS: { id: DecodeMode; label: string; desc: string }[] = [
  { id: 'hard', label: '硬解', desc: '默认，使用显卡硬件解码' },
  { id: 'soft', label: '软解', desc: '关闭硬件解码，兼容异常片源，重启软件后生效' }
]

/** HLS 前向缓冲档位，与设置页「缓冲档位」共用 settings.bufSec */
const BUF_OPTIONS: { sec: number; label: string; desc: string }[] = [
  { sec: 30, label: '30 秒', desc: '标准，日常播放默认' },
  { sec: 60, label: '60 秒', desc: '大缓冲，适合高码率 4K 容易卡的情况' },
  { sec: 120, label: '120 秒', desc: '超大缓冲，网络稳定时更抗抖动' },
  { sec: 240, label: '240 秒', desc: '超长缓冲，适合长时间网络波动或高码率片源' },
  { sec: 360, label: '360 秒', desc: '极限缓冲，提前预取更多内容，占用更多内存和带宽' }
]

/**
 * 每部剧的播放档案（音量 + 片头/片尾跳过点），按片名存 localStorage。
 * 注意：这里刻意不记每部剧的倍速，倍速仍沿用全局 smx.rate。
 */
interface TitleMemory {
  volume?: number
  /** 片头跳过点：起播时间小于它时自动跳到这个秒数 */
  intro?: number
  /** 片尾跳过点：播到这里直接跳到结尾（在线会触发自动下一集） */
  outro?: number
}
const TITLE_MEM_KEY = 'smx.perTitle.v1'

function seriesKey(raw?: string): string {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/第\s*\d+\s*[集话期]/g, '')
    .replace(/\b(?:s\d{1,2})?e\d{1,4}\b/g, '')
    .replace(/[\[\(（【].*(?:国语|粤语|中字|高清|蓝光|4k).*?[\]\)）】]/gi, '')
    .replace(/[\s._\-·]+/g, ' ')
    .trim()
  return s || String(raw ?? '').trim().toLowerCase()
}

function readTitleMemAll(): Record<string, TitleMemory> {
  try {
    const obj = JSON.parse(localStorage.getItem(TITLE_MEM_KEY) ?? '{}') as Record<string, TitleMemory>
    return obj && typeof obj === 'object' ? obj : {}
  } catch {
    return {}
  }
}

function getTitleMem(key: string): TitleMemory {
  if (!key) return {}
  const m = readTitleMemAll()[key]
  return m && typeof m === 'object' ? m : {}
}

function patchTitleMem(key: string, patch: Partial<TitleMemory> | null): void {
  if (!key) return
  try {
    const all = readTitleMemAll()
    if (patch === null) {
      delete all[key]
    } else {
      const next = { ...all[key], ...patch }
      // 清掉的字段（undefined）要真的删掉，不然会留着旧值
      for (const k of Object.keys(next) as (keyof TitleMemory)[]) {
        if (next[k] === undefined) delete next[k]
      }
      if (Object.keys(next).length) all[key] = next
      else delete all[key]
    }
    // 最多留 200 部，超出丢最早的（对象无法精确排序，按插入顺序拿前面的丢）
    const keys = Object.keys(all)
    if (keys.length > 200) {
      for (const k of keys.slice(0, keys.length - 200)) delete all[k]
    }
    localStorage.setItem(TITLE_MEM_KEY, JSON.stringify(all))
  } catch {
    /* 隐私模式存不了就忽略 */
  }
}


/** 给播放页手势用：右半边上下拖音量时，把结果同步进这部剧的音量记忆 */
export function rememberTitleVolume(rawTitle: string, volume: number): void {
  const key = seriesKey(rawTitle)
  if (!key) return
  patchTitleMem(key, { volume: Math.min(1, Math.max(0, volume)) })
}

/**
 * 鼠标悬停进度条时的画面预览小窗：用同一条直链另起一个静音的 video，
 * 不画 canvas，避免跨域污染；HLS 走第二个 hls.js 实例。
 * 只有第一次真正悬停时才创建，之后隐藏保留，避免每次悬停都重新拉清单。
 * 按住拖动时不显示预览，直接看主画面跟着跳转。
 */
function SeekPreview(props: {
  url: string
  referer?: string
  time: number
  active: boolean
  /** 预览窗水平中心相对底栏左缘的位置（px）；靠近两侧时由调用方夹住 */
  x: number | null
}): JSX.Element {
  const { url, referer, time, active, x } = props
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const hlsRef = useRef<Hls | null>(null)
  const startedRef = useRef(false)
  const readyRef = useRef(false)
  const targetRef = useRef(time)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  targetRef.current = time

  const seekPreview = (): void => {
    const v = videoRef.current
    if (!v || !readyRef.current) return
    let t = targetRef.current
    const d = v.duration
    if (Number.isFinite(d) && d > 0) t = Math.min(Math.max(0, t), Math.max(0, d - 0.05))
    if (Math.abs(v.currentTime - t) < 0.12) return
    try {
      v.currentTime = t
    } catch {
      /* 预览 video 还没拿到 seekable，等下一次 */
    }
  }

  useEffect(() => {
    if (!active || startedRef.current || !url) return
    startedRef.current = true
    const v = videoRef.current
    if (!v) return
    readyRef.current = false
    setReady(false)
    setFailed(false)
    if (/\.m3u8(\?|$)/i.test(url)) {
      if (!Hls.isSupported()) {
        setFailed(true)
        return
      }
      const hls = new Hls({
        maxBufferLength: 3,
        maxMaxBufferLength: 6,
        manifestLoadingTimeOut: 10000,
        fragLoadingTimeOut: 12000,
        manifestLoadingMaxRetry: 1,
        levelLoadingMaxRetry: 2,
        fragLoadingMaxRetry: 2,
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
      hlsRef.current = hls
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (data.fatal) setFailed(true)
      })
      hls.loadSource(url)
      hls.attachMedia(v)
    } else {
      v.src = url
      v.load()
    }
  }, [active, url, referer])

  useEffect(() => {
    return () => {
      const hls = hlsRef.current
      hlsRef.current = null
      if (hls) {
        try {
          hls.destroy()
        } catch {
          /* ignore */
        }
      }
      const v = videoRef.current
      if (v) {
        try {
          v.pause()
          v.removeAttribute('src')
          v.load()
        } catch {
          /* ignore */
        }
      }
    }
  }, [])

  useEffect(() => {
    if (!active) {
      videoRef.current?.pause()
      return
    }
    if (!readyRef.current) return
    const id = window.setTimeout(seekPreview, 70)
    return () => window.clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, time, ready])

  return (
    <div
      className={`pb-seek-preview${active ? ' is-on' : ''}`}
      style={{ left: x ?? '50%' }}
      aria-hidden={!active}
    >
      <video
        ref={videoRef}
        muted
        playsInline
        preload="metadata"
        onLoadedMetadata={() => {
          readyRef.current = true
          setReady(true)
          seekPreview()
        }}
        onLoadedData={() => {
          if (!readyRef.current) {
            readyRef.current = true
            setReady(true)
          }
          seekPreview()
        }}
        onError={() => setFailed(true)}
      />
      {!ready && !failed ? <span className="pb-seek-loading">正在获取画面…</span> : null}
      {failed ? <span className="pb-seek-loading">当前片源取不到预览画面</span> : null}
      <span className="pb-seek-time">{fmtTime(time)}</span>
    </div>
  )
}

type StatKey = 'fps' | 'bitrate' | 'res' | 'level' | 'buffer' | 'dropped' | 'speed' | 'live'

type StatPrefs = Record<StatKey, boolean>

const STAT_PREFS_KEY = 'smx.stats.v2'
const STAT_OPACITY_KEY = 'smx.stats.opacity'
const DEFAULT_STAT_OPACITY = 100

/** 默认开启最常用的五项：帧数、码率、分辨率、缓冲、网速 */
const DEFAULT_STAT_PREFS: StatPrefs = {
  fps: true,
  bitrate: true,
  res: true,
  level: false,
  buffer: true,
  dropped: false,
  speed: true,
  live: false
}

const STAT_OPTIONS: { key: StatKey; label: string; desc: string }[] = [
  { key: 'fps', label: '帧数', desc: '实时画面 FPS' },
  { key: 'bitrate', label: '码率', desc: '当前清晰度档位的码率' },
  { key: 'res', label: '分辨率', desc: '当前画面分辨率' },
  { key: 'buffer', label: '缓冲', desc: '已缓冲余量秒数' },
  { key: 'speed', label: '网速', desc: 'hls.js 当前带宽估算值' },
  { key: 'level', label: '档位', desc: 'HLS 多档时当前档位序号与清晰度' },
  { key: 'dropped', label: '掉帧', desc: '累计掉帧数' },
  { key: 'live', label: '直播延迟', desc: '仅直播流生效，点播不显示' }
]

interface StatData {
  fps: number | null
  kbps: number | null
  width: number
  height: number
  levelIdx: number
  levelCount: number
  levelHeight: number
  buffer: number
  dropped: number
  speedKbps: number | null
  latency: number | null
}

const EMPTY_STAT_DATA: StatData = {
  fps: null,
  kbps: null,
  width: 0,
  height: 0,
  levelIdx: 0,
  levelCount: 0,
  levelHeight: 0,
  buffer: 0,
  dropped: 0,
  speedKbps: null,
  latency: null
}

function readStatPrefs(): StatPrefs {
  try {
    const raw = localStorage.getItem(STAT_PREFS_KEY)
    if (!raw) return { ...DEFAULT_STAT_PREFS }
    const obj = JSON.parse(raw) as Partial<StatPrefs>
    if (!obj || typeof obj !== 'object') return { ...DEFAULT_STAT_PREFS }
    return {
      fps: obj.fps !== false,
      bitrate: obj.bitrate !== false,
      res: obj.res !== false,
      level: obj.level === true,
      buffer: obj.buffer !== false,
      dropped: obj.dropped === true,
      speed: obj.speed !== false,
      live: obj.live === true
    }
  } catch {
    return { ...DEFAULT_STAT_PREFS }
  }
}

function readStatOpacity(): number {
  try {
    const n = Number(localStorage.getItem(STAT_OPACITY_KEY))
    if (!Number.isFinite(n)) return DEFAULT_STAT_OPACITY
    return Math.max(20, Math.min(100, Math.round(n)))
  } catch {
    return DEFAULT_STAT_OPACITY
  }
}

function statValue(key: StatKey, d: StatData): string | null {
  switch (key) {
    case 'fps':
      return d.fps == null
        ? '—'
        : d.fps >= 10
          ? String(Math.round(d.fps))
          : d.fps.toFixed(1)
    case 'bitrate':
      return fmtStatKbps(d.kbps)
    case 'res':
      return d.width > 0 ? `${d.width}×${d.height}` : '—'
    case 'level':
      return d.levelCount > 0
        ? `${d.levelIdx > 0 ? d.levelIdx : '—'}/${d.levelCount}${d.levelIdx > 0 && d.levelHeight ? ` · ${d.levelHeight}P` : ''}`
        : '—'
    case 'buffer':
      return `${d.buffer.toFixed(1)}s`
    case 'dropped':
      return String(d.dropped)
    case 'speed':
      return fmtStatKbps(d.speedKbps)
    case 'live':
      return d.latency == null ? null : `${d.latency.toFixed(1)}s`
  }
}

function fmtStatKbps(v: number | null): string {
  if (v == null) return '—'
  return v >= 1000 ? `${(v / 1000).toFixed(2)} Mbps` : `${Math.round(v)} kbps`
}

export interface PlayerBarProps {
  art: Artplayer | null
  /** 底部那条独立黑条开着（窗口已经往下加高，条子常驻） */
  dock: boolean
  shift: boolean
  dmOn: boolean
  /** 「本集共有 N 条弹幕（来源为 …）」，空串就不显示 */
  dmText: string
  prev: number
  next: number
  epOpen: boolean
  onPrev: () => void
  onNext: () => void
  /** 本地播放没有弹幕、也没有在线选集/下载：这些回调不传就把对应按钮整个不画 */
  onToggleDm?: () => void
  onOpenDmSet?: () => void
  onToggleShift?: () => void
  /** 右键下移按钮：弹「要不要留一条黑条」的那个小菜单 */
  onShiftContext?: (e: ReactMouseEvent<HTMLButtonElement>) => void
  onOpenEp?: () => void
  /** 下载当前这一集 */
  onDownload?: () => void
  /** 当前在播的片名/集名：用来对上队列里的那一条，好把进度显示在下载按钮左边 */
  dlTitle?: string
  dlEp?: string
  /** 点进度块右键菜单里的「打开下载列表」 */
  onOpenDl?: () => void
  /** 下载按钮切换状态时给用户一句话提示 */
  onNotice?: (text: string) => void
  /** 4K 超分实时开关（off 关闭 / fsr FSR1）；不传则不显示该按钮 */
  upscale?: UpscaleTier
  upscaleBusy?: boolean
  onUpscale?: (tier: UpscaleTier) => void
  /** 画面缩放/比例；不传则设置面板不显示画面缩放区 */
  zoom?: VideoZoomMode
  onZoom?: (mode: VideoZoomMode) => void
  /** 解码方式（硬解/软解，软解下次启动生效）；不传则不显示解码方式区 */
  decodeMode?: DecodeMode
  onDecodeMode?: (mode: DecodeMode) => void
  /** HLS 前向缓冲秒数；不传则不显示缓冲时间区 */
  bufSec?: number
  onBufSec?: (sec: number) => void
  /** 当前帧 AI 超分（Real-CUGAN / Real-ESRGAN）入口；不传则不显示菜单里的 AI 区 */
  onAiUpscale?: (model: AiUpscaleModel) => void
  aiUpscaleBusy?: boolean
  /** 当前片名（用于记住每部剧的音量、片头片尾跳过点；不传就不启用） */
  titleKey?: string
  /** 拖动进度条预览画面用的当前直链与 Referer */
  previewUrl?: string
  previewReferer?: string
}

export function PlayerBar(p: PlayerBarProps): JSX.Element | null {
  const { art } = p
  const [time, setTime] = useState(0)
  const [dur, setDur] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [vol, setVol] = useState(0.8)
  const [muted, setMuted] = useState(false)
  const [full, setFull] = useState(false)
  /** 进度条上鼠标压着的位置（秒），null = 没压 */
  const [hintT, setHintT] = useState<number | null>(null)
  /** 画面预览窗的水平位置（相对底栏左缘 px） */
  const [hintX, setHintX] = useState<number | null>(null)
  /** 是否正按着进度条拖动（悬停显示画面预览，拖动时只跟随主画面） */
  const [dragging, setDragging] = useState(false)
  /** 当前倍速（0.1×–3×），点按钮弹小菜单自己选 */
  const [rate, setRate] = useState(1)
  /** 统一的播放设置面板：倍速、画面缩放、解码方式和当前帧 AI 超分都收在这里 */
  const [settingsOpen, setSettingsOpen] = useState(false)
  /** 实时信息各项开关（全局记忆，跨剧沿用） */
  const [statPrefs, setStatPrefs] = useState<StatPrefs>(readStatPrefs)
  const [statOpacity, setStatOpacity] = useState(readStatOpacity)
  const [statData, setStatData] = useState<StatData>(EMPTY_STAT_DATA)
  const anyStat = Object.values(statPrefs).some(Boolean)
  const [skipOpen, setSkipOpen] = useState(false)
  const [skipNote, setSkipNote] = useState('')
  const titleKeyNorm = seriesKey(p.titleKey)
  const [titleMem, setTitleMem] = useState<TitleMemory>(() => getTitleMem(titleKeyNorm))
  const introDoneRef = useRef(false)
  const outroDoneRef = useRef(false)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const draggingRef = useRef(false)

  /* 读一次现状：Artplayer 的 video:timeupdate 只有 4Hz，拖进度和静置时都不够用，
     再挂一个 250ms 的定时器补一下，反正只是读三个数 */
  useEffect(() => {
    if (!art) return
    let alive = true
    const sync = (): void => {
      if (!alive) return
      try {
        const v = art.video
        const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : art.duration
        setTime(v.currentTime || 0)
        setDur(Number.isFinite(d) && d > 0 ? d : 0)
        setPlaying(art.playing)
        setVol(art.volume)
        setMuted(art.muted)
        setFull(art.fullscreen)
        setRate(art.playbackRate || 1)
      } catch {
        /* 播放器正在销毁，忽略这一拍 */
      }
    }
    sync()
    const evs = [
      'video:timeupdate',
      'video:durationchange',
      'video:loadedmetadata',
      'video:seeked',
      'video:play',
      'video:pause',
      'volumeChange',
      'fullscreen',
      'webFullscreen',
      'destroy'
    ] as const
    const offs = evs.map((e) => {
      const fn = (): void => sync()
      art.on(e, fn)
      return () => art.off(e, fn)
    })
    const timer = window.setInterval(sync, 250)
    return () => {
      alive = false
      window.clearInterval(timer)
      offs.forEach((off) => off())
    }
  }, [art])

  const ratio = dur > 0 ? Math.min(1, Math.max(0, time / dur)) : 0
  const playable = dur > 0

  /** 相对当前位置跳一段（快进 80 秒用），到头就停在片尾 */
  const skip = (sec: number): void => {
    if (!art) return
    const total = dur > 0 ? dur : art.duration || 0
    const next = art.currentTime + sec
    art.currentTime = total > 0 ? Math.min(total - 0.2, Math.max(0, next)) : Math.max(0, next)
  }

  const seekTo = (clientX: number, commit: boolean): number => {
    const el = trackRef.current
    if (!el || !art || dur <= 0) return 0
    const box = el.getBoundingClientRect()
    const r = Math.min(1, Math.max(0, (clientX - box.left) / Math.max(1, box.width)))
    const t = r * dur
    setHintT(t)
    const bar = el.parentElement
    if (bar) {
      const barBox = bar.getBoundingClientRect()
      const half = Math.min(208, Math.max(120, window.innerWidth - 32)) / 2 + 8
      const max = Math.max(half, barBox.width - half)
      setHintX(Math.min(max, Math.max(half, clientX - barBox.left)))
    }
    if (commit) art.currentTime = t
    return t
  }

  const onDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!playable) return
    draggingRef.current = true
    setDragging(true)
    e.currentTarget.setPointerCapture(e.pointerId)
    seekTo(e.clientX, true)
  }

  const onMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!playable) return
    seekTo(e.clientX, draggingRef.current)
  }

  const onUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!draggingRef.current) return
    draggingRef.current = false
    setDragging(false)
    seekTo(e.clientX, true)
    setHintT(null)
    setHintX(null)
  }

  /* 点空白也想收气泡；拖动中不走这里 */
  const onLeave = (): void => {
    if (!draggingRef.current) {
      setHintT(null)
      setHintX(null)
    }
  }

  const setVolume = (v: number): void => {
    if (!art) return
    const nv = Math.min(1, Math.max(0, v))
    art.volume = nv
    if (nv > 0 && art.muted) art.muted = false
    setVol(nv)
    setMuted(nv === 0 ? art.muted : false)
    /* 音量自己存一份：Artplayer 的 volumeChange 对程序化改音量不一定派发，
       靠它存的话重开软件音量会回到上一次拖过的那档 */
    try {
      localStorage.setItem('smx.volume', String(nv))
    } catch {
      /* 隐私模式之类存不了，忽略 */
    }
    // 每部剧单独记一份音量，下次看这部剧沿用
    if (titleKeyNorm) {
      patchTitleMem(titleKeyNorm, { volume: nv })
      setTitleMem((m) => ({ ...m, volume: nv }))
    }
  }

  const tip = (label: string): { 'data-tip': string } => ({ 'data-tip': label })

  /* 倍速：切下一集会重建播放器，Artplayer 自己不带记忆，这里给一份 */
  useEffect(() => {
    if (!art) return
    const saved = Number(localStorage.getItem('smx.rate') ?? 1)
    if (Number.isFinite(saved) && saved > 0 && Math.abs(saved - (art.playbackRate || 1)) > 0.001) {
      art.playbackRate = saved
      setRate(saved)
    }
  }, [art])

  /* 切剧 / 换播放器时：套用这部剧自己记住的音量，并重置片头片尾自动跳过标记 */
  useEffect(() => {
    introDoneRef.current = false
    outroDoneRef.current = false
    const mem = getTitleMem(titleKeyNorm)
    setTitleMem(mem)
    if (!art) return
    if (typeof mem.volume === 'number' && Number.isFinite(mem.volume)) {
      const nv = Math.min(1, Math.max(0, mem.volume))
      try {
        art.volume = nv
        if (nv > 0 && art.muted) art.muted = false
        setVol(nv)
        if (nv > 0) setMuted(false)
      } catch {
        /* 播放器销毁中 */
      }
    }
  }, [art, titleKeyNorm])

  /* 自动跳过片头 / 片尾：每集只自动触发一次，用户手动拖回去不再强行跳 */
  useEffect(() => {
    if (!art) return
    const check = (): void => {
      try {
        if (!art.playing) return
        const t = art.currentTime || 0
        const d = Number.isFinite(art.video?.duration) && art.video.duration > 0 ? art.video.duration : art.duration || 0
        const mem = getTitleMem(titleKeyNorm)
        if (
          !introDoneRef.current &&
          typeof mem.intro === 'number' &&
          mem.intro > 0 &&
          d > mem.intro + 3 &&
          t >= 0.25 &&
          t < mem.intro - 0.5
        ) {
          introDoneRef.current = true
          art.currentTime = mem.intro
          setSkipNote(`已跳过片头至 ${fmtTime(mem.intro)}`)
        }
        if (
          !outroDoneRef.current &&
          typeof mem.outro === 'number' &&
          mem.outro > 0 &&
          d > 0 &&
          mem.outro < d - 1 &&
          t >= mem.outro &&
          t < d - 0.3
        ) {
          outroDoneRef.current = true
          art.currentTime = Math.max(mem.outro, d - 0.08)
          setSkipNote('已跳过片尾')
        }
      } catch {
        /* ignore */
      }
    }
    const timer = window.setInterval(check, 450)
    return () => window.clearInterval(timer)
  }, [art, titleKeyNorm])

  /* 跳过提示 3 秒后自己淡掉 */
  useEffect(() => {
    if (!skipNote) return
    const t = window.setTimeout(() => setSkipNote(''), 3000)
    return () => window.clearTimeout(t)
  }, [skipNote])

  /** 菜单里设置/清除片头片尾点 */
  const setSkipPoint = (kind: 'intro' | 'outro' | 'clearIntro' | 'clearOutro'): void => {
    if (!titleKeyNorm) return
    if (kind === 'clearIntro') {
      patchTitleMem(titleKeyNorm, { intro: undefined })
      setTitleMem((m) => ({ ...m, intro: undefined }))
      setSkipOpen(false)
      return
    }
    if (kind === 'clearOutro') {
      patchTitleMem(titleKeyNorm, { outro: undefined })
      setTitleMem((m) => ({ ...m, outro: undefined }))
      setSkipOpen(false)
      return
    }
    const t = Math.max(1, Math.floor(art?.currentTime || time || 0))
    if (kind === 'intro') {
      if (typeof titleMem.outro === 'number' && titleMem.outro <= t + 1) {
        setSkipNote('片头点需要早于片尾点，请先调整片尾点')
        return
      }
      patchTitleMem(titleKeyNorm, { intro: t })
      setTitleMem((m) => ({ ...m, intro: t }))
      introDoneRef.current = true
      setSkipNote(`已记住片头结束点 ${fmtTime(t)}`)
    } else {
      if (typeof titleMem.intro === 'number' && t <= titleMem.intro) {
        setSkipNote('片尾点需要晚于片头点')
        return
      }
      patchTitleMem(titleKeyNorm, { outro: t })
      setTitleMem((m) => ({ ...m, outro: t }))
      outroDoneRef.current = false
      setSkipNote(`已记住片尾开始点 ${fmtTime(t)}`)
    }
    setSkipOpen(false)
  }

  /* 实时信息：每秒采一次 */
  useEffect(() => {
    if (!art || !anyStat) {
      setStatData(EMPTY_STAT_DATA)
      return
    }
    let alive = true
    let lastFrames: number | null = null
    let lastTs = performance.now()
    const sample = (): void => {
      if (!alive) return
      try {
        const v = art.video
        const now = performance.now()
        const dt = (now - lastTs) / 1000
        lastTs = now
        const q = typeof v.getVideoPlaybackQuality === 'function' ? v.getVideoPlaybackQuality() : null
        const frames = q ? q.totalVideoFrames : null
        let fps: number | null = null
        if (!art.playing) {
          fps = 0
          lastFrames = frames
        } else if (frames != null) {
          if (lastFrames != null && dt > 0.2) {
            fps = Math.max(0, (frames - lastFrames) / dt)
          }
          lastFrames = frames
        }
        let buf = 0
        try {
          const ranges = v.buffered
          for (let i = 0; i < ranges.length; i++) {
            if (ranges.start(i) <= v.currentTime + 0.25 && ranges.end(i) >= v.currentTime) {
              buf = Math.max(0, ranges.end(i) - v.currentTime)
              break
            }
          }
        } catch {
          /* ignore */
        }
        const hls = (art as unknown as { __hls?: Hls }).__hls
        let kbps: number | null = null
        let levelIdx = 0
        let levelCount = 0
        let levelHeight = 0
        let speedKbps: number | null = null
        let latency: number | null = null
        if (hls) {
          const idx =
            hls.currentLevel >= 0
              ? hls.currentLevel
              : hls.loadLevel >= 0
                ? hls.loadLevel
                : hls.nextLevel
          levelCount = hls.levels?.length ?? 0
          const lv = idx >= 0 ? hls.levels?.[idx] : undefined
          if (lv) {
            levelIdx = idx + 1
            levelHeight = lv.height || 0
            if (lv.bitrate > 0) kbps = lv.bitrate / 1000
          }
          if (kbps == null) {
            const br = hls.levels?.[idx]?.bitrate || hls.bandwidthEstimate || 0
            if (br > 0) kbps = br / 1000
          }
          if (hls.bandwidthEstimate > 0) speedKbps = hls.bandwidthEstimate / 1000
          try {
            if (hls.levels?.[0]?.details?.live && Number.isFinite(hls.latency)) {
              latency = Math.max(0, hls.latency)
            }
          } catch {
            /* ignore */
          }
        }
        setStatData({
          fps,
          kbps,
          width: v.videoWidth || 0,
          height: v.videoHeight || 0,
          levelIdx,
          levelCount,
          levelHeight,
          buffer: buf,
          dropped: q?.droppedVideoFrames ?? 0,
          speedKbps,
          latency
        })
      } catch {
        /* 播放器销毁中，忽略 */
      }
    }
    sample()
    const timer = window.setInterval(sample, 1000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [art, anyStat])

  const toggleStat = (key: StatKey): void => {
    setStatPrefs((prev) => {
      const next = { ...prev, [key]: !prev[key] }
      try {
        localStorage.setItem(STAT_PREFS_KEY, JSON.stringify(next))
      } catch {
        /* 存不了就本次生效 */
      }
      return next
    })
  }

  const changeStatOpacity = (v: number): void => {
    const n = Math.max(20, Math.min(100, Math.round(v)))
    setStatOpacity(n)
    try {
      localStorage.setItem(STAT_OPACITY_KEY, String(n))
    } catch {
      /* 存不了就本次生效 */
    }
  }

  /* 菜单开着时 Esc 收掉 */
  useEffect(() => {
    if (!settingsOpen && !skipOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setSettingsOpen(false)
        setSkipOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [settingsOpen, skipOpen])

  const applyRate = (r: number): void => {
    if (art) art.playbackRate = r
    setRate(r)
    try {
      localStorage.setItem('smx.rate', String(r))
    } catch {
      /* 存不了就算了，下一集回到 1.0 */
    }
  }

  /* volHigh 走图标库的 volume，volLow / volMute 仍用自绘（lucide 同族路径） */
  const volIcon: 'volHigh' | 'volLow' | 'volMute' =
    muted || vol <= 0 ? 'volMute' : vol < 0.5 ? 'volLow' : 'volHigh'
  const hintPct = hintT !== null && dur > 0 ? Math.min(100, Math.max(0, (hintT / dur) * 100)) : 0
  const previewActive = !dragging && hintT !== null && Boolean(p.previewUrl)

  /* 底栏里点一下不该顺带把视频暂停：Artplayer 的「点画面播放/暂停」「双击全屏」都绑在容器上，
     底栏一旦挂进容器，事件就会冒上去，这里统一掐掉。 */
  const stop = (e: ReactMouseEvent | ReactPointerEvent): void => e.stopPropagation()

  /*
   * 底栏必须活在 .art-video-player 里面：全屏是给那个容器 requestFullscreen 的，
   * 浏览器只画全屏元素自己的子树，控件放在外面会整条消失（连「退出全屏」的键都没了）。
   * 所以用 portal 挂进播放器根节点；播放器还没建好就先不画。
   */
  const playerRoot = art
    ? ((art as unknown as { template?: { $player?: HTMLElement | null } }).template?.$player ?? null)
    : null
  const host: Element | null = playerRoot
  if (!host) return null

  return createPortal(
    <>
      {anyStat ? (
        <div className="pb-stats" aria-label="实时信息" style={{ opacity: statOpacity / 100 }}>
          {STAT_OPTIONS.filter((opt) => statPrefs[opt.key])
            .map((opt) => ({ ...opt, value: statValue(opt.key, statData) }))
            .filter((opt) => opt.value != null)
            .map((opt) => (
              <div className="pb-stats-row" key={opt.key}>
                <span>
                  {opt.label} <b>{opt.value}</b>
                </span>
              </div>
            ))}
        </div>
      ) : null}
      <div
        className={`player-bar${p.dock ? ' is-dock' : ''}${settingsOpen || skipOpen ? ' is-menu-open' : ''}`}
        data-dock={p.dock ? '1' : '0'}
        onPointerDown={stop}
        onClick={stop}
        onDoubleClick={stop}
        onContextMenu={stop}
      >
        {p.previewUrl ? (
          <SeekPreview
            key={p.previewUrl}
            url={p.previewUrl}
            referer={p.previewReferer}
            time={hintT ?? 0}
            active={previewActive}
            x={hintX}
          />
        ) : null}
      <div
        className={`pb-prog${playable ? '' : ' is-off'}`}
        ref={trackRef}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onPointerLeave={onLeave}
      >
        <div className="pb-track">
          <div className="pb-played" style={{ width: `${ratio * 100}%` }} />
        </div>
        <span className="pb-knob" style={{ left: `${ratio * 100}%` }} />
        {hintT !== null && !dragging && !p.previewUrl ? (
          <span className="pb-bubble" style={{ left: `${hintPct}%` }}>
            {fmtTime(hintT)}
          </span>
        ) : null}
      </div>

      <div className="pb-row">
        <button
          type="button"
          className="pb-btn"
          disabled={p.prev < 0}
          onClick={() => p.prev >= 0 && p.onPrev()}
          {...tip('上一集')}
        >
          <Icon name="prev" size={19} strokeWidth={1.9} />
        </button>

        <button
          type="button"
          className="pb-btn pb-play"
          onClick={() => art?.toggle()}
          {...tip(playing ? '暂停' : '播放')}
        >
          <Icon name={playing ? 'pause' : 'play'} size={20} strokeWidth={1.9} />
        </button>

        <button
          type="button"
          className="pb-btn"
          disabled={p.next < 0}
          onClick={() => p.next >= 0 && p.onNext()}
          {...tip('下一集')}
        >
          <Icon name="next" size={19} strokeWidth={1.9} />
        </button>

        {/* 快进 80 秒：掐片头片尾用，一次跳一段；右键可记住本剧的片头/片尾跳过点 */}
        <button
          type="button"
          className={`pb-btn pb-fwd80${typeof titleMem.intro === 'number' || typeof titleMem.outro === 'number' ? ' has-skip' : ''}`}
          onClick={() => skip(80)}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setSettingsOpen(false)
            setSkipOpen((v) => !v)
          }}
          {...tip(
            typeof titleMem.intro === 'number' || typeof titleMem.outro === 'number'
              ? `快进 80 秒（右键改片头/片尾跳过点：${typeof titleMem.intro === 'number' ? fmtTime(titleMem.intro) : '未设'} / ${typeof titleMem.outro === 'number' ? fmtTime(titleMem.outro) : '未设'}）`
              : '快进 80 秒（右键设置片头/片尾跳过点）'
          )}
        >
          <Glyph name="fwd80" size={22} weight={1.6} />
        </button>

        {/* 快进 17 秒：几个采集站会插 17 秒左右的博彩广告，点一下直接跨过去 */}
        <button type="button" className="pb-btn pb-adskip" onClick={() => skip(17)} {...tip('快进 17 秒')}>
          <Glyph name="fwd17" size={22} weight={1.6} />
        </button>

        <div className="pb-vol">
          <button
            type="button"
            className="pb-btn"
            onClick={() => {
              if (!art) return
              if (art.muted || vol <= 0) {
                art.muted = false
                if (vol <= 0) setVolume(0.6)
                else setMuted(false)
              } else {
                art.muted = true
                setMuted(true)
              }
            }}
            {...tip(muted ? '取消静音' : '静音')}
          >
            {volIcon === 'volHigh' ? (
              <Icon name="volume" size={19} strokeWidth={1.8} />
            ) : (
              <Glyph name={volIcon} size={19} weight={1.8} />
            )}
          </button>
          <div className="pb-vol-slide">
            {/* 自己画底色和已填充段：原生 input 的轨道左右各留半个滑块的死区，
                拉到 0 时左边会剩一截灰条，看着像没到头 */}
            <div className="pb-vol-wrap">
              <i className="pb-vol-fill" style={{ width: `calc((100% - 10px) * ${muted ? 0 : vol})` }} />
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={Math.round((muted ? 0 : vol) * 100)}
                onChange={(e) => setVolume(Number(e.target.value) / 100)}
                aria-label="音量"
              />
              <b
                className="pb-vol-thumb"
                style={{ left: `calc((100% - 10px) * ${muted ? 0 : vol})` }}
              />
            </div>
          </div>
        </div>

        <span className="pb-time">
          {fmtTime(time)}
          <i>/</i>
          {playable ? fmtTime(dur) : '--:--'}
        </span>


        <span className="pb-grow" />


        {p.onToggleDm ? (
          <>
            {p.dmText ? (
              <span className="pb-dmtext" title="本片弹幕">
                {p.dmText}
              </span>
            ) : null}
            <button
            type="button"
            className={`pb-btn pb-dm${p.dmOn ? '' : ' is-off'}`}
            onClick={p.onToggleDm}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              p.onOpenDmSet?.()
            }}
            {...tip('弹幕开关（右键打开弹幕设置）')}
          >
            <span className="mx-dm-ic">
              <i>弹</i>
              <em className={`mx-dm-flag switch${p.dmOn ? '' : ' is-hidden'}`}>
                {p.dmOn ? <Icon name="check" size={10} strokeWidth={3.8} /> : null}
              </em>
            </span>
          </button>
          </>
        ) : null}

        {p.onOpenDmSet ? (
          <button
            type="button"
            className="pb-btn pb-dmset"
            onClick={p.onOpenDmSet}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              p.onOpenDmSet?.()
            }}
            {...tip('弹幕设置')}
          >
            <span className="mx-dm-ic gear">
              <i>弹</i>
              <em className="mx-dm-flag gear">
                <svg className="mx-keep-fill" viewBox="0 0 24 24" width={12.5} height={12.5} style={{ fill: 'currentColor' }}>
                  <path d={GEAR_PATH} />
                </svg>
              </em>
            </span>
          </button>
        ) : null}

        {p.onToggleShift ? (
          <button
            type="button"
            className={`pb-btn pb-shift${p.shift ? ' is-on' : ''}`}
            onClick={() => p.onToggleShift?.()}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              p.onShiftContext?.(e)
            }}
            {...tip('画面下移（给弹幕让位，右键选底栏）')}
          >
            <Glyph name="shift" size={18} weight={1.7} />
          </button>
        ) : null}

        {p.onUpscale ? (
          <button
            type="button"
            className={`pb-btn pb-upscale${p.upscale === 'fsr' ? ' is-on' : ''}${p.upscaleBusy ? ' is-busy' : ''}`}
            disabled={Boolean(p.upscaleBusy)}
            onClick={() => {
              if (p.upscaleBusy) return
              setSkipOpen(false)
              setSettingsOpen(false)
              p.onUpscale?.(p.upscale === 'fsr' ? 'off' : 'fsr')
            }}
            {...tip('采用 AMD FSR 实时超分')}
          >
            4K
          </button>
        ) : null}

        <button
          type="button"
          className={`pb-btn pb-settings${settingsOpen ? ' is-on' : ''}`}
          onClick={() => {
            setSkipOpen(false)
            setSettingsOpen((v) => !v)
          }}
          {...tip(`播放设置（当前 ${fmtRate(rate)}${p.zoom && p.zoom !== 'default' ? ` · ${ZOOM_OPTIONS.find((o) => o.id === p.zoom)?.label ?? ''}` : ''}${p.decodeMode === 'soft' ? ' · 软解' : ''}）`)}
        >
          <Icon name="settings" size={18} strokeWidth={1.75} />
        </button>

        {/* 下载挨着选集左侧，选集挨着全屏放最右边，中间是弹幕那几个 */}
        {p.onDownload ? (
          <DlControls
            title={p.dlTitle}
            ep={p.dlEp}
            onAdd={p.onDownload}
            onNotice={p.onNotice}
            onOpenList={() => p.onOpenDl?.()}
          />
        ) : null}

        {p.onOpenEp ? (
          <button
            type="button"
            className={`pb-btn pb-ep${p.epOpen ? ' is-on' : ''}`}
            onClick={p.onOpenEp}
            {...tip('选集')}
          >
            <Icon name="layers" size={16} strokeWidth={1.7} />
            <span>选集</span>
          </button>
        ) : null}

        <button
          type="button"
          className="pb-btn"
          onClick={() => {
            if (art) art.fullscreen = !art.fullscreen
          }}
          {...tip(full ? '退出全屏' : '全屏')}
        >
          {full ? (
            <Glyph name="fullExit" size={18} weight={1.8} />
          ) : (
            <Icon name="fullscreen" size={18} strokeWidth={1.8} />
          )}
        </button>
      </div>

      {/* 集中播放设置面板：倍速 / 画面缩放 / 解码方式 / 当前帧 AI 超分 */}
      {settingsOpen ? (
        <>
          <div className="rate-mask" onMouseDown={() => setSettingsOpen(false)} />
          <div className="ps-panel" onMouseDown={stop} onClick={stop} onContextMenu={stop}>
            <div className="ps-head">
              <span>播放设置</span>
              <button type="button" className="ps-close" onClick={() => setSettingsOpen(false)} aria-label="关闭">
                ×
              </button>
            </div>
            <div className="ps-body">
              <section className="ps-sec">
                <div className="ps-title">
                  播放速度 <span className="ps-cur">{fmtRate(rate)}</span>
                </div>
                <div className="ps-rate-grid">
                  {RATES.map((r) => (
                    <button
                      key={r}
                      type="button"
                      className={`ps-chip${Math.abs(rate - r) < 0.001 ? ' on' : ''}`}
                      onClick={() => applyRate(r)}
                    >
                      {fmtRate(r)}
                    </button>
                  ))}
                </div>
              </section>

              {p.onBufSec ? (
                <section className="ps-sec">
                  <div className="ps-title">
                    缓冲时间
                    <span className="ps-cur">{p.bufSec ?? 30} 秒</span>
                  </div>
                  <div className="ps-chips">
                    {BUF_OPTIONS.map((o) => (
                      <button
                        key={o.sec}
                        type="button"
                        className={`ps-chip${(p.bufSec ?? 30) === o.sec ? ' on' : ''}`}
                        title={o.desc}
                        onClick={() => p.onBufSec?.(o.sec)}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                  <div className="ps-desc">
                    分片流（m3u8）向前预缓冲的秒数，改动后立即生效；4K 高码率卡顿可调大，网络不稳时别选太大
                  </div>
                </section>
              ) : null}

              {p.onZoom ? (
                <section className="ps-sec">
                  <div className="ps-title">
                    画面缩放
                    <span className="ps-cur">
                      {ZOOM_OPTIONS.find((o) => o.id === (p.zoom ?? 'default'))?.label ?? '默认'}
                    </span>
                  </div>
                  <div className="ps-chips">
                    {ZOOM_OPTIONS.map((o) => (
                      <button
                        key={o.id}
                        type="button"
                        className={`ps-chip${(p.zoom ?? 'default') === o.id ? ' on' : ''}`}
                        title={o.desc}
                        onClick={() => p.onZoom?.(o.id)}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                  <div className="ps-desc">
                    {ZOOM_OPTIONS.find((o) => o.id === (p.zoom ?? 'default'))?.desc ?? ''}
                  </div>
                </section>
              ) : null}

              {p.onDecodeMode ? (
                <section className="ps-sec">
                  <div className="ps-title">
                    解码方式
                    <span className="ps-cur">{p.decodeMode === 'soft' ? '软解' : '硬解'}</span>
                  </div>
                  <div className="ps-chips">
                    {DECODE_OPTIONS.map((o) => (
                      <button
                        key={o.id}
                        type="button"
                        className={`ps-chip${(p.decodeMode ?? 'hard') === o.id ? ' on' : ''}`}
                        title={o.desc}
                        onClick={() => p.onDecodeMode?.(o.id)}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                  <div className="ps-desc">
                    {DECODE_OPTIONS.find((o) => o.id === (p.decodeMode ?? 'hard'))?.desc ?? ''}
                    {(p.decodeMode ?? 'hard') !== 'hard' ? '（改动后重启软件生效）' : ''}
                  </div>
                </section>
              ) : null}

              {p.onAiUpscale ? (
                <section className="ps-sec">
                  <div className="ps-title">
                    AI 超分 <span className="ps-cur">当前帧</span>
                  </div>
                  <div className="ps-ai-grid">
                    <button
                      type="button"
                      className="ps-ai-btn"
                      disabled={Boolean(p.aiUpscaleBusy)}
                      onClick={() => {
                        p.onAiUpscale?.('realcugan')
                        setSettingsOpen(false)
                      }}
                    >
                      <span>Real-CUGAN</span>
                      <em>动画</em>
                    </button>
                    <button
                      type="button"
                      className="ps-ai-btn"
                      disabled={Boolean(p.aiUpscaleBusy)}
                      onClick={() => {
                        p.onAiUpscale?.('realesrgan')
                        setSettingsOpen(false)
                      }}
                    >
                      <span>Real-ESRGAN</span>
                      <em>通用</em>
                    </button>
                  </div>
                  <div className="ps-desc">只处理暂停后的当前帧，输出 2 倍 PNG，不影响播放进度</div>
                </section>
              ) : null}

              <section className="ps-sec">
                <div className="ps-title">
                  实时信息{' '}
                  <span className="ps-cur">
                    {Object.values(statPrefs).filter(Boolean).length
                      ? `已开启 ${Object.values(statPrefs).filter(Boolean).length} 项`
                      : '全部关闭'}
                  </span>
                </div>
                <div className="ps-stats-grid">
                  {STAT_OPTIONS.map((opt) => {
                    const on = statPrefs[opt.key]
                    return (
                      <button
                        type="button"
                        key={opt.key}
                        aria-pressed={on}
                        aria-label={opt.label}
                        title={opt.desc}
                        className={`ps-chip${on ? ' on' : ''}`}
                        onClick={() => toggleStat(opt.key)}
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
                <div className="ps-opacity">
                  <div className="ps-opacity-head">
                    <span>不透明度</span>
                    <span className="ps-cur">{statOpacity}%</span>
                  </div>
                  <input
                    type="range"
                    min={20}
                    max={100}
                    step={5}
                    value={statOpacity}
                    style={{ '--pct': `${((statOpacity - 20) / 80) * 100}%` } as CSSProperties}
                    aria-label="实时信息不透明度"
                    onChange={(e) => changeStatOpacity(Number(e.target.value))}
                  />
                </div>
              </section>
            </div>
          </div>
        </>
      ) : null}

      {skipNote ? <div className="pb-skip-note">{skipNote}</div> : null}

      {/* 右键快进 80 秒按钮：设置本剧片头片尾跳过点（跨集沿用） */}
      {skipOpen ? (
        <>
          <div className="rate-mask" onMouseDown={() => setSkipOpen(false)} />
          <div className="rate-menu skip-menu" onMouseDown={stop} onClick={stop} onContextMenu={stop}>
            <div className="skip-menu-title">片头 / 片尾跳过点 · 当前 {fmtTime(time)}</div>
            <button type="button" className="skip-item" onClick={() => setSkipPoint('intro')}>
              把当前时间设为片头结束点
            </button>
            {typeof titleMem.intro === 'number' ? (
              <button type="button" className="skip-item muted" onClick={() => setSkipPoint('clearIntro')}>
                清除片头跳过点（{fmtTime(titleMem.intro)}）
              </button>
            ) : null}
            <button type="button" className="skip-item" onClick={() => setSkipPoint('outro')}>
              把当前时间设为片尾开始点
            </button>
            {typeof titleMem.outro === 'number' ? (
              <button type="button" className="skip-item muted" onClick={() => setSkipPoint('clearOutro')}>
                清除片尾跳过点（{fmtTime(titleMem.outro)}）
              </button>
            ) : null}
            <div className="skip-menu-hint">记住后本剧每集自动沿用；音量也会按剧单独记住</div>
          </div>
        </>
      ) : null}
      </div>
    </>,
    host
  )
}
