import { useEffect, useRef, useState } from 'react'
import { Icon } from './Icon'
import { LookPanel } from './LookPop'

/** 右上角三个窗口按钮：自绘，跟顶栏同一行；最左边多一枚图钉做置顶 */
export function WinBar(): JSX.Element {
  const [maxed, setMaxed] = useState(false)
  const [pinned, setPinned] = useState(false)
  /** 个性化（外观与氛围）浮层 */
  const [lookOpen, setLookOpen] = useState(false)
  const lookRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.api.win.state().then((s) => {
      setMaxed(s.maximized || s.fullScreen)
      setPinned(Boolean(s.pinned))
    })
    return window.api.win.onState((s) => {
      setMaxed(s.maximized || s.fullScreen)
      setPinned(Boolean(s.pinned))
    })
  }, [])

  // 点浮层以外的地方 / 按 ESC 收起
  useEffect(() => {
    if (!lookOpen) return
    const onDown = (e: MouseEvent): void => {
      if (lookRef.current && !lookRef.current.contains(e.target as Node)) setLookOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setLookOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [lookOpen])

  return (
    <>
      {lookOpen ? <div className="look-mask" aria-hidden onMouseDown={() => setLookOpen(false)} /> : null}
      <div className="win-bar">
        <div className="look-wrap" ref={lookRef}>
          <button
            type="button"
            className={`win-btn pin look${lookOpen ? ' on' : ''}`}
            title="个性化（背景 / 底图 / 亮度）"
            aria-expanded={lookOpen}
            onClick={() => setLookOpen((v) => !v)}
          >
            <Icon name="shirt" size={14} />
          </button>
          {lookOpen ? (
            <div className="look-pop">
              <div className="look-pop-title">个性化</div>
              <LookPanel />
            </div>
          ) : null}
        </div>
        <button
          type="button"
          className={`win-btn pin${pinned ? ' on' : ''}`}
          title={pinned ? '取消置顶' : '置顶窗口（一直在最前面）'}
          onClick={() => void window.api.win.pin().then(setPinned)}
        >
          <Icon name="pin" size={14} />
        </button>
        <button type="button" className="win-btn" title="最小化" onClick={() => void window.api.win.min()}>
          <Icon name="window-min" size={14} />
        </button>
        <button
          type="button"
          className="win-btn"
          title={maxed ? '还原' : '最大化'}
          onClick={() => void window.api.win.max()}
        >
          <Icon name={maxed ? 'restore' : 'max'} size={13} />
        </button>
        <button type="button" className="win-btn close" title="关闭" onClick={() => void window.api.win.close()}>
          <Icon name="window-close" size={14} />
        </button>
      </div>
    </>
  )
}