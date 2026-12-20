import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type Artplayer from 'artplayer'
import type { DanmakuItem } from '@shared/types'
import { dmArea } from '@/lib/danmaku'

interface Props {
  art: Artplayer | null
  items: DanmakuItem[]
  enabled: boolean
  opacity: number
  /** 显示区域：占画面高度的比例，0.25~1 */
  area: number
  /** 字号 px */
  fontSize: number
  /** 行间距倍数 */
  lineGap: number
  /** 滚动速度 px / 秒，越大越快 */
  speed: number
  /** 防重叠：一条轨道的上一条尾巴进了画面才接新的，不去糊成一坨 */
  noOverlap: boolean
  /** 画面贴底后顶部黑带的高度（px）；给了就整层挪进黑带，只占画面之外 */
  band?: number | null
}

interface Live {
  el: HTMLSpanElement
  /** 当前左缘 x（px，相对弹幕层） */
  x: number
  /** 宽度 */
  w: number
  lane: number
}

/**
 * 迟到超过这个秒数的弹幕直接丢，不再排队补放。
 * 拖动进度条、卡顿、后台切回来都会一次性涌进一堆"该在几秒前出现"的弹幕，
 * 补放的结果就是它们在当前时刻挤成一坨、并且一直往后排，时间轴越拖越长。
 */
const LATE_WINDOW = 1.2
/** 一帧最多放几条，避免跳转瞬间把整屏轨道一次塞满 */
const MAX_PER_TICK = 6
/** 首尾之间留一点缝，贴着边也算糊在一起 */
const MIN_GAP = 30

/** 从待放里随机抽 n 条（保持原有时间顺序）：轨道不够时按用户要的「拥挤就随机丢一部分」 */
function sampleKeepOrder<T>(arr: T[], n: number): T[] {
  if (arr.length <= n) return arr
  const idx = new Set<number>()
  while (idx.size < n) idx.add(Math.floor(Math.random() * arr.length))
  return [...idx].sort((a, b) => a - b).map((i) => arr[i])
}

/**
 * 弹幕层。
 *
 * 位置自己算、位置自己推（rAF 驱动 transform），不用 CSS animation，
 * 这样「每条弹幕此刻在哪儿、尾巴到没到边界」都是可读的真值，
 * 排轨道不用靠估算时长，不会出现「全屏只剩一条」或者「一堆糊在同一行」。
 *
 * 不重叠的判定：同一轨道里最靠右那条的尾巴离开了右边界（留 MIN_GAP），
 * 新的一条才从右边进场。所有弹幕速度一致，进场后间距恒定，不会追尾。
 * 轨道全占着就把这条挂起，等空出来再放（最多等 4 秒）。
 */
