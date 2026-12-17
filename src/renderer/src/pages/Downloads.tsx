import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { DlDiskInfo, DlState, DlTask, FfState } from '@shared/types'
import { Icon } from '@/components/Icon'

/*
 * 下载页。
 *
 * 按影片分组：一部片一个文件夹名，底下是各集的进度条。
 * 队列在主进程里跑，这里只负责显示和控制（暂停/继续/取消/重试/打开）。
 */

function fmtSize(n: number): string {
  if (!n || n < 0) return '—'
  const u = ['B', 'KB', 'MB', 'GB']
  let i = 0
  let v = n
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024
    i += 1
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`
}

function fmtSpeed(n: number): string {
  if (!n || n <= 0) return ''
  return `${fmtSize(n)}/s`
}

function fmtEta(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return ''
  if (sec < 60) return `${Math.round(sec)} 秒`
  const m = Math.floor(sec / 60)
  if (m < 60) return `${m} 分 ${Math.round(sec % 60)} 秒`
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`
}

function pctOf(t: DlTask): number {
  if (t.status === 'done') return 100
  if (t.segTotal > 0) return Math.min(99, Math.round((t.segDone / t.segTotal) * 100))
  if (t.total > 0) return Math.min(99, Math.round((t.done / t.total) * 100))
  return 0
}

const STATUS_TEXT: Record<DlTask['status'], string> = {
  wait: '排队中',
  run: '下载中',
  pause: '已暂停',
  done: '已完成',
  error: '出错',
  cancel: '已取消'
}

