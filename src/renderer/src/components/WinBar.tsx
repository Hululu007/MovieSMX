import { useEffect, useState } from 'react'
import { Icon } from './Icon'

/** 右上角三个窗口按钮：自绘，跟顶栏同一行；最左边多一枚图钉做置顶 */
export function WinBar(): JSX.Element {
  const [maxed, setMaxed] = useState(false)
  const [pinned, setPinned] = useState(false)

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

  return (
    <div className="win-bar">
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
  )
}
