import { useEffect, useState } from 'react'
import type { DlTask } from '@shared/types'
import { Icon } from './Icon'

/*
 * 底栏「下载」按钮。
 *
 * 圆形进度环样式：一圈细环 + 向下箭头，没下载时低调透明；
 * 下载中蓝色进度沿圆环走，暂停/失败/完成分别换色，完成后显示对勾。
 * 点击逻辑不变：没下过 → 加入队列；下载中 → 暂停；暂停 → 继续；
 * 下完了 → 提示一句，不再重复建任务。右键始终打开右侧下载抽屉。
 */

/** 队列里挑出「当前这一集」的那条：先按集名精确匹配，单片再按「正片/空」兜一下 */
function pickTask(tasks: DlTask[], title?: string, ep?: string): DlTask | null {
  if (!title) return null
  const same = tasks.filter((t) => t.title === title)
  if (!same.length) return null
  const e = ep ?? ''
  const exact = same.find((t) => (t.ep ?? '') === e)
  if (exact) return exact
  const loose = same.find((t) => !t.ep && (!e || e === '正片'))
  if (loose) return loose
  // 老数据里可能堆了同片名的重复任务，优先拿还在跑的那条
  const rank = (t: DlTask): number =>
    t.status === 'run' ? 0 : t.status === 'wait' ? 1 : t.status === 'pause' ? 2 : t.status === 'done' ? 3 : 4
  return same.length ? [...same].sort((a, b) => rank(a) - rank(b))[0] : null
}

export function DlControls(p: {
  title?: string
  ep?: string
  onAdd: () => void
  /** 一句话提示，交给播放页那个浮层显示 */
  onNotice?: (text: string) => void
  onOpenList: () => void
}): JSX.Element {
  const [task, setTask] = useState<DlTask | null>(null)

  useEffect(() => {
    if (!p.title) {
      setTask(null)
      return
    }
    let alive = true
    const pull = (): void => {
      void window.api.dl
        .list()
        .then((s) => {
          if (alive) setTask(pickTask(s.tasks, p.title, p.ep))
        })
        .catch(() => {
          /* 队列还没起来，下一拍再说 */
        })
    }
    pull()
    const off = window.api.dl.onState((s) => {
      if (!alive) return
      const snap = s as { tasks?: DlTask[] } | null
      if (snap?.tasks) setTask(pickTask(snap.tasks, p.title, p.ep))
    })
    const timer = window.setInterval(pull, 3000)
    return () => {
      alive = false
      off()
      window.clearInterval(timer)
    }
  }, [p.title, p.ep])

  const pct = !task
    ? 0
    : task.status === 'done'
      ? 100
      : task.segTotal > 0
        ? Math.min(99, Math.round((task.segDone / task.segTotal) * 100))
        : task.total > 0
          ? Math.min(99, Math.round((task.done / task.total) * 100))
          : 0

  const toggle = async (): Promise<void> => {
    if (!task) {
      p.onAdd()
      return
    }
    if (task.status === 'run' || task.status === 'wait') {
      await window.api.dl.pause(task.id)
      p.onNotice?.('已暂停下载')
      return
    }
    if (task.status === 'pause') {
      await window.api.dl.resume(task.id)
      p.onNotice?.('继续下载')
      return
    }
    if (task.status === 'error' || task.status === 'cancel') {
      await window.api.dl.retry(task.id)
      p.onNotice?.('重新下载')
      return
    }
    p.onNotice?.('这一集已经下好了，右键可以打开下载列表')
  }

  const dlTip = !task
    ? '下载这一集（右键打开下载列表）'
    : task.status === 'run' || task.status === 'wait'
      ? `下载中 ${pct}%（点一下暂停，右键打开下载列表）`
      : task.status === 'pause'
        ? '已暂停（点一下继续）'
        : task.status === 'error'
          ? '下载失败（点一下重试）'
          : '已下载（右键打开下载列表）'

  const status = task?.status ?? 'idle'
  const ringR = 14.5
  const ringC = 2 * Math.PI * ringR

  return (
    <button
      type="button"
      className={`pb-btn pb-dlring is-${status}`}
      aria-label={dlTip}
      onClick={() => void toggle()}
      // 右键下载按钮：直接划出下载抽屉，播放不中断
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        p.onOpenList()
      }}
      data-tip={dlTip}
    >
      <svg className="pb-dl-svg" width="34" height="34" viewBox="0 0 36 36" aria-hidden="true">
        <circle className="pb-dl-track" cx="18" cy="18" r={ringR} />
        {task ? (
          <circle
            className="pb-dl-arc"
            cx="18"
            cy="18"
            r={ringR}
            strokeDasharray={ringC}
            strokeDashoffset={ringC * (1 - pct / 100)}
          />
        ) : null}
      </svg>
      {task?.status === 'done' ? (
        <Icon name="check" size={14} strokeWidth={2.8} className="pb-dl-arrow" />
      ) : (
        <svg
          className="pb-dl-arrow"
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 4.8v9.8" />
          <path d="m7.8 10.8 4.2 4.2 4.2-4.2" />
          <path d="M7.5 19h9" />
        </svg>
      )}
    </button>
  )
}