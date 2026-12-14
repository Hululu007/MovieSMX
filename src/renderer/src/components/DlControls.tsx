import { useEffect, useState } from 'react'
import type { DlTask } from '@shared/types'
import { CtxMenu } from './CtxMenu'
import type { CtxItem } from './CtxMenu'

/*
 * 底栏「下载」那组控件。
 *
 * 左边一块进度（跑起来才出现），右边是下载按钮本身——按钮同时是开关：
 * 没下过 → 点一下加入队列；正在下 → 点一下暂停；暂停中 → 点一下继续；
 * 下完了 → 只提示一句，不再重复建任务。
 * 进度块左键不跳页（跳页会把播放器卸掉，回来得重新缓冲），要跳走只能走右键菜单。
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

const DOWN_PATH = '<path d="M12 4v11"/><path d="m7 11.5 5 5 5-5"/><path d="M5 20h14"/>'

export function DlControls(p: {
  title?: string
  ep?: string
  onAdd: () => void
  /** 一句话提示，交给播放页那个浮层显示 */
  onNotice?: (text: string) => void
  onOpenList: () => void
}): JSX.Element {
  const [task, setTask] = useState<DlTask | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)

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
  const text = !task
    ? ''
    : task.status === 'done'
      ? '已下载'
      : task.status === 'pause'
        ? '已暂停'
        : task.status === 'error'
          ? '下载失败'
          : task.status === 'wait'
            ? '排队中'
            : `${pct}%`
  const showBar = !!task && (task.status === 'run' || task.status === 'wait' || task.status === 'pause')
  const doneFile = task && task.status === 'done' && task.file ? task.file : ''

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
    p.onNotice?.('这一集已经下好了，右键进度可以打开文件夹')
  }

  const items: CtxItem[] = task
    ? [
        {
          label: doneFile ? '在文件夹中显示' : '打开下载文件夹',
          onClick: () => void window.api.dl.reveal(doneFile ? task.id : '')
        },
        ...(doneFile
          ? [{ label: '复制文件路径', onClick: () => void navigator.clipboard.writeText(doneFile) }]
          : []),
        ...(task.status === 'run' || task.status === 'wait'
          ? [{ label: '暂停下载', onClick: () => void window.api.dl.pause(task.id) }]
          : []),
        ...(task.status === 'pause'
          ? [{ label: '继续下载', onClick: () => void window.api.dl.resume(task.id) }]
          : []),
        ...(task.status === 'error' || task.status === 'cancel'
          ? [{ label: '重新下载', onClick: () => void window.api.dl.retry(task.id) }]
          : []),
        {
          label: '删除下载',
          danger: true,
          onClick: () => {
            void window.api.dl.cancel(task.id)
            window.setTimeout(() => {
              void window.api.dl.remove(task.id)
              setTask(null)
            }, 400)
          }
        },
        { label: '打开下载列表', onClick: p.onOpenList }
      ]
    : []

  const dlTip = !task
    ? '下载这一集'
    : task.status === 'run' || task.status === 'wait'
      ? `下载中 ${pct}%（点一下暂停）`
      : task.status === 'pause'
        ? '已暂停（点一下继续）'
        : task.status === 'error'
          ? '下载失败（点一下重试）'
          : '已下载'

  return (
    <>
      {task ? (
        <button
          type="button"
          className={`pb-btn pb-dlchip is-${task.status}`}
          aria-label={`下载进度 ${text}`}
          // 左键单击召唤菜单、再点一下收起；右键只挡掉系统菜单
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            if (menu) {
              setMenu(null)
              return
            }
            const rect = e.currentTarget.getBoundingClientRect()
            // 菜单摆在进度块上方偏左，别把自己盖住（底栏就在窗口最底下，只能往上弹）
            setMenu({
              x: Math.round(rect.left - 110),
              y: Math.round(rect.top - (items.length * 34 + 10) - 8)
            })
          }}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
          }}
        >
          <span>{text}</span>
          {showBar ? (
            <i>
              <b style={{ width: `${pct}%` }} />
            </i>
          ) : null}
        </button>
      ) : null}

      <button
        type="button"
        className={`pb-btn pb-dl${task && (task.status === 'run' || task.status === 'wait') ? ' is-on' : ''}`}
        onClick={() => void toggle()}
        // 右键下载按钮：直接划出下载抽屉，播放不中断
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          p.onOpenList()
        }}
        data-tip={dlTip}
      >
        <svg
          viewBox="0 0 24 24"
          width={18}
          height={18}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <g dangerouslySetInnerHTML={{ __html: DOWN_PATH }} />
        </svg>
      </button>

      {menu ? <CtxMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} /> : null}
    </>
  )
}