import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { NasKind, NasSearchItem, NasSource } from '@shared/types'
import { Icon } from '@/components/Icon'
import { CatBarPortal } from '@/components/CatBarPortal'
import { fmtTime } from '@/lib/format'
import { toast } from '@/store'
import { NasPlayer } from './Nas'

interface RecentLocal {
  path: string
  name: string
  at: number
  pos: number
  dur: number
}

const KIND_LABEL: Record<NasKind, string> = {
  smb: 'SMB',
  webdav: 'WebDAV',
  openlist: 'OpenList',
  emby: 'Emby',
  jellyfin: 'Jellyfin',
  plex: 'Plex'
}

function readLocalRecent(): RecentLocal[] {
  try {
    const raw = JSON.parse(localStorage.getItem('smx.localRecent') ?? '[]') as RecentLocal[]
    return Array.isArray(raw)
      ? raw.filter((r) => r && typeof r.path === 'string' && typeof r.name === 'string')
      : []
  } catch {
    return []
  }
}

/**
 * 空壳模式首页：只聚合本地视频和 NAS 片库，不请求在线分类与推荐。
 * 订阅、收藏、观看历史都没删，退出模式就回到在线首页。
 */
export function LibraryHome(): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const q = useMemo(() => new URLSearchParams(location.search).get('q')?.trim() ?? '', [location.search])

  const [recent, setRecent] = useState<RecentLocal[]>(() => readLocalRecent())
  const [sources, setSources] = useState<NasSource[]>([])
  const [sourcesBusy, setSourcesBusy] = useState(true)
  const [nasHits, setNasHits] = useState<NasSearchItem[]>([])
  const [nasHitCount, setNasHitCount] = useState(0)
  const [nasSearchBusy, setNasSearchBusy] = useState(false)
  const [nasSearchNote, setNasSearchNote] = useState('')
  const [playing, setPlaying] = useState<{ url: string; name: string } | null>(null)

  const loadSources = useCallback(async () => {
    setSourcesBusy(true)
    try {
      const list = await window.api.nas.list()
      setSources(Array.isArray(list) ? list : [])
    } catch {
      setSources([])
    } finally {
      setSourcesBusy(false)
    }
  }, [])

  useEffect(() => {
    document.title = '我的片库 · MovieSMX'
    return () => {
      document.title = 'MovieSMX'
    }
  }, [])

  useEffect(() => {
    setRecent(readLocalRecent())
    void loadSources()
    const onFocus = (): void => void loadSources()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [loadSources])

  useEffect(() => {
    if (!q) {
      setNasHits([])
      setNasHitCount(0)
      setNasSearchNote('')
      setNasSearchBusy(false)
      return
    }
    let alive = true
    setNasSearchBusy(true)
    setNasSearchNote('')
    window.api.nas
      .search(q)
      .then((r) => {
        if (!alive) return
        setNasHits(Array.isArray(r.items) ? r.items : [])
        setNasHitCount(r.sources ?? 0)
        if (r.errors?.length) setNasSearchNote(r.errors.slice(0, 2).join('；'))
        else if (!r.ok && !r.items?.length) setNasSearchNote('NAS 片库搜索失败')
      })
      .catch((e: unknown) => {
        if (!alive) return
        setNasHits([])
        setNasHitCount(0)
        setNasSearchNote((e as Error)?.message || 'NAS 片库搜索失败')
      })
      .finally(() => {
        if (alive) setNasSearchBusy(false)
      })
    return () => {
      alive = false
    }
  }, [q])

  async function pickLocal(): Promise<void> {
    try {
      const f = await window.api.local.open()
      if (!f) return
      if (!f.ok) {
        toast(f.error || '打不开这个视频')
        return
      }
      if (f.current?.path) navigate(`/local?p=${encodeURIComponent(f.current.path)}`)
    } catch (e) {
      toast((e as Error)?.message || '打不开这个视频')
    }
  }

  function openLocal(path: string): void {
    navigate(`/local?p=${encodeURIComponent(path)}`)
  }

  const localHits = useMemo(() => {
    const kw = q.toLowerCase()
    if (!kw) return []
    return recent.filter((r) => r.name.toLowerCase().includes(kw))
  }, [q, recent])

  const onlineNasCount = sources.filter((s) => s.connected).length
  const emptyLibrary = !recent.length && !sources.length && !sourcesBusy

  return (
    <div className="page page-cat library-page">
      <CatBarPortal className="library-cat-bar">
        <h2 className="page-title">我的片库</h2>
        <div className="cat-tools">
          <span className="library-mode-pill">
            <Icon name="layers" size={13} /> 空壳模式
          </span>
          <button type="button" className="btn btn-sm" onClick={() => void pickLocal()}>
            <Icon name="folder" size={14} /> 打开本地视频
          </button>
          <button type="button" className="btn btn-sm" onClick={() => navigate('/nas')}>
            <Icon name="nas" size={14} /> 管理 NAS 片库
          </button>
        </div>
      </CatBarPortal>

      {q ? (
        <>
          <div className="library-search-head">
            <div>
              <div className="library-search-title">搜索「{q}」</div>
              <div className="muted">
                本地最近播放 {localHits.length} 个 · NAS 片库 {nasHits.length} 个
                {nasSearchBusy ? ' · 正在搜索 NAS…' : ''}
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => navigate('/library')}>
              返回我的片库
            </button>
          </div>
          {nasSearchNote ? <div className="library-search-note">{nasSearchNote}</div> : null}

          {localHits.length ? (
            <>
              <div className="section-head lib-sec-head">
                <h3 className="section-title">本地视频</h3>
                <span className="section-more muted">来自最近播放记录</span>
              </div>
              <div className="local-list">
                {localHits.map((r) => (
                  <RecentLocalRow key={r.path} item={r} onOpen={() => openLocal(r.path)} />
                ))}
              </div>
            </>
          ) : null}

          {nasHits.length ? (
            <>
              <div className="section-head lib-sec-head">
                <h3 className="section-title">NAS 片库</h3>
                <span className="section-more muted">
                  {nasHitCount ? `已搜索 ${nasHitCount} 个连接` : '来自已保存的连接'}
                </span>
              </div>
              <div className="library-nas-results">
                {nasHits.slice(0, 60).map((item) => (
                  <button
                    type="button"
                    key={`${item.sourceId}-${item.id}`}
                    className="library-nas-result"
                    onClick={() => {
                      if (item.type === 'folder' || !item.url) navigate('/nas')
                      else setPlaying({ url: item.url, name: item.name })
                    }}
                  >
                    <span className="library-nas-result-ic">
                      <Icon name={item.type === 'folder' ? 'folder' : 'play-circle'} size={18} />
                    </span>
                    <span className="library-nas-result-main">
                      <span className="library-nas-result-name">{item.name}</span>
                      <span className="library-nas-result-sub">
                        {item.sourceName} · {KIND_LABEL[item.sourceKind]}
                        {item.folder ? ` · ${item.folder}` : ''}
                      </span>
                    </span>
                    <span className="library-nas-result-go">
                      {item.type === 'folder' ? '文件夹' : '播放'}
                    </span>
                  </button>
                ))}
              </div>
            </>
          ) : null}

          {!localHits.length && !nasHits.length && !nasSearchBusy ? (
            <div className="empty-tip">
              本地最近播放和 NAS 片库里都没有找到「{q}」。可以换个关键词，或者去 NAS 片库按目录浏览。
            </div>
          ) : null}
        </>
      ) : (
        <>
          <div className="library-banner">
            <Icon name="layers" size={16} />
            <span>
              空壳模式已开启，首页只显示本地视频和 NAS 片库。在线订阅、收藏和观看历史都原样保留，退出模式即可恢复。
            </span>
          </div>

          {emptyLibrary ? (
            <div className="library-welcome">
              <div className="library-welcome-ic">
                <Icon name="layers" size={30} />
              </div>
              <h3>片库还是空的</h3>
              <p>
                先添加本地视频，或者在 NAS 片库里接入 WebDAV、Emby、Jellyfin、Plex、SMB、OpenList。
                接入后会一直留在这里，下次打开直接看。
              </p>
              <div className="library-welcome-actions">
                <button type="button" className="btn btn-primary" onClick={() => void pickLocal()}>
                  <Icon name="folder" size={14} /> 添加本地视频
                </button>
                <button type="button" className="btn" onClick={() => navigate('/nas')}>
                  <Icon name="nas" size={14} /> 连接 NAS 片库
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="library-quick-grid">
                <button type="button" className="library-quick-card" onClick={() => void pickLocal()}>
                  <span className="library-quick-ic">
                    <Icon name="folder" size={22} />
                  </span>
                  <span className="library-quick-main">
                    <span className="library-quick-title">本地视频</span>
                    <span className="library-quick-sub">
                      {recent.length ? `${recent.length} 个最近播放` : '打开文件或拖进窗口就能播'}
                    </span>
                  </span>
                  <Icon name="chevron-right" size={16} />
                </button>
                <button type="button" className="library-quick-card" onClick={() => navigate('/nas')}>
                  <span className="library-quick-ic">
                    <Icon name="nas" size={22} />
                  </span>
                  <span className="library-quick-main">
                    <span className="library-quick-title">NAS 片库</span>
                    <span className="library-quick-sub">
                      {sources.length
                        ? `${sources.length} 个连接 · ${onlineNasCount} 个已连接`
                        : '连接 WebDAV / Emby / Jellyfin / Plex / SMB'}
                    </span>
                  </span>
                  <Icon name="chevron-right" size={16} />
                </button>
              </div>

              <div className="section-head lib-sec-head">
                <h3 className="section-title">最近播放</h3>
                <button type="button" className="link-btn" onClick={() => navigate('/local')}>
                  查看全部
                </button>
              </div>
              {recent.length ? (
                <div className="local-list">
                  {recent.slice(0, 12).map((r) => (
                    <RecentLocalRow key={r.path} item={r} onOpen={() => openLocal(r.path)} />
                  ))}
                </div>
              ) : (
                <div className="library-empty-small">
                  还没有本地播放记录。点「打开本地视频」选一个文件，或者直接把视频拖进窗口。
                </div>
              )}

              <div className="section-head lib-sec-head">
                <h3 className="section-title">NAS 片库</h3>
                <button type="button" className="link-btn" onClick={() => navigate('/nas')}>
                  管理连接
                </button>
              </div>
              {sourcesBusy && !sources.length ? (
                <div className="library-empty-small">正在读取 NAS 连接…</div>
              ) : sources.length ? (
                <div className="library-nas-grid">
                  {sources.map((s) => (
                    <button
                      type="button"
                      key={s.id}
                      className="library-nas-card"
                      onClick={() => navigate('/nas')}
                    >
                      <span className="library-nas-ic">
                        <Icon name="nas" size={20} />
                      </span>
                      <span className="library-nas-main">
                        <span className="library-nas-name">{s.name}</span>
                        <span className="library-nas-sub">
                          {KIND_LABEL[s.kind]} · {s.host || s.url || '已保存连接'}
                        </span>
                      </span>
                      <span className={`library-nas-state${s.connected ? ' is-on' : ''}`}>
                        {s.connected ? '已连接' : s.lastError ? '待检查' : '待连接'}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="library-empty-small">
                  还没有 NAS / 网盘连接。去「NAS 片库」添加 WebDAV、Emby、Jellyfin、Plex、SMB 或 OpenList。
                </div>
              )}
            </>
          )}
        </>
      )}

      {playing ? <NasPlayer url={playing.url} name={playing.name} onClose={() => setPlaying(null)} /> : null}
    </div>
  )
}

function RecentLocalRow({ item, onOpen }: { item: RecentLocal; onOpen: () => void }): JSX.Element {
  const pct = item.dur > 0 ? Math.min(100, Math.round((item.pos / item.dur) * 100)) : 0
  return (
    <div className="local-row">
      <button type="button" className="local-main" onClick={onOpen}>
        <span className="local-ic">
          <Icon name="play" size={14} />
        </span>
        <span className="local-meta">
          <span className="local-name" title={item.path}>
            {item.name}
          </span>
          <span className="local-sub">
            {item.dur ? `${fmtTime(item.pos)} / ${fmtTime(item.dur)}` : `看到 ${fmtTime(item.pos)}`}
            {pct ? ` · ${pct}%` : ''}
          </span>
        </span>
      </button>
    </div>
  )
}