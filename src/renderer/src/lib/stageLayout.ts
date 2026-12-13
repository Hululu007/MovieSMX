/**
 * 播放页的画面几何：给定窗口可用区、视频原始宽高、以及「画面下移」开关，
 * 算出视频该多高、往下挪多少、顶上给弹幕留多高的一条带。
 *
 * 这段以前散在 Player.tsx 的 effect 里，混着 DOM 测量、窗口加高和 Artplayer 事件，
 * 一出问题只能靠肉眼截图猜。抽成纯函数以后，方窗 / 竖窗 / 矮窗这些边界能用用例钉死。
 *
 * 注意：这里只算数，不碰 DOM。参数单位都是 CSS px。
 */

export interface StageInput {
  /** 画面的可用宽（不含滚动条，实际就是 Artplayer 容器宽） */
  w: number
  /** 画面的可用高（dock 黑条模式下要减掉底栏那一条） */
  h: number
  /** 视频原始宽（0 = 元数据还没到） */
  vw: number
  /** 视频原始高 */
  vh: number
  /** 画面下移（给弹幕让位）开关 */
  shift: boolean
}

export interface StageOutput {
  /** false = 这一帧别动视频，元数据还没到或者可用区是负的 */
  sync: boolean
  /** 视频高度（px）；0 表示恢复成不用写死高度 */
  videoH: number
  /** 视频往下挪多少（px） */
  videoY: number
  /** 顶部留给弹幕的带高（px）；null = 不开启下移，弹幕照旧在画面上跑 */
  band: number | null
}

/** 弹幕带最矮 96px、最高 240px，取可用区 18% 落在这区间里 */
const BAND_MIN = 96
const BAND_MAX = 240
const BAND_RATIO = 0.18
/** 空间不够时退让：最多占可用区 32% */
const BAND_SQUEEZE_RATIO = 0.32

export function computeStage(input: StageInput): StageOutput {
  const { w, h, vw, vh, shift } = input

  if (!shift) {
    // 不下移：视频吃满可用区，不加位移，也不留弹幕带
    return { sync: true, videoH: h > 0 ? h : 0, videoY: 0, band: null }
  }
  if (!vw || !vh || h <= 0 || w <= 0) {
    // 元数据没到或者容器还没量出来：这一帧什么都别改，等下一次 apply
    return { sync: false, videoH: 0, videoY: 0, band: null }
  }

  // contain 之后画面在可用区里真实占的高度
  const nat = Math.round(vh * Math.min(w / vw, h / vh))
  const free = Math.max(0, h - nat)
  const want = Math.max(BAND_MIN, Math.min(BAND_MAX, Math.round(h * BAND_RATIO)))
  // 上下的黑边够宽就把整条都让给弹幕，不够就按比例硬挤一条
  const band = free >= want ? free : Math.min(want, Math.round(h * BAND_SQUEEZE_RATIO))

  return { sync: true, videoH: h - band, videoY: band, band }
}

/** dock 黑条模式下窗口要往下加高多少（最大化/全屏加不了，由 IPC 那边挡回去） */
export function dockPad(dock: boolean, barH: number): number {
  if (!dock) return 0
  return Math.max(0, Math.round(barH))
}
