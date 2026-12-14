import { useEffect, useMemo, useState } from 'react'
import { Icon } from './Icon'

/*
 * 点底栏「下载」先出这个弹窗，不直接开下。
 *
 * 以前点一下就默默建任务，想下第二集还得去选集抽屉里勾；现在弹窗里把当前集和后面几集
 * 一次列全，默认勾上正在看的这一集，全选/单选都在这一层，落盘目录也能当场换。
 */
export function DlPickDialog(p: {
  title: string
  episodes: { name: string }[]
  /** 当前正在看的集号（0 起） */
  current: number
  onClose: () => void
  onConfirm: (picked: number[], dir: string) => void | Promise<void>
}): JSX.Element {
  /* 只列当前集到最后一集：前面的都看过了，再下也不常干 */
  const list = useMemo(() => {
    const from = Math.max(0, Math.min(p.current, p.episodes.length - 1))
    return p.episodes.map((_e, i) => i).slice(from)
  }, [p.episodes, p.current])

  const [sel, setSel] = useState<number[]>([p.current])
  const [dir, setDir] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    void window.api.dl
      .dir()
      .then((d) => {
        if (alive) setDir(d)
      })
      .catch(() => {
        /* 拿不到就先空着，确定时再让主进程按默认目录落 */
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') p.onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [p])

  const allPicked = list.length > 0 && list.every((i) => sel.includes(i))
  const toggle = (i: number): void =>
    setSel((prev) => (prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i]))

  const confirm = async (): Promise<void> => {
    if (!sel.length || busy) return
    setBusy(true)
    try {
      await p.onConfirm([...sel].sort((a, b) => a - b), dir)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="dlpick-mask" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="dlpick-box">
        <header className="dlpick-head">
          <div>
            <div className="dlpick-title">下载 · {p.title || '未命名'}</div>
            <div className="dlpick-sub">
              正在播放 第{String(p.current + 1).padStart(2, '0')}集，共 {p.episodes.length} 集
            </div>
          </div>
          <button type="button" className="dlpick-x" onClick={p.onClose} title="关闭（Esc）">
            <Icon name="close" size={15} strokeWidth={2} />
          </button>
        </header>

        <div className="dlpick-bar">
          <button
            type="button"
            className="dl-mini"
            onClick={() => setSel(allPicked ? [] : [...list])}
          >
            {allPicked ? '取消全选' : '全选'}
          </button>
          <span>已选 {sel.length} 集</span>
        </div>

        <div className="dlpick-list">
          {list.map((i) => {
            const on = sel.includes(i)
            return (
              <button
                type="button"
                key={`${p.episodes[i].name}-${i}`}
                className={`dlpick-item${on ? ' is-on' : ''}${i === p.current ? ' is-now' : ''}`}
                onClick={() => toggle(i)}
                title={p.episodes[i].name}
              >
                <i className={`ep-chk${on ? ' on' : ''}`} role="checkbox" aria-checked={on} />
                <span className="dlpick-name">{p.episodes[i].name}</span>
                {i === p.current ? <em className="dlpick-now">正在播放</em> : null}
              </button>
            )
          })}
        </div>

        <footer className="dlpick-foot">
          <div className="dlpick-dir">
            <span className="dlpick-dirlab">下载到</span>
            <span className="dlpick-dirpath" title={dir}>
              {dir || '默认下载目录'}
            </span>
            <button
              type="button"
              className="dl-mini"
              onClick={async () => {
                const d = await window.api.dl.pickDir()
                if (d) setDir(d)
              }}
            >
              选择
            </button>
          </div>
          <div className="dlpick-actions">
            <button type="button" className="btn" onClick={p.onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!sel.length || busy}
              onClick={() => void confirm()}
            >
              {busy ? '正在加入…' : `确定下载${sel.length ? `（${sel.length}）` : ''}`}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}