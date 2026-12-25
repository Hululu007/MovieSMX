import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { Icon } from './Icon'
import { toast, updateSettings, useStore } from '@/store'

export type LibraryModeStage = 0 | 1 | 2

/** 空壳模式开关状态与双确认流程，设置页和 NAS 片库共用 */
export function useLibraryModeControl(): {
  on: boolean
  stage: LibraryModeStage
  setStage: (stage: LibraryModeStage) => void
  busy: boolean
  enterLibraryMode: () => Promise<void>
  exitLibraryMode: () => Promise<void>
} {
  const settings = useStore((s) => s.settings)
  const navigate = useNavigate()
  const [stage, setStage] = useState<LibraryModeStage>(0)
  const [busy, setBusy] = useState(false)
  const on = settings.libraryMode === true

  async function enterLibraryMode(): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      await updateSettings({ libraryMode: true })
      setStage(0)
      toast('已开启空壳模式')
      navigate('/')
    } finally {
      setBusy(false)
    }
  }

  async function exitLibraryMode(): Promise<void> {
    await updateSettings({ libraryMode: false })
    toast('已退出空壳模式，恢复在线找片')
    navigate('/')
  }

  return { on, stage, setStage, busy, enterLibraryMode, exitLibraryMode }
}

/** 开启空壳模式的两次确认弹窗 */
export function LibraryModeDialogs({
  stage,
  busy,
  onCancel,
  onBack,
  onNext,
  onConfirm
}: {
  stage: LibraryModeStage
  busy: boolean
  onCancel: () => void
  onBack: () => void
  onNext: () => void
  onConfirm: () => void
}): JSX.Element | null {
  if (!stage) return null
  return createPortal(
    <div
      className="confirm-mask"
      role="dialog"
      aria-modal="true"
      aria-label={stage === 1 ? '开启空壳模式' : '确认开启空壳模式'}
      onClick={() => {
        if (!busy) onCancel()
      }}
    >
      <div className="confirm-box libmode-confirm-box" onClick={(e) => e.stopPropagation()}>
        <div className="confirm-icon">
          <Icon name={stage === 1 ? 'layers' : 'alert'} size={18} />
        </div>
        <div className="confirm-copy">
          <h3 className="confirm-title">{stage === 1 ? '开启空壳模式？' : '再确认一次'}</h3>
          {stage === 1 ? (
            <>
              <p className="confirm-sub">开启后，首页和侧栏会切换为空壳模式界面：</p>
              <ul className="libmode-list">
                <li>首页换成「我的片库」，只显示本地视频和 NAS 片库</li>
                <li>侧栏隐藏在线找片、电视直播、豆瓣、Bangumi 等入口</li>
                <li>不会删除订阅、收藏、观看历史和其他设置，随时可以退出</li>
              </ul>
            </>
          ) : (
            <p className="confirm-sub">
              确认后界面会立即切换到「我的片库」。之后可以在「设置 → 播放与界面」点「退出空壳模式」，恢复原来的在线首页。
            </p>
          )}
        </div>
        <div className="confirm-actions">
          {stage === 2 ? (
            <button type="button" className="btn" disabled={busy} onClick={onBack}>
              返回
            </button>
          ) : (
            <button type="button" className="btn" disabled={busy} onClick={onCancel}>
              取消
            </button>
          )}
          {stage === 1 ? (
            <button type="button" className="btn btn-primary" onClick={onNext}>
              下一步
            </button>
          ) : (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={onConfirm}>
              {busy ? '正在开启…' : '确认开启'}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}