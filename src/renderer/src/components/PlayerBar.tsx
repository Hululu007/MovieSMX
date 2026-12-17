import { useEffect, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type Artplayer from 'artplayer'
import type { AiUpscaleModel, UpscaleTier } from '@shared/types'
import { fmtTime } from '@/lib/format'
import { UPSCALE_OPTIONS } from '@/lib/anime4k/options'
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
  /** 4K 超分当前实时档位（关闭 / 性能 / 平衡 / 质量 / 真人 FSR1）；不传则不显示该按钮 */
  upscale?: UpscaleTier
  upscaleBusy?: boolean
  upscaleError?: string
  onUpscale?: (tier: UpscaleTier) => void
  /** 当前帧 AI 超分（Real-CUGAN / Real-ESRGAN）入口；不传则不显示菜单里的 AI 区 */
  onAiUpscale?: (model: AiUpscaleModel) => void
  aiUpscaleBusy?: boolean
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
  /** 当前倍速（0.1×–3×），点按钮弹小菜单自己选 */
  const [rate, setRate] = useState(1)
  const [rateOpen, setRateOpen] = useState(false)
  const [upscaleOpen, setUpscaleOpen] = useState(false)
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
    if (commit) art.currentTime = t
    return t
  }

  const onDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!playable) return
    draggingRef.current = true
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
    seekTo(e.clientX, true)
    setHintT(null)
  }

  /* 点空白也想收气泡；拖动中不走这里 */
  const onLeave = (): void => {
    if (!draggingRef.current) setHintT(null)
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

  /* 菜单开着时 Esc 收掉 */
  useEffect(() => {
    if (!rateOpen && !upscaleOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setRateOpen(false)
        setUpscaleOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [rateOpen, upscaleOpen])

  const applyRate = (r: number): void => {
    if (art) art.playbackRate = r
    setRate(r)
    setRateOpen(false)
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
    <div
      className={`player-bar${p.dock ? ' is-dock' : ''}${rateOpen || upscaleOpen ? ' is-menu-open' : ''}`}
      data-dock={p.dock ? '1' : '0'}
      onPointerDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onContextMenu={stop}
    >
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
        {hintT !== null ? (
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

        {/* 快进 80 秒：掐片头片尾用，一次跳一段 */}
        <button type="button" className="pb-btn pb-fwd80" onClick={() => skip(80)} {...tip('快进 80 秒')}>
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
                <svg viewBox="0 0 24 24" width={12.5} height={12.5} style={{ fill: 'currentColor' }}>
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

        <button
          type="button"
          className={`pb-btn pb-rate${rateOpen ? ' is-on' : ''}`}
          onClick={() => {
            setUpscaleOpen(false)
            setRateOpen((v) => !v)
          }}
          {...tip('播放速度')}
        >
          {fmtRate(rate)}
        </button>

        {p.onUpscale ? (
          <div className="pb-upscale-wrap">
            <button
              type="button"
              className={`pb-btn pb-upscale${(p.upscale ?? 'off') !== 'off' || upscaleOpen ? ' is-on' : ''}${p.upscaleBusy ? ' is-busy' : ''}`}
              onClick={() => {
                setRateOpen(false)
                setUpscaleOpen((v) => !v)
              }}
              {...tip(`4K 超分：${UPSCALE_OPTIONS.find((o) => o.id === (p.upscale ?? 'off'))?.name ?? '关闭'}`)}
            >
              4K
            </button>
            {upscaleOpen ? (
              <>
                <div className="rate-mask" onMouseDown={() => setUpscaleOpen(false)} />
                <div className="upscale-menu" onMouseDown={stop} onClick={stop} onContextMenu={stop}>
                  <div className="upscale-head">4K 超分</div>
                  {UPSCALE_OPTIONS.map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      className={`upscale-item${(p.upscale ?? 'off') === o.id ? ' on' : ''}`}
                      disabled={Boolean(p.upscaleBusy) && o.id !== 'off'}
                      onClick={() => {
                        p.onUpscale?.(o.id)
                        setUpscaleOpen(false)
                      }}
                    >
                      <span className="upscale-item-name">{o.name}</span>
                      <span className="upscale-item-desc">{o.desc}</span>
                    </button>
                  ))}
                  {p.onAiUpscale ? (
                    <>
                      <div className="upscale-sep" />
                      <div className="upscale-sub">AI 超分 · 当前帧</div>
                      <button
                        type="button"
                        className="upscale-ai-item"
                        disabled={Boolean(p.aiUpscaleBusy)}
                        onClick={() => {
                          p.onAiUpscale?.('realcugan')
                          setUpscaleOpen(false)
                        }}
                      >
                        <span className="upscale-ai-top">
                          <span>Real-CUGAN</span>
                          <span className="upscale-ai-tag">动画</span>
                        </span>
                        <span className="upscale-item-desc">
                          番剧 / 动画首选，线条更干净；首次使用自动下载模型
                        </span>
                      </button>
                      <button
                        type="button"
                        className="upscale-ai-item"
                        disabled={Boolean(p.aiUpscaleBusy)}
                        onClick={() => {
                          p.onAiUpscale?.('realesrgan')
                          setUpscaleOpen(false)
                        }}
                      >
                        <span className="upscale-ai-top">
                          <span>Real-ESRGAN</span>
                          <span className="upscale-ai-tag">通用</span>
                        </span>
                        <span className="upscale-item-desc">
                          真人 / 综合画面细节最丰富，速度较慢；首次使用自动下载模型
                        </span>
                      </button>
                      <div className="upscale-ai-note">
                        AI 超分只处理暂停后的当前一帧，输出 2 倍分辨率 PNG，不影响播放进度
                      </div>
                    </>
                  ) : null}
                  {p.upscaleBusy ? <div className="upscale-busy">正在准备该档位的画面效果…</div> : null}
                  {p.upscaleError ? <div className="upscale-err">{p.upscaleError}</div> : null}
                  <div className="upscale-foot">
                    画质增强基于 Anime4K 与 AMD FSR 1（MIT 协议）
                  </div>
                </div>
              </>
            ) : null}
          </div>
        ) : null}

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

      {/* 倍速小菜单：从底栏上方撑出来，点别处就收 */}
      {rateOpen ? (
        <>
          <div className="rate-mask" onMouseDown={() => setRateOpen(false)} />
          <div className="rate-menu" onMouseDown={stop} onClick={stop} onContextMenu={stop}>
            {RATES.map((r) => (
              <button
                key={r}
                type="button"
                className={`rate-item${Math.abs(rate - r) < 0.001 ? ' on' : ''}`}
                onClick={() => applyRate(r)}
              >
                {fmtRate(r)}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>,
    host
  )
}
