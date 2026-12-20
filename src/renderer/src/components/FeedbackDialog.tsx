import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '@/store'
import type { FeedbackKind } from '@shared/types'
import { Icon } from './Icon'

const FEEDBACK_KINDS: { id: FeedbackKind; label: string; hint: string }[] = [
  { id: 'bug', label: '问题反馈', hint: '哪里用不了、崩溃、显示不对' },
  { id: 'feature', label: '功能建议', hint: '希望增加或改进的功能' },
  { id: 'other', label: '其他', hint: '想对开发者说的话' }
]

/** 顶栏「意见反馈」弹窗：样式与更新弹窗保持一致 */
export function FeedbackDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const version = useStore((s) => s.info?.version)
  const [kind, setKind] = useState<FeedbackKind>('bug')
  const [content, setContent] = useState('')
  const [contact, setContact] = useState('')
  const [sending, setSending] = useState(false)
  const [doneId, setDoneId] = useState('')
  const [error, setError] = useState('')
  const trimmed = content.trim()
  const canSubmit = trimmed.length >= 2 && !sending

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const submit = useCallback(async () => {
    if (sending || trimmed.length < 2) return
    setSending(true)
    setError('')
    setDoneId('')
    try {
      const r = await window.api.feedback.submit({ kind, content: trimmed, contact: contact.trim() })
      if (r.ok) {
        setDoneId(r.id || '已收到')
        setContent('')
        setContact('')
      } else {
        setError(r.error || '提交失败，内容已保留，稍后再试')
      }
    } catch {
      setError('提交失败，内容已保留，稍后再试')
    } finally {
      setSending(false)
    }
  }, [sending, trimmed, kind, contact])

  return createPortal(
    <div className="upd-mask" onClick={onClose}>
      <div className="fb-dialog" onClick={(e) => e.stopPropagation()}>
        <header className="upd-head">
          <h3>意见反馈</h3>
          <button type="button" className="upd-x" aria-label="关闭" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </header>
        <div className="fb-dialog-body">
          <div className="fb-kinds" role="tablist" aria-label="反馈类型">
            {FEEDBACK_KINDS.map((k) => (
              <button
                key={k.id}
                type="button"
                role="tab"
                aria-selected={kind === k.id}
                className={kind === k.id ? 'fb-kind active' : 'fb-kind'}
                title={k.hint}
                onClick={() => {
                  setKind(k.id)
                  setError('')
                  setDoneId('')
                }}
              >
                {k.label}
              </button>
            ))}
          </div>
          <textarea
            className="fb-input"
            rows={6}
            maxLength={2000}
            autoFocus
            value={content}
            onChange={(e) => {
              setContent(e.target.value)
              if (error) setError('')
              if (doneId) setDoneId('')
            }}
            placeholder="尽量写清楚：在哪个页面、做了什么操作、看到了什么。可以附上片名或设置项，方便定位。"
          />
          <div className="fb-meta-row">
            <input
              className="fb-contact"
              type="text"
              maxLength={80}
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              placeholder="联系方式（选填，QQ / 邮箱，方便回复你）"
            />
            <span className="fb-count">{content.length}/2000</span>
          </div>
          <div className="fb-actions">
            <span className="fb-note muted">会自动附带版本 v{version ?? '—'} 和系统信息，不包含账号与播放记录。</span>
            <button type="button" className="btn btn-sm btn-primary" disabled={!canSubmit} onClick={() => void submit()}>
              {sending ? '提交中…' : '提交反馈'}
            </button>
          </div>
          {error ? <div className="fb-error">{error}</div> : null}
          {doneId ? <div className="fb-done">已收到，感谢反馈！反馈编号：{doneId}</div> : null}
        </div>
      </div>
    </div>,
    document.body
  )
}