import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/**
 * 把列表页的顶部按钮栏挂到 #catbar-host（滚动容器外面的固定层），
 * 并实时把栏高写进 --catbar-h，供页面顶部占位和 FrostBand 使用。
 */
export function CatBarPortal({
  children,
  className = ''
}: {
  children: ReactNode
  className?: string
}): JSX.Element | null {
  const [host, setHost] = useState<HTMLElement | null>(null)
  const barRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    setHost(document.getElementById('catbar-host'))
  }, [])

  useEffect(() => {
    const el = barRef.current
    if (!el) return
    const sync = (): void => {
      document.documentElement.style.setProperty('--catbar-h', `${Math.round(el.offsetHeight)}px`)
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => {
      ro.disconnect()
      document.documentElement.style.removeProperty('--catbar-h')
    }
  }, [host])

  if (!host) return null
  return createPortal(
    <div className={`cat-bar${className ? ` ${className}` : ''}`} ref={barRef}>
      {children}
    </div>,
    host
  )
}