import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import type { NasSearchItem, VodBundle } from '@shared/types'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { CatBarPortal } from '@/components/CatBarPortal'
import { useDoubanMark } from '@/components/DoubanMarkMenu'
import { primeRatings } from '@/store'
import { cardMeta } from '@/lib/cardMeta'
import { NasPlayer } from './Nas'

export function Search(): JSX.Element {
  const [params] = useSearchParams()
  const wd = params.get('wd') ?? ''
  const nasEnabled = params.get('nas') === '1'
  const [items, setItems] = useState<VodBundle[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [nasItems, setNasItems] = useState<NasSearchItem[]>([])
  const [nasLoading, setNasLoading] = useState(false)
  const [nasSources, setNasSources] = useState(0)
  const [nasErrors, setNasErrors] = useState<string[]>([])
  const [playing, setPlaying] = useState<{ url: string; name: string } | null>(null)
  const { openMenu } = useDoubanMark()

  useEffect(() => {
    let alive = true
    if (!wd.trim()) {
      setItems([])
      return
    }
    setLoading(true)
    setError('')
    const streamId = `${Date.now()}-${Math.random()}`
    const off = window.api.onSearchChunk((sid, list) => {
      if (alive && sid === streamId) setItems(list)
    })
    window.api
      .search(wd, streamId)
      .then((list) => {
        if (alive) setItems(list)
      })
      .catch((err: Error) => {
        if (alive) setError(err.message)
      })
      .finally(() => {
        if (alive) setLoading(false)
        off()
      })
    return () => {
      alive = false
      off()
    }
  }, [wd])

  useEffect(() => {
    let alive = true
    if (!wd.trim() || !nasEnabled) {
      setNasItems([])
      setNasLoading(false)
      setNasSources(0)
      setNasErrors([])
      return
    }
    setNasLoading(true)
    setNasErrors([])
    window.api.nas
      .search(wd)
      .then((res) => {
        if (!alive) return
        setNasItems(res.items ?? [])
        setNasSources(res.sources ?? 0)
        setNasErrors(res.errors ?? [])
      })
      .catch((err: Error) => {
        if (!alive) return
        setNasItems([])
        setNasErrors([err?.message || 'NAS 搜索失败'])
      })
      .finally(() => {
        if (alive) setNasLoading(false)
      })
    return () => {
      alive = false
    }
  }, [wd, nasEnabled])

  const sources = items.reduce((n, b) => n + b.items.length, 0)

  // 搜索结果里带年份，缓存过的角标一次点亮
  useEffect(() => {
    if (!items.length) return
    void primeRatings(items.map((b) => ({ name: b.name, year: b.year ?? '', sub: (b as { sub?: string }).sub ?? '' })))
  }, [items])

  return (
    <div className="page page-cat">
      <CatBarPortal>
        <div>
          <h1 className="page-title">聚合搜索</h1>
          <p className="page-sub">
            {!wd
              ? '在顶部输入片名回车'
              : loading || nasLoading
                ? `「${wd}」· 正在搜索${loading ? '站点' : ''}${loading && nasLoading ? ' + ' : ''}${nasLoading ? ' NAS' : ''}…`
                : items.length || (nasEnabled && nasItems.length)
                  ? `「${wd}」· ${items.length} 部片 / ${sources} 个来源${nasEnabled ? ` · NAS ${nasItems.length} 个视频` : ''}`
                  : `「${wd}」没搜到`}
          </p>
        </div>
      </CatBarPortal>

      {error ? <div className="notice error">搜索失败：{error}</div> : null}

      {nasEnabled ? (
        <section className="nas-search-block">
          <div className="nas-search-head">
            <span className="nas-search-title">
              <Icon name="layers" size={15} /> NAS 片库
            </span>
            <span className="nas-search-meta">
              {nasLoading
                ? '正在搜索 NAS…'
                : nasItems.length
                  ? `找到 ${nasItems.length} 个视频`
                  : nasSources === 0
                    ? '未配置连接'
                    : '没有匹配的视频'}
            </span>
          </div>
          {nasErrors.length ? <div className="notice error">部分 NAS 读取失败：{nasErrors.join('；')}</div> : null}
          {!nasLoading && nasSources === 0 ? (
            <div className="nas-search-hint">
              还没有配置 NAS 连接，去「NAS 片库」添加后就能在这里搜索。
              <Link className="nas-search-go" to="/nas">
                去添加
              </Link>
            </div>
          ) : null}
          {nasItems.length ? (
            <div className="nas-search-grid">
              {nasItems.map((it) => (
                <button
                  type="button"
                  className="nas-search-card"
                  key={`${it.sourceId}-${it.id}`}
                  title={`${it.name}${it.folder ? ` · ${it.folder}` : ''}`}
                  onClick={() => {
                    if (it.url) setPlaying({ url: it.url, name: it.name })
                  }}
                >
                  <span className="nas-search-ic">
                    <Icon name="play-circle" size={18} />
                  </span>
                  <span className="nas-search-main">
                    <span className="nas-search-name">{it.name}</span>
                    <span className="nas-search-sub">
                      {it.sourceName}
                      {it.folder ? ` · ${it.folder}` : ''}
                    </span>
                  </span>
                  <span className="nas-search-play">播放</span>
                </button>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {!loading && !nasLoading && !items.length && !(nasEnabled && nasItems.length) && !(nasEnabled && nasSources === 0) && wd ? (
        <div className="empty">
          <Icon name="search" size={24} />
          <p>没搜到。换个片名试试，或者去「设置」确认站点都在线。</p>
        </div>
      ) : null}

      <div className="poster-grid">
        {items.map((bundle) => {
          const first = bundle.items[0]
          return (
            <Link
              className="result-card"
              key={`${first.siteId}-${first.vodId}`}
              to={`/detail/${encodeURIComponent(first.siteId)}/${encodeURIComponent(first.vodId)}`}
              state={first}
              onContextMenu={(e) =>
                openMenu(
                  { name: bundle.name, year: bundle.year, sub: (bundle as { sub?: string }).sub },
                  e
                )
              }
            >
              <div className="result-poster">
                <Poster
                  src={bundle.pic}
                  name={bundle.name}
                  year={bundle.year}
                  sub={(bundle as { sub?: string }).sub}
                  siteId={first.siteId}
                  vodId={first.vodId}
                />
                {bundle.items.length > 1 ? (
                  <span className="result-badge">{bundle.items.length} 个源</span>
                ) : null}
              </div>
              <div className="result-name" title={bundle.name}>
                {bundle.name}
              </div>
              <div className="result-sub">
                {cardMeta(bundle.remarks, bundle.year, first.typeName || first.siteName, first.area, first.typeName)}
              </div>
            </Link>
          )
        })}
      </div>

      {loading && !items.length ? (
        <div className="poster-grid">
          {Array.from({ length: 10 }, (_, i) => (
            <div className="result-card" key={i}>
              <span className="skeleton sk-poster" />
              <span className="skeleton sk-line" style={{ marginTop: 8 }} />
            </div>
          ))}
        </div>
      ) : null}

      {playing ? <NasPlayer url={playing.url} name={playing.name} onClose={() => setPlaying(null)} /> : null}
    </div>
  )
}
