import { useEffect, useState } from 'react'
import type { DlTask } from '@shared/types'

/*
 * 播放页右侧的下载抽屉。
 *
 * 以前点「打开下载列表」是整页跳走，播放器会被卸载，回来还得重新缓冲。
 * 这里改成从右边划出一块面板，播放器原样在底下放着，暂停/继续/删除都能就地操作。
 */

const STATUS: Record<string, string> = {
  wait: '排队中',
  run: '下载中',
  pause: '已暂停',
  done: '已完成',
  error: '出错',
  cancel: '已取消'
}

function pctOf(t: DlTask): number {
  if (t.status === 'done') return 100
  if (t.segTotal > 0) return Math.min(99, Math.round((t.segDone / t.segTotal) * 100))
  if (t.total > 0) return Math.min(99, Math.round((t.done / t.total) * 100))
  return 0
}

function fmtSize(n: number): string {
  if (!n) return '0 B'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = n
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024
    i += 1
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`
}

function fmtSpeed(n: number): string {
  return n > 0 ? `${fmtSize(n)}/s` : ''
}

export function DlDrawer(p: { onClose: () => void; onOpenPage: () => void }): JSX.Element {
  const [tasks, setTasks] = useState<DlTask[]>([])
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let alive = true
    const pull = (): void => {
      void window.api.dl
        .list()
        .then((s) => {
          if (alive) setTasks(s.tasks)
        })
        .catch(() => {
          /* 下一拍再说 */
        })
    }
    pull()
    const off = window.api.dl.onState((s) => {
      if (!alive) return
      const snap = s as { tasks?: DlTask[] } | null
      if (snap?.tasks) setTasks(snap.tasks)
    })
    const timer = window.setInterval(pull, 2000)
    // 让面板从右边滑进来
    const raf = window.requestAnimationFrame(() => setOpen(true))
    return () => {
      alive = false
      off()
      window.clearInterval(timer)
      window.cancelAnimationFrame(raf)
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') p.onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [p])

  const running = tasks.filter((t) => t.status === 'run' || t.status === 'wait').length

  return (
    <div className="dlp-mask" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <aside className={`dlp-panel${open ? ' open' : ''}`}>
        <header className="dlp-head">
          <div className="dlp-head-t">
            下载
            <span>{running ? `${running} 个进行中` : '当前没有进行中的任务'}</span>
          </div>
          <button type="button" className="dlp-x" onClick={p.onClose} title="关闭（Esc）">
            <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </header>

        <div className="dlp-list">
          {tasks.length ? (
            tasks.map((t) => {
              const pct = pctOf(t)
              return (
                <div key={t.id} className={`dlp-row is-${t.status}`}>
                  <div className="dlp-row-top">
                    <span className="dlp-name" title={t.file || t.title}>
                      {t.title}
                      {t.ep ? ` · ${t.ep}` : ''}
                    </span>
                    <span className="dlp-pct">{t.status === 'done' ? '100%' : `${pct}%`}</span>
                  </div>
                  <div className="dlp-meta">
                    {STATUS[t.status] ?? t.status}
                    {t.status === 'run' && t.speed > 0 ? ` · ${fmtSpeed(t.speed)}` : ''}
                    {t.status === 'done' ? ` · ${fmtSize(t.total || t.done)}` : ''}
                  </div>
                  <div className="dlp-bar">
                    <i style={{ width: `${pct}%` }} />
                  </div>
                  {t.status === 'error' && t.error ? <div className="dlp-err">{t.error}</div> : null}
                  <div className="dlp-acts">
                    {t.status === 'run' || t.status === 'wait' ? (
                      <button type="button" onClick={() => void window.api.dl.pause(t.id)}>
                        暂停
                      </button>
                    ) : null}
                    {t.status === 'pause' ? (
                      <button type="button" onClick={() => void window.api.dl.resume(t.id)}>
                        继续
                      </button>
                    ) : null}
                    {t.status === 'error' || t.status === 'cancel' ? (
                      <button type="button" onClick={() => void window.api.dl.retry(t.id)}>
                        重试
                      </button>
                    ) : null}
                    {t.status === 'done' && t.file ? (
                      <button type="button" onClick={() => void window.api.dl.reveal(t.id)}>
                        打开位置
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="danger"
                      onClick={() => {
                        void window.api.dl.cancel(t.id)
                        window.setTimeout(() => void window.api.dl.remove(t.id), 400)
                      }}
                    >
                      删除
                    </button>
                  </div>
                </div>
              )
            })
          ) : (
            <div className="dlp-empty">还没有下载任务。播放页点一下下载按钮就能加进来。</div>
          )}
        </div>

        <footer className="dlp-foot">
          <button type="button" onClick={() => void window.api.dl.reveal('')}>
            打开下载文件夹
          </button>
          <button type="button" onClick={p.onOpenPage}>
            去下载页
          </button>
        </footer>
      </aside>
    </div>
  )
}