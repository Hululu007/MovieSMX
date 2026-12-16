import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react'

/**
 * 自绘滚动条：原生滚动条没法把起点下移，会一直顶到「换一批」按钮那一行。
 * 索性藏掉原生条，右侧画一条细轨道：起点放在分类栏底下，拖动 thumb 也能滚。
 */
export function ScrollRail(): JSX.Element {
  const [m, setM] = useState({ sh: 0, vh: 0, st: 0 })
  const railRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ y: number; st: number } | null>(null)

  useEffect(() => {
    const el = document.querySelector<HTMLElement>('.app-content')
    if (!el) return
    const update = (): void => setM({ sh: el.scrollHeight, vh: el.clientHeight, st: el.scrollTop })
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    /* 内容高度变化（封面陆续加载完）也刷新一次 thumb 比例 */
    const page = el.firstElementChild as HTMLElement | null
    if (page) ro.observe(page)
    return () => {
      el.removeEventListener('scroll', update)
      ro.disconnect()
    }
  }, [])

  const onDown = (e: RPointerEvent<HTMLDivElement>): void => {
    const el = document.querySelector<HTMLElement>('.app-content')
    if (!el) return
    dragRef.current = { y: e.clientY, st: el.scrollTop }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const onMove = (e: RPointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current
    const el = document.querySelector<HTMLElement>('.app-content')
    const rail = railRef.current
    if (!d || !el || !rail) return
    el.scrollTop = d.st + ((e.clientY - d.y) / Math.max(1, rail.clientHeight)) * el.scrollHeight
  }

  const onUp = (): void => {
    dragRef.current = null
  }

  const scrollable = m.sh > m.vh + 4
  const travel = Math.max(1, m.sh - m.vh)
  const h = Math.max(8, (m.vh / Math.max(1, m.sh)) * 100)
  const top = Math.min(100 - h, (m.st / travel) * (100 - h))

  return (
    <div className="scroll-rail" ref={railRef} aria-hidden>
      {scrollable ? (
        <div
          className="scroll-rail-thumb"
          style={{ height: `${h}%`, top: `${top}%` }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
        />
      ) : null}
    </div>
  )
}
