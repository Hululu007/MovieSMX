import { useEffect, useRef, type PointerEvent as RPointerEvent } from 'react'

/**
 * 自绘滚动条：原生滚动条没法把起点下移，会一直顶到「换一批」按钮那一行。
 * 索性藏掉原生条，右侧画一条胶囊轨道：拖动 thumb 也能滚。
 */
export function ScrollRail(): JSX.Element {
  const railRef = useRef<HTMLDivElement>(null)
  const thumbRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ y: number; st: number; travel: number; railH: number } | null>(null)

  useEffect(() => {
    const el = document.querySelector<HTMLElement>('.app-content')
    if (!el) return
    const thumb = thumbRef.current
    let raf = 0
    const sync = (): void => {
      raf = 0
      if (!thumb) return
      const sh = el.scrollHeight
      const vh = el.clientHeight
      const travel = sh - vh
      if (travel <= 4) {
        thumb.style.display = 'none'
        return
      }
      const h = Math.max(8, (vh / sh) * 100)
      const top = Math.min(100 - h, (el.scrollTop / travel) * (100 - h))
      thumb.style.display = ''
      thumb.style.height = `${h}%`
      thumb.style.top = `${top}%`
    }
    const schedule = (): void => {
      if (!raf) raf = requestAnimationFrame(sync)
    }
    sync()
    el.addEventListener('scroll', schedule, { passive: true })
    const ro = new ResizeObserver(schedule)
    ro.observe(el)
    const page = el.firstElementChild as HTMLElement | null
    if (page) ro.observe(page)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      el.removeEventListener('scroll', schedule)
      ro.disconnect()
    }
  }, [])

  const onDown = (e: RPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    const el = document.querySelector<HTMLElement>('.app-content')
    const rail = railRef.current
    if (!el || !rail) return
    e.preventDefault()
    dragRef.current = {
      y: e.clientY,
      st: el.scrollTop,
      travel: Math.max(1, el.scrollHeight - el.clientHeight),
      railH: Math.max(1, rail.clientHeight)
    }
    /* 拖动期间关掉全局 smooth，否则每次赋值 scrollTop 都会被浏览器平滑过渡，产生拖拽延迟 */
    el.style.scrollBehavior = 'auto'
    e.currentTarget.setPointerCapture(e.pointerId)
    e.currentTarget.classList.add('is-dragging')
  }

  const onMove = (e: RPointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current
    const el = document.querySelector<HTMLElement>('.app-content')
    if (!d || !el) return
    el.scrollTop = d.st + ((e.clientY - d.y) / d.railH) * d.travel
  }

  const onUp = (e: RPointerEvent<HTMLDivElement>): void => {
    if (!dragRef.current) return
    dragRef.current = null
    const el = document.querySelector<HTMLElement>('.app-content')
    if (el) el.style.scrollBehavior = ''
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    e.currentTarget.classList.remove('is-dragging')
  }

  return (
    <div className="scroll-rail" ref={railRef} aria-hidden>
      <div
        className="scroll-rail-thumb"
        ref={thumbRef}
        style={{ display: 'none' }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      />
    </div>
  )
}