import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { UpdateInfo, UpdateProgress } from '@shared/types'
import { Icon } from './Icon'

type Phase = 'checking' | 'latest' | 'available' | 'downloading' | 'ready' | 'error'

function fmtSpeed(bps?: number): string {
  if (!bps || bps <= 0) return ''
  if (bps >= 1048576) return `${(bps / 1048576).toFixed(1)} MB/s`
  return `${Math.max(1, Math.round(bps / 1024))} KB/s`
}

export function UpdateDialog({
  onClose,
  onResult,
  initial
}: {
  onClose: () => void
  /** 查完把结果回写给顶栏，免得「顶栏已是最新、弹窗说有新版」 */
  onResult?: (r: UpdateInfo) => void
  /** 顶栏已经查到的结果，有就直接渲染，省掉打开时的空转 */
  initial?: UpdateInfo | null
}): JSX.Element {
  const [phase, setPhase] = useState<Phase>(
    initial && initial.ok && initial.hasUpdate ? 'available' : 'checking'
  )
  const [info, setInfo] = useState<UpdateInfo | null>(initial ?? null)
  const [percent, setPercent] = useState(0)
  const [prog, setProg] = useState<UpdateProgress | null>(null)
  const [msg, setMsg] = useState('')
  const [canceling, setCanceling] = useState(false)
  const fileRef = useRef<string>('')
  const infoRef = useRef<UpdateInfo | null>(initial ?? null)
  const resultRef = useRef(onResult)
  const mountedRef = useRef(true)
  resultRef.current = onResult
  infoRef.current = info

  useEffect(() => {
    mountedRef.current = true
    let live = true
    let readyTimer = 0

    const syncStatus = async (target: UpdateInfo): Promise<void> => {
      try {
        const st = await window.api.update.status(target)
        if (!live) return
        if (st.phase === 'downloading') {
          setPhase('downloading')
          if (st.progress) {
            setProg(st.progress)
            setPercent(st.progress.percent)
          }
        } else if (st.phase === 'ready' && st.path) {
          fileRef.current = st.path
          setPercent(100)
          setPhase('ready')
          setMsg('')
        }
      } catch {
        /* 查不到状态就按当前界面继续，不影响手动下载 */
      }
    }

    const boot = async (): Promise<void> => {
      try {
        if (initial?.ok && initial.hasUpdate) {
          setPhase('available')
          await syncStatus(initial)
          return
        }
        setPhase('checking')
        setMsg('')
        const res = (await window.api.update.check()) as UpdateInfo
        if (!live) return
        setInfo(res)
        resultRef.current?.(res)
        if (!res.ok) {
          setMsg(res.error ?? '检查失败')
          setPhase('error')
        } else if (res.hasUpdate) {
          setPhase('available')
          await syncStatus(res)
        } else {
          setPhase('latest')
        }
      } catch (e) {
        if (!live) return
        setMsg((e as Error).message || '检查失败')
        setPhase('error')
      }
    }

    const off = window.api.update.onProgress((p) => {
      if (!live) return
      setProg(p)
      setPercent(p.percent)
      setPhase((cur) => (cur === 'ready' ? cur : 'downloading'))
      if (p.percent >= 100 && infoRef.current) {
        window.clearTimeout(readyTimer)
        readyTimer = window.setTimeout(() => {
          const target = infoRef.current
          if (target) void syncStatus(target)
        }, 220)
      }
    })

    void boot()
    return () => {
      live = false
      mountedRef.current = false
      window.clearTimeout(readyTimer)
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function check(): Promise<void> {
    setPhase('checking')
    setMsg('')
    try {
      const res = (await window.api.update.check()) as UpdateInfo
      if (!mountedRef.current) return
      setInfo(res)
      resultRef.current?.(res)
      if (!res.ok) {
        setMsg(res.error ?? '检查失败')
        setPhase('error')
        return
      }
      if (!res.hasUpdate) {
        setPhase('latest')
        return
      }
      const st = await window.api.update.status(res)
      if (!mountedRef.current) return
      if (st.phase === 'downloading') {
        setPhase('downloading')
        if (st.progress) {
          setProg(st.progress)
          setPercent(st.progress.percent)
        }
      } else if (st.phase === 'ready' && st.path) {
        fileRef.current = st.path
        setPercent(100)
        setPhase('ready')
      } else {
        setPhase('available')
      }
    } catch (e) {
      if (!mountedRef.current) return
      setMsg((e as Error).message || '检查失败')
      setPhase('error')
    }
  }

  async function download(): Promise<void> {
    if (!info) return
    setPhase('downloading')
    setPercent(0)
    setProg(null)
    setMsg('')
    const res = await window.api.update.download(info)
    if (!mountedRef.current) return
    if (res.canceled) {
      setPhase('available')
      setPercent(0)
      setProg(null)
      setMsg('已取消下载，已下载的部分会保留。')
      return
    }
    if (!res.ok || !res.path) {
      setMsg(res.error ?? '下载失败')
      setPhase('error')
      return
    }
    fileRef.current = res.path
    setPercent(100)
    setPhase('ready')
  }

  async function cancel(): Promise<void> {
    if (canceling) return
    setCanceling(true)
    try {
      await window.api.update.cancel()
      if (!mountedRef.current) return
      setPhase('available')
      setPercent(0)
      setProg(null)
      setMsg('已取消下载，已下载的部分会保留。')
    } finally {
      if (mountedRef.current) setCanceling(false)
    }
  }

  async function openDir(): Promise<void> {
    await window.api.update.openDir(fileRef.current || undefined)
  }

  // Esc 与右上角 × 一致：只关闭弹窗；正在下载时后台任务不被中断
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function install(): Promise<void> {
    const res = await window.api.update.install(fileRef.current)
    if (!res.ok) {
      setMsg(res.error ?? '安装包启动失败')
      setPhase('error')
      return
    }
    setMsg('安装程序已打开，点下一步覆盖安装即可；装完手动打开 MovieSMX。')
    setPhase('ready')
  }

  const mb = info?.size ? (info.size / 1024 / 1024).toFixed(1) : '—'

  return createPortal(
    <div className="upd-mask" onClick={onClose}>
      <div className="upd-panel" onClick={(e) => e.stopPropagation()}>
        <header className="upd-head">
          <h3>软件更新</h3>
          <button type="button" className="upd-x" aria-label="关闭" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </header>

        {phase === 'checking' ? (
          <div className="upd-body upd-center">
            <span className="spin" />
            <p className="muted">正在连 GitHub 查最新版本…</p>
          </div>
        ) : null}

        {phase === 'latest' ? (
          <div className="upd-body upd-center">
            <Icon name="check" size={26} />
            <p>已经是最新版本 v{info?.current ?? ''}。</p>
          </div>
        ) : null}

        {(phase === 'available' || phase === 'downloading' || phase === 'ready') && info ? (
          <div className="upd-body">
            <div className="upd-ver">
              <span>
                v{info.current} → <b>v{(info.latest ?? '').replace(/^v/i, '')}</b>
              </span>
              <span className="muted">安装包 {mb} MB</span>
            </div>
            <div className="upd-notes-head">
              <b>本版更新内容</b>
              <span className="upd-level">建议更新</span>
            </div>
            {info.notes ? <pre className="upd-notes">{info.notes}</pre> : <p className="upd-hint muted">这一版没有写更新说明，可直接下载安装。</p>}
            {phase === 'available' ? (
              <p className="upd-hint muted">
                开启代理（翻墙）后下载会明显快一些；软件会自动尝试镜像线路。
              </p>
            ) : null}
            {phase === 'downloading' ? (
              <>
                <div className="upd-prog-row">
                  <div className="upd-progress">
                    <span style={{ width: `${Math.max(2, percent)}%` }} />
                  </div>
                  <div className="upd-prog-actions">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={canceling}
                      onClick={() => void cancel()}
                    >
                      取消下载
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      title="打开更新包下载目录"
                      onClick={() => void openDir()}
                    >
                      打开路径
                    </button>
                  </div>
                </div>
                <div className="upd-line muted">
                  {prog?.resumed ? '已从已下载的部分续上 · ' : ''}
                  {fmtSpeed(prog?.speed) ? `${fmtSpeed(prog?.speed)} · ` : ''}
                  {prog?.line ?? '正在连接'}
                  {prog?.lineIndex && prog?.lineCount ? `（第 ${prog.lineIndex}/${prog.lineCount} 条线路）` : ''}
                </div>
                <p className="upd-hint muted">
                  关闭窗口不会中断下载；开启代理能提高速度，慢的话可取消后重试。
                </p>
              </>
            ) : null}
            {phase === 'ready' ? (
              <p className="upd-hint muted">
                安装包已下载完成，关闭窗口后再点版本号也会直接回到这里，不会重新下载。
              </p>
            ) : null}
            {msg ? <p className="upd-msg muted">{msg}</p> : null}
          </div>
        ) : null}

        {phase === 'error' ? (
          <div className="upd-body upd-center">
            <Icon name="folder" size={22} />
            <p className="muted">{msg}</p>
            <p className="muted upd-tip">连不上 GitHub 时，先确认代理可用再点「重试」。</p>
          </div>
        ) : null}

        <footer className="upd-foot">
          {phase === 'available' ? (
            <>
              <button type="button" className="btn" onClick={onClose}>
                以后再说
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void download()}>
                下载并更新
              </button>
            </>
          ) : null}
          {phase === 'downloading' ? (
            <button type="button" className="btn" disabled>
              下载中 {percent}%
            </button>
          ) : null}
          {phase === 'ready' ? (
            <>
              <button type="button" className="btn" onClick={() => void openDir()}>
                打开路径
              </button>
              <button type="button" className="btn" onClick={onClose}>
                关闭
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void install()}>
                {msg ? '再次打开安装程序' : '立即安装'}
              </button>
            </>
          ) : null}
          {phase === 'error' ? (
            <>
              <button type="button" className="btn" onClick={onClose}>
                关闭
              </button>
              {info?.assetUrl ? (
                <button
                  type="button"
                  className="btn"
                  title="走浏览器 + 镜像线路下载，可以用迅雷 / IDM 接力"
                  onClick={() =>
                    void window.api.openExternal(`https://gh-proxy.com/${info.assetUrl}`)
                  }
                >
                  用浏览器下载
                </button>
              ) : null}
              <button type="button" className="btn btn-primary" onClick={() => void check()}>
                重试
              </button>
            </>
          ) : null}
          {phase === 'latest' || phase === 'checking' ? (
            <button type="button" className="btn" onClick={onClose}>
              关闭
            </button>
          ) : null}
        </footer>
      </div>
    </div>,
    document.body
  )
}