import { useEffect, useState } from 'react'
import { Icon } from './Icon'

/**
 * 点关闭时的确认框：和软件同一套深色风格，不用系统灰框。
 * 主进程问一句，这里回一句；勾了「记住」就按这次选择写进 window.json。
 */
export function CloseConfirm(): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const [remember, setRemember] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    return window.api.win.onCloseRequest(() => {
      setRemember(false)
      setBusy(false)
      setOpen(true)
    })
  }, [])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
      if (e.key === 'Enter') void answer('exit')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const answer = async (action: 'exit' | 'tray'): Promise<void> => {
    if (busy) return
    setBusy(true)
    setOpen(false)
    await window.api.win.answerClose(action, remember)
  }

  if (!open) return null

  return (
    <div className="confirm-mask" role="dialog" aria-modal="true" aria-label="关闭 MovieSMX">
      <div className="confirm-box">
        <div className="confirm-icon">
          <Icon name="power" size={18} />
        </div>
        <div className="confirm-copy">
          <h3 className="confirm-title">要退出 MovieSMX 吗？</h3>
          <p className="confirm-sub">
            缩到托盘后不会中断下载和弹幕服务，点托盘图标随时回来。
          </p>
        </div>
        <label className="confirm-remember">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
          />
          <span>记住我的选择，以后不再问</span>
        </label>
        <div className="confirm-actions">
          <button type="button" className="btn" onClick={() => setOpen(false)}>
            取消
          </button>
          <button type="button" className="btn" onClick={() => void answer('tray')}>
            <Icon name="window-min" size={13} /> 缩到托盘
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void answer('exit')}>
            退出程序
          </button>
        </div>
      </div>
    </div>
  )
}