export function Danmaku({
  art,
  items,
  enabled,
  opacity,
  area,
  fontSize,
  lineGap,
  speed,
  noOverlap,
  band
}: Props): JSX.Element {
  const layerRef = useRef<HTMLDivElement>(null)
  const ptrRef = useRef(0)
  const liveRef = useRef<Live[]>([])

  // 换集/换片：从头开始
  useEffect(() => {
    ptrRef.current = 0
    liveRef.current = []
    layerRef.current?.replaceChildren()
  }, [items])

  useEffect(() => {
    const layer = layerRef.current
    if (!layer) return
    layer.replaceChildren()
    liveRef.current = []
    ptrRef.current = 0
    if (!art || !enabled || items.length === 0) return

    const wantLaneH = Math.max(14, Math.round(fontSize * lineGap))
    /*
     * 贴底模式下弹幕区就是画面上方那条黑带，行距要看黑带高度自己定：
     * 先按期望行距算能放几行，再把黑带均分下去，最后一行刚好贴到黑带底边 ——
     * 窗口拉方、拉扁、拉宽，弹幕都能把这块塞满，不受「显示区域」那个百分比影响。
     * 均分后如果比「字不叠在一起」的下限还窄，就把行数减一档再均分，
     * 保证既不重叠、也不在底边留一条空。
     */
    const bandH = band && band > 0 ? band : 0
    let bandLanes = 0
    let laneH = wantLaneH
    if (bandH > 0) {
      bandLanes = Math.max(3, Math.floor(bandH / Math.min(wantLaneH, 44)))
      const minLane = Math.max(14, Math.round(fontSize * 1.15))
      if (bandH / bandLanes < minLane) bandLanes = Math.max(1, Math.floor(bandH / minLane))
      laneH = Math.max(14, Math.round(bandH / bandLanes))
    }
    const spd = Math.max(40, speed)
    /** 每条轨道上一次被用到的时刻，挑轨道时优先最久没用过的 */
    const laneUse: number[] = []
    let raf = 0
    let alive = true
    let lastTs = performance.now()
    let prevT = -1

    const clearAll = (): void => {
      layer.replaceChildren()
      liveRef.current = []
      laneUse.length = 0
    }

    /** 显示区的基准高度：按父容器高度 × 显示区域算，窗口缩放会跟着变，只用来定轨道数 */
    const baseH = (): number => {
      // 贴底模式整层就占那条黑带，不参与撑高
      if (band) return Math.round(layer.getBoundingClientRect().height)
      const ph = layer.parentElement?.getBoundingClientRect().height ?? 0
      if (ph > 0) return Math.round(ph * dmArea(area) * 0.74)
      return Math.round(layer.getBoundingClientRect().height)
    }

    const availH = (): number => baseH()

    const laneCount = (): number => {
      const h = availH()
      const n = Math.floor(h / laneH)
      // 显示区域调到最小（10%）时就那么点高，硬塞三行会被自己的 overflow 裁掉，留一行就够
      return Math.max(1, n)
    }

    /** 某条轨道上最靠右的那条弹幕的尾巴位置；空轨道返回 -Infinity */
    const laneTail = (lane: number): number => {
      let tail = -Infinity
      for (const l of liveRef.current) {
        if (l.lane !== lane) continue
        const r = l.x + l.w
        if (r > tail) tail = r
      }
      return tail
    }

    /** 现在能接新弹幕的轨道，按「最久没用过」排在前面 */
    const freeLanes = (): number[] => {
      const n = laneCount()
      const cw = layer.clientWidth
      const out: number[] = []
      for (let i = 0; i < n; i++) {
        if (laneTail(i) <= cw - MIN_GAP) out.push(i)
      }
      out.sort((a, b) => (laneUse[a] ?? 0) - (laneUse[b] ?? 0))
      return out
    }

    /** 把一条弹幕钉在指定轨道上；量不出宽度（字体没就绪）就当失败 */
    const spawnOn = (item: DanmakuItem, lane: number): boolean => {
      const el = document.createElement('span')
      el.className = 'dm-item'
      el.textContent = item.text
      el.style.fontSize = `${fontSize}px`
      if (item.color) el.style.color = item.color
      // 先藏起来量宽度，免得量完再挪位置闪一下
      el.style.visibility = 'hidden'
      layer.appendChild(el)

      const w = el.offsetWidth
      if (w <= 0) {
        el.remove()
        return false
      }

      const x = layer.clientWidth + 2
      el.style.top = `${lane * laneH}px`
      el.style.transform = `translate3d(${x}px, 0, 0)`
      el.style.visibility = ''
      laneUse[lane] = performance.now()
      liveRef.current.push({ el, x, w, lane })
      return true
    }

    const advance = (dt: number): void => {
      const next: Live[] = []
      for (const l of liveRef.current) {
        l.x -= spd * dt
        if (l.x + l.w < -8) {
          l.el.remove()
          continue
        }
        l.el.style.transform = `translate3d(${l.x}px, 0, 0)`
        next.push(l)
      }
      liveRef.current = next
    }

    /**
     * 弹幕优先于画面：窗口拉矮时轨道数会跟着变少，但屏幕上的弹幕一条都不许被裁掉。
     * 层高按「基准高」和「最下面那条弹幕的底边」取大的那个 —— 窗口缩小时层自己长高，
     * 撑到已有弹幕都露出来为止，代价是往下多压一点画面（这正是要的优先级）。
     */
    let curH = 0
    const fitLayer = (): void => {
      if (band) return
      let deep = 0
      for (const l of liveRef.current) {
        const bottom = (l.lane + 1) * laneH
        if (bottom > deep) deep = bottom
      }
      const want = Math.max(baseH(), deep)
      if (want !== curH) {
        layer.style.height = `${want}px`
        curH = want
      }
    }

    const seekIndex = (t: number): number => {
      let lo = 0
      let hi = items.length - 1
      let res = items.length
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (items[mid].time >= t) {
          res = mid
          hi = mid - 1
        } else lo = mid + 1
      }
      return res
    }

    const tick = (ts: number): void => {
      if (!alive) return
      const dt = Math.min(0.12, Math.max(0, (ts - lastTs) / 1000))
      lastTs = ts

      const v = art.video
      const playing = !v.paused && !v.ended
      const t = v.currentTime

      if (prevT < 0 || t < prevT - 1.5 || t > prevT + 3) {
        // 拖进度：清屏，从新位置往后接（不把跳过区间的弹幕补放出来）
        ptrRef.current = seekIndex(t)
        clearAll()
      } else if (playing) {
        /*
         * 把这一帧「已经到点」的弹幕收出来：
         * 迟太多的直接扔，不排队；剩下的按轨道空位放，放不下的随机丢一部分。
         * 这样拖进度、卡顿、切后台回来都不会出现「一堆弹幕在当前位置挤成一团、
         * 还一直往后排」—— 该出现的那几秒放完就翻篇。
         */
        const due: DanmakuItem[] = []
        while (ptrRef.current < items.length && items[ptrRef.current].time <= t) {
          const item = items[ptrRef.current]
          ptrRef.current++
          if (item.time < t - LATE_WINDOW) continue
          due.push(item)
        }

        if (due.length) {
          let lanes = freeLanes()
          // 关掉防重叠时，轨道全满也允许硬塞一条到最空的那条
          if (!noOverlap && lanes.length === 0) {
            let best = 0
            let bestTail = Infinity
            for (let i = 0; i < laneCount(); i++) {
              const tl = laneTail(i)
              if (tl < bestTail) {
                bestTail = tl
                best = i
              }
            }
            lanes = [best]
          }
          const cap = Math.min(MAX_PER_TICK, lanes.length)
          if (cap > 0) {
            const chosen = sampleKeepOrder(due, cap)
            for (let i = 0; i < chosen.length; i++) {
              const lane = lanes[i]
              if (lane === undefined) break
              spawnOn(chosen[i], lane)
            }
          }
        }
      }

      if (playing) advance(dt)
      fitLayer()

      // 排查用：轨道数 / 屏上条数 / 这一帧丢掉多少（due - 放进来的）
      layer.dataset.stat = `${laneCount()}|${liveRef.current.length}|${noOverlap ? 'n' : 'f'}`

      prevT = t
      raf = requestAnimationFrame(tick)
    }

    raf = requestAnimationFrame(tick)
    return () => {
      alive = false
      cancelAnimationFrame(raf)
      clearAll()
    }
  }, [art, items, enabled, fontSize, lineGap, speed, noOverlap, area, band])

  /*
   * 弹幕层必须和 PlayerBar 一样挂进 .art-video-player：
   * 全屏是对播放器根节点 requestFullscreen 的，浏览器只渲染全屏元素自己的子树，
   * 弹幕层留在外面的 .player-page 下，一点全屏就被挡在顶层后面，看起来就是弹幕全没了。
   */
  const host: Element | null = art
    ? ((art as unknown as { template?: { $player?: HTMLElement | null } }).template?.$player ?? null)
    : null

  const layer = (
    <div
      ref={layerRef}
      className={`dm-layer${band ? ' is-band' : ''}`}
      style={
        band
          ? { opacity, top: 0, height: `${band}px` }
          : { opacity, height: `${dmArea(area) * 74}%` }
      }
      // 留个口子给排查用：on:条数 = 正在放，off:条数 = 没开或没取到
      data-dm={`${enabled ? 'on' : 'off'}:${items.length}`}
      aria-hidden
    />
  )

  return host ? createPortal(layer, host) : <></>
}