export function Downloads(): JSX.Element {
  const navigate = useNavigate()
  const [state, setState] = useState<DlState>({ dir: '', tasks: [] })
  const [ff, setFf] = useState<FfState>({ installed: false })
  const [ffBusy, setFfBusy] = useState(false)
  const [disk, setDisk] = useState<DlDiskInfo | null>(null)
  const [err, setErr] = useState('')
  /** 只看已完成：当离线片库用 */
  const [offlineOnly, setOfflineOnly] = useState(false)

  const refresh = useCallback(() => {
    void window.api.dl.list().then((s) => setState(s ?? { dir: '', tasks: [] }))
  }, [])

  useEffect(() => {
    refresh()
    void window.api.ff.status().then((s) => setFf(s ?? { installed: false }))
    const off1 = window.api.dl.onState((s) => setState(s))
    const off2 = window.api.ff.onProgress((s) => setFf(s))
    return () => {
      off1()
      off2()
    }
  }, [refresh])

  /** 同一部片子的任务放一组，按加入时间排 */
  const groups = useMemo(() => {
    const map = new Map<string, DlTask[]>()
    for (const t of state.tasks) {
      if (offlineOnly && t.status !== 'done') continue
      const key = `${t.title}__${t.year ?? ''}`
      const arr = map.get(key) ?? []
      arr.push(t)
      map.set(key, arr)
    }
    return Array.from(map.entries()).map(([key, list]) => ({
      key,
      title: list[0].title,
      year: list[0].year ?? '',
      list: list.slice().sort((a, b) => a.createdAt - b.createdAt)
    }))
  }, [state.tasks, offlineOnly])

  /* 离线片库的账：完成了几集、占多大 */
  const offline = useMemo(() => {
    const done = state.tasks.filter((t) => t.status === 'done')
    return {
      eps: done.length,
      bytes: done.reduce((n, t) => n + (t.total || t.done || 0), 0),
      titles: new Set(done.map((t) => t.title)).size
    }
  }, [state.tasks])

  const activeCount = state.tasks.filter((t) => t.status === 'run' || t.status === 'wait').length
  const totalSpeed = state.tasks.reduce((n, t) => n + (t.status === 'run' ? t.speed || 0 : 0), 0)

  // 下载目录所在磁盘剩余空间：进页面查一次，下到一半也会定时更新
  useEffect(() => {
    let live = true
    const load = (): void => {
      window.api.dl.disk().then((d) => {
        if (live) setDisk(d)
      })
    }
    load()
    const timer = window.setInterval(load, 15000)
    return () => {
      live = false
      window.clearInterval(timer)
    }
  }, [state.dir])

  const installFf = async (): Promise<void> => {
    setErr('')
    setFfBusy(true)
    try {
      const s = await window.api.ff.install()
      setFf(s)
      if (!s.installed && s.error) setErr(s.error)
    } catch (e) {
      setErr(String((e as Error).message ?? e))
    } finally {
      setFfBusy(false)
    }
  }

  const pickDir = async (): Promise<void> => {
    const d = window.prompt('下载到哪个文件夹？', state.dir)
    if (!d) return
    const s = await window.api.dl.setDir(d)
    setState(s)
  }

  return (
    <div className="dl-page">
      <div className="dl-head">
        <div className="dl-head-main">
          <h1 className="page-title">下载</h1>
          <div className="dl-dir" title={state.dir}>
            <Icon name="folder" size={14} />
            <span>{state.dir || '加载中…'}</span>
          </div>
        </div>
        <div className="dl-head-tools">
          {offline.eps ? (
            <span className="dl-badge-offline" title="已下载的片子都存在这里，断网也能看">
              离线片库 · {offline.titles} 部 / {offline.eps} 集 · {fmtSize(offline.bytes)}
            </span>
          ) : null}
          {offline.eps ? (
            <button
              type="button"
              className={`dl-act${offlineOnly ? ' is-on' : ''}`}
              title="只显示已经下完的，当离线片库浏览"
              onClick={() => setOfflineOnly((v) => !v)}
            >
              {offlineOnly ? '看全部任务' : '只看已下完'}
            </button>
          ) : null}
          {activeCount > 0 ? <span className="dl-badge-run">{activeCount} 个在队列里</span> : null}
          {totalSpeed > 0 ? (
            <span className="dl-badge-speed" title="当前所有下载任务合计速度">
              总速度 · {fmtSpeed(totalSpeed)}
            </span>
          ) : null}
          {disk?.ok ? (
            <span
              className={`dl-badge-disk${disk.free < 1024 * 1024 * 1024 ? ' is-low' : ''}`}
              title={`下载目录所在磁盘：剩余 ${fmtSize(disk.free)} / 共 ${fmtSize(disk.total)}`}
            >
              磁盘剩余 {fmtSize(disk.free)}
              {disk.free < 1024 * 1024 * 1024 ? '（空间偏低）' : ''}
            </span>
          ) : null}
          <button type="button" className="dl-act" onClick={() => void pickDir()}>
            改目录
          </button>
          <button type="button" className="dl-act" onClick={() => void window.api.dl.reveal('')}>
            打开文件夹
          </button>
        </div>
      </div>

      {!ff.installed ? (
        <div className="dl-ff">
          <div className="dl-ff-text">
            <b>FFmpeg 还没装</b>
            <span>
              分片流（m3u8）下完要用它合成一个 mp4，约 30MB，装在软件自己的目录里。mp4 直链不需要它。
            </span>
          </div>
          <div className="dl-ff-act">
            {ffBusy || ff.installing ? (
              <span className="dl-ff-prog">正在安装 {ff.progress ?? 0}%</span>
            ) : (
              <button
                type="button"
                className="dl-act"
                onClick={() => void installFf()}
                disabled={ffBusy}
              >
                安装 FFmpeg
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="dl-ff is-ok">
          <div className="dl-ff-text">
            <b>FFmpeg 已就绪</b>
            <span>{fmtSize(ff.size ?? 0)} · 分片流可以直接下成 mp4</span>
          </div>
          <div className="dl-ff-act">
            <button
              type="button"
              className="dl-act"
              onClick={() => {
                void window.api.ff.remove().then((s) => setFf(s))
              }}
            >
              卸载
            </button>
          </div>
        </div>
      )}

      {err ? <div className="dl-err">{err}</div> : null}

      {groups.length === 0 ? (
        <div className="dl-empty">
          <Icon name="download" size={34} />
          <div className="dl-empty-t">还没有下载任务</div>
          <div className="dl-empty-s">
            在播放页底栏点下载，或者在「选集」里勾几集批量下，任务会排在这里。
          </div>
        </div>
      ) : (
        <div className="dl-groups">
          {groups.map((g) => (
            <section className="dl-group" key={g.key}>
              <div className="dl-group-head">
                <span className="dl-group-name">{g.title}</span>
                {g.year ? <span className="dl-group-year">{g.year}</span> : null}
                <span className="dl-group-count">{g.list.length} 集</span>
              </div>
              <div className="dl-list">
                {g.list.map((t) => {
                  const pct = pctOf(t)
                  return (
                    <div className={`dl-row is-${t.status}`} key={t.id}>
                      <div className="dl-row-top">
                        <span className="dl-row-ep">{t.ep || g.title}</span>
                        <span className="dl-row-state">
                          {t.status === 'run' && t.note ? t.note : STATUS_TEXT[t.status]}
                          {t.status === 'run' && t.speed > 0 ? ` · ${fmtSpeed(t.speed)}` : ''}
                          {t.status === 'run' && t.eta > 0 ? ` · 剩 ${fmtEta(t.eta)}` : ''}
                          {t.status === 'done' ? ` · ${fmtSize(t.total || t.done)}` : ''}
                        </span>
                        <span className="dl-row-pct">{t.status === 'done' ? '100%' : `${pct}%`}</span>
                      </div>
                      <div className="dl-bar">
                        <i style={{ width: `${pct}%` }} className={t.status === 'error' ? 'is-err' : ''} />
                      </div>
                      {t.status === 'error' && t.error ? (
                        <div className="dl-row-err">{t.error}</div>
                      ) : null}
                      <div className="dl-row-tools">
                        {t.status === 'run' || t.status === 'wait' ? (
                          <button
                            type="button"
                            className="dl-btn"
                            onClick={() => void window.api.dl.pause(t.id)}
                          >
                            暂停
                          </button>
                        ) : null}
                        {t.status === 'pause' ? (
                          <button
                            type="button"
                            className="dl-btn"
                            onClick={() => void window.api.dl.resume(t.id)}
                          >
                            继续
                          </button>
                        ) : null}
                        {t.status === 'error' || t.status === 'cancel' ? (
                          <button
                            type="button"
                            className="dl-btn"
                            onClick={() => void window.api.dl.retry(t.id)}
                          >
                            重试
                          </button>
                        ) : null}
                        {t.status === 'done' && t.file ? (
                          <>
                            <button
                              type="button"
                              className="dl-btn"
                              onClick={() => navigate(`/local?p=${encodeURIComponent(t.file as string)}`)}
                            >
                              播放
                            </button>
                            <button
                              type="button"
                              className="dl-btn"
                              onClick={() => void window.api.dl.reveal(t.id)}
                            >
                              打开位置
                            </button>
                          </>
                        ) : null}
                        {t.status === 'run' || t.status === 'wait' || t.status === 'pause' ? (
                          <button
                            type="button"
                            className="dl-btn"
                            onClick={() => void window.api.dl.cancel(t.id)}
                          >
                            取消
                          </button>
                        ) : null}
                        {t.status === 'done' || t.status === 'cancel' || t.status === 'error' ? (
                          <button
                            type="button"
                            className="dl-btn is-quiet"
                            onClick={() => void window.api.dl.remove(t.id)}
                          >
                            从列表移除
                          </button>
                        ) : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}