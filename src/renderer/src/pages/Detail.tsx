import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import type { ActorInfo, AllLineItem, Credit, DoubanComment, FilmMeta, PlayPayload, Vod, VodDetail } from '@shared/types'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { lineLabel, metaLine, tidyText } from '@/lib/format'
import { imgCss, imgUrl } from '@/lib/img'
import { toast, toggleFavorite, useStore } from '@/store'

function starsOf(rating: number): string {
  const full = Math.round(rating / 2)
  return '★★★★★'.slice(0, full) + '☆☆☆☆☆'.slice(0, 5 - full)
}

function countText(n: number): string {
  if (!n) return ''
  if (n >= 10000) return `${(n / 10000).toFixed(1)} 万人评价`
  return `${n} 人评价`
}

export function Detail(): JSX.Element {
  const { siteId = '', vodId = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const [payload, setPayload] = useState<PlayPayload | null>(null)
  const [others, setOthers] = useState<Vod[]>([])
  const [othersLoading, setOthersLoading] = useState(false)
  /** 线路聚合：本站 + 别的站的全部线路，一个下拉看全 */
  const [allLines, setAllLines] = useState<AllLineItem[]>([])
  const [linesLoading, setLinesLoading] = useState(false)
  const [loading, setLoading] = useState(true)
  const [lineIndex, setLineIndex] = useState(0)
  const [showFull, setShowFull] = useState(false)
  const [meta, setMeta] = useState<FilmMeta | null>(null)
  const [metaLoading, setMetaLoading] = useState(false)
  const [cmtOpen, setCmtOpen] = useState(false)
  const [credits, setCredits] = useState<{ directors: Credit[]; actors: Credit[] } | null>(null)
  const [actorOpen, setActorOpen] = useState(false)
  const [actorInfo, setActorInfo] = useState<ActorInfo | null>(null)
  const [actorLoading, setActorLoading] = useState(false)
  const [actorQuery, setActorQuery] = useState('')
  const [workBusy, setWorkBusy] = useState('')
  const favorites = useStore((s) => s.favorites)
  const history = useStore((s) => s.history)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setPayload(null)
    setOthers([])
    setAllLines([])
    setLineIndex(0)
    setShowFull(false)
    setMeta(null)
    setCmtOpen(false)
    setCredits(null)
    setActorOpen(false)
    setActorInfo(null)
    window.api
      .play(siteId, vodId)
      .then((p) => {
        if (!alive) return
        setPayload(p)
        if (p.detail?.name) {
          // 豆瓣/烂番茄资料单独拉，慢也不挡播放
          setMetaLoading(true)
          void window.api
            .meta
            .detail(p.detail.name, p.detail.year ?? '')
            .then((m) => {
              if (alive) setMeta(m)
            })
            .catch(() => undefined)
            .finally(() => {
              if (alive) setMetaLoading(false)
            })

          setOthersLoading(true)
          void window.api
            .others(siteId, vodId, p.detail.name)
            .then((list) => {
              if (alive) setOthers(list)
            })
            .finally(() => {
              if (alive) setOthersLoading(false)
            })

          // 7 线路聚合：慢一点没关系，自己到了再填进下拉
          setLinesLoading(true)
          void window.api
            .allLines(siteId, vodId, p.detail.name)
            .then((list) => {
              if (alive) setAllLines(list)
            })
            .catch(() => undefined)
            .finally(() => {
              if (alive) setLinesLoading(false)
            })
        }
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [siteId, vodId])

  // 短评跟着详情页一起抓进来了，展开只是控制显示
  const db = meta?.douban
  const comments: DoubanComment[] = meta?.comments ?? []

  const saved = useMemo(() => {
    for (const group of history) {
      const hit = group.items.find((i) => i.siteId === siteId && i.vodId === vodId)
      if (hit) return hit
    }
    return null
  }, [history, siteId, vodId])

  const faved = favorites.some((f) => f.siteId === siteId && f.vodId === vodId)

  /**
   * 列表卡片点进来时把整个 vod 塞在路由 state 里：标题、海报、年份、类型都有了，
   * 先按详情页的版式把它铺开，接口回来再把简介、选集、评分补上。
   * 这样点开一部片不用先看一整页「正在读取」，也不会闪一下换版面。
   */
  const prefill = useMemo<Vod | null>(() => {
    const s = location.state as Vod | null
    if (!s || !s.siteId || !s.vodId) return null
    return String(s.siteId) === siteId && String(s.vodId) === vodId ? s : null
  }, [location.state, siteId, vodId])

  // 接口回来之前，卡片带来的那几个字段先当详情用（lines 之类补上默认值）
  const detail: VodDetail | null = payload?.detail ?? (prefill ? { ...prefill, lines: [] } : null)
  const lines = detail?.lines ?? []

  // 豆瓣演员表（带头像 + 影人 ID）：旧缓存里 db.actors 是空的，这里按豆瓣 id 单独补一份
  useEffect(() => {
    const id = meta?.douban?.id
    // 不等豆瓣详情页长超时：先用片名+年份反查影人表，后面拿到豆瓣 id 再补一遍（会命中缓存）
    if (!id && !detail?.name) return
    let alive = true
    void window.api.meta
      .credits(id || '', detail?.name || '', detail?.year || '')
      .then((c) => {
        if (alive && c && (c.actors.length || c.directors.length)) setCredits(c)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [meta?.douban?.id, detail?.name, detail?.year])
  const line = lines[Math.min(lineIndex, Math.max(0, lines.length - 1))]

  // 什么都没有（直接敲地址 / 刷新页面）才用整页占位，其余一律先出骨架
  if (loading && !detail) {
    return (
      <div className="page">
        <div className="notice">正在读取影片信息…</div>
      </div>
    )
  }

  if (!detail) {
    return (
      <div className="page">
        <div className="empty">
          <Icon name="folder" size={24} />
          <p>{payload?.error ?? '没拿到这部影片的信息，可能站点暂时挂了。'}</p>
          <button type="button" className="btn" onClick={() => navigate(-1)}>
            返回
          </button>
        </div>
      </div>
    )
  }

  const playFrom = (li: number, ep: number): void => {
    // 带上片名：万一这个源进详情就挂了，播放页还能拿它去别的站找回这部片
    const q = detail?.name ? `?n=${encodeURIComponent(detail.name)}` : ''
    navigate(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/${li}/${ep}${q}`)
  }

  const intro = tidyText(db?.intro ?? '') || tidyText(detail.content)
  const bg = db?.pic || detail.pic
  const year = db?.year || detail.year
  const countries = db?.countries?.length ? db.countries.join(' / ') : detail.area
  const genres = db?.genres?.length ? db.genres.join(' / ') : detail.typeName
  const runtime = db?.durations?.[0] || ''
  const hasRating = Boolean(db?.rating) || Boolean(meta?.tomato?.critics)

  // 演职员：优先用豆瓣带头像的完整名单；没拉到之前先用采集站的主演文字占位
  const splitNames = (raw?: string): string[] =>
    String(raw ?? '')
      .split(/[\/,，、|]+/)
      .map((x) => x.trim())
      .filter((x) => x && x !== '未知' && x !== '佚名')
  const castDirectors: Credit[] = credits?.directors?.length
    ? credits.directors
    : db?.directors?.length
      ? db.directors
      : splitNames(detail.director).slice(0, 4).map((name) => ({ name, role: '导演' }))
  const castActors: Credit[] = credits?.actors?.length
    ? credits.actors
    : db?.actors?.length
      ? db.actors
      : splitNames(detail.actor).slice(0, 12).map((name) => ({ name, role: '演员' }))
  const castList: Credit[] = [
    ...castDirectors.map((d) => ({ ...d, role: d.role || '导演' })),
    ...castActors.map((a) => ({ ...a, role: a.role || '演员' }))
  ]

  async function openActor(person: Credit): Promise<void> {
    setActorOpen(true)
    setActorQuery(person.name)
    setActorInfo(null)
    if (!person.id) return
    setActorLoading(true)
    try {
      const info = await window.api.meta.actor(person.id)
      if (info) setActorInfo(info)
    } finally {
      setActorLoading(false)
    }
  }

  async function openWork(title: string, year: string): Promise<void> {
    if (!title || workBusy) return
    setWorkBusy(title)
    try {
      const bundles = await window.api.search(title)
      let best: Vod | null = null
      let bestScore = -1
      for (const b of bundles ?? []) {
        const norm = (x: string): string => String(x || '').toLowerCase().replace(/[\s:：·\-—.。!！?？,，'"“”（）()]/g, '')
        const nt = norm(title)
        const nb = norm(b.name)
        if (nb !== nt && !nb.includes(nt) && !nt.includes(nb)) continue
        for (const it of b.items ?? []) {
          let sc = nb === nt ? 10 : 4
          if (year && String(it.year || '') === String(year)) sc += 5
          if (it.pic) sc += 1
          if (sc > bestScore) {
            bestScore = sc
            best = it
          }
        }
      }
      if (best) {
        const target = best
        setActorOpen(false)
        navigate(`/detail/${encodeURIComponent(target.siteId)}/${encodeURIComponent(target.vodId)}`, { state: target })
      } else {
        setActorOpen(false)
        navigate(`/search?q=${encodeURIComponent(title)}`)
      }
    } catch {
      toast('搜索这部片失败了，换个片名试试')
    } finally {
      setWorkBusy('')
    }
  }

  return (
    <div className="page detail-page">
      <div className="detail-bg" style={{ backgroundImage: imgCss(bg, undefined, false) }} />
      <div className="detail-bg-sharp" style={{ backgroundImage: imgCss(bg, undefined, false) }} aria-hidden />

      <button type="button" className="back-link" onClick={() => navigate(-1)}>
        <Icon name="left" size={15} /> 返回
      </button>

      <div className="detail-hero">
        <Poster
          src={db?.pic || detail.pic}
          name={detail.name}
          siteId={siteId}
          vodId={vodId}
          className="poster-detail"
          thumb={false}
          noBadge
        />
        <div className="detail-copy">
          <h1 className="detail-title">
            {detail.name}
            {db?.originalTitle && db.originalTitle !== detail.name ? (
              <span className="detail-en">{db.originalTitle}</span>
            ) : null}
            {loading ? (
              <span className="detail-loading">
                <span className="dl-spin" />
                正在读取影片信息
              </span>
            ) : null}
          </h1>

          {hasRating ? (
            <div className="rating-bar">
              {db?.rating ? (
                <a
                  className="rt-item db"
                  href={db.url}
                  onClick={(e) => {
                    e.preventDefault()
                    void window.api.openExternal(db.url)
                  }}
                  title="在豆瓣打开"
                >
                  <span className="rt-score">{db.rating.toFixed(1)}</span>
                  <span className="rt-body">
                    <span className="rt-stars">{starsOf(db.rating)}</span>
                    <span className="rt-sub">豆瓣 · {countText(db.ratingCount)}</span>
                  </span>
                </a>
              ) : null}
              {meta?.tomato ? (
                <a
                  className="rt-item tomato"
                  href={meta.tomato.url}
                  onClick={(e) => {
                    e.preventDefault()
                    void window.api.openExternal(meta.tomato!.url)
                  }}
                  title="在烂番茄打开"
                >
                  <span className="rt-score">
                    {meta.tomato.critics}
                    <span className="rt-pct">%</span>
                  </span>
                  <span className="rt-body">
                    <span className="rt-stars">🍅 新鲜度</span>
                    <span className="rt-sub">烂番茄 · 影评人</span>
                  </span>
                </a>
              ) : null}
            </div>
          ) : loading || metaLoading ? (
            <div className="rating-bar loading">
              <span className="dl-spin" />
              <span className="muted fs-12">{loading ? '豆瓣评分稍后补上' : '正在匹配豆瓣评分…'}</span>
            </div>
          ) : null}
          <div className="detail-meta">
            {year ? <span className="tag">{year}</span> : null}
            {countries ? <span className="tag">{countries}</span> : null}
            {genres ? <span className="tag">{genres}</span> : null}
            {runtime ? <span className="tag">{runtime}</span> : null}
            {db?.pubdate ? <span className="tag">{db.pubdate} 上映</span> : null}
            {detail.remarks ? <span className="tag tag-accent">{detail.remarks}</span> : null}
            {!db && detail.score && Number(detail.score) > 0 ? (
              <span className="score">{Number(detail.score).toFixed(1)}</span>
            ) : null}
          </div>

          {db?.directors?.length ? (
            <div className="detail-crew">导演 {db.directors.map((d) => d.name).join(' / ')}</div>
          ) : detail.director ? (
            <div className="detail-crew">导演 {detail.director}</div>
          ) : null}
          {db?.actors?.length ? (
            <div className="detail-crew">主演 {db.actors.slice(0, 6).map((a) => a.name).join(' / ')}</div>
          ) : detail.actor ? (
            <div className="detail-crew">主演 {detail.actor}</div>
          ) : null}

          {loading && !intro ? (
            <div className="desc-skel" aria-hidden>
              <span />
              <span />
              <span />
            </div>
          ) : (
            <p className={`detail-desc${showFull ? ' full' : ''}`}>{intro || '这个站点没给简介。'}</p>
          )}
          {!loading && intro.length > 120 ? (
            <button type="button" className="link-btn" onClick={() => setShowFull((v) => !v)}>
              {showFull ? '收起' : '展开'}
            </button>
          ) : null}

          <div className="detail-actions">
            <button
              type="button"
              className="btn btn-primary btn-lg"
              disabled={!line}
              onClick={() => {
                if (saved && saved.lineIndex < lines.length) {
                  playFrom(saved.lineIndex, saved.epIndex)
                } else {
                  playFrom(0, 0)
                }
              }}
            >
              <Icon name="play" size={16} />
              {saved ? `继续播放 · ${saved.epName || `第 ${saved.epIndex + 1} 集`}` : '立即播放'}
            </button>
            <button
              type="button"
              className={`btn btn-lg${faved ? ' btn-soft' : ''}`}
              onClick={() =>
                void toggleFavorite({
                  siteId,
                  siteName: detail.siteName,
                  vodId,
                  name: detail.name,
                  pic: detail.pic,
                  remarks: detail.remarks,
                  score: detail.score
                })
              }
            >
              <Icon name="star" size={16} /> {faved ? '已收藏' : '收藏'}
            </button>
            {db?.id ? (
              <button type="button" className="btn btn-lg" onClick={() => setCmtOpen(true)}>
                <Icon name="chat" size={16} /> 短评 {comments.length ? comments.length : ''}
              </button>
            ) : (
              // 豆瓣没匹配上（大多是没填登录 Cookie 被 403）：别把入口藏了，直接把人送到豆瓣
              <button
                type="button"
                className="btn btn-lg"
                title="豆瓣需要登录 Cookie 才能在本页显示短评，这里直接打开豆瓣"
                onClick={() => {
                  toast('豆瓣没匹配到这部，已在浏览器打开搜索')
                  void window.api.openExternal(
                    `https://www.douban.com/search?q=${encodeURIComponent(detail.name)}`
                  )
                }}
              >
                <Icon name="chat" size={16} /> 豆瓣短评
              </button>
            )}
            <span className="muted fs-12">
              {metaLine([`${lines.length} 条线路`, `${line?.episodes.length ?? 0} 集`, detail.siteName])}
            </span>
          </div>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">选集</h3>
          <span className="section-more muted">
            {line ? `${lineLabel(line.name, lineIndex)} · ${line.episodes.length} 集` : ''}
          </span>
        </div>

        {/* 7 线路聚合：所有来源的所有线路收进一个下拉，挑哪条播哪条 */}
        {allLines.length > 1 || linesLoading ? (
          <div className="line-pick">
            <span className="line-pick-label">
              <Icon name="list" size={14} /> 全部线路
            </span>
            <select
              className="input line-select"
              aria-label="全部线路"
              value={`${siteId}|${vodId}|${Math.min(lineIndex, Math.max(0, lines.length - 1))}`}
              disabled={linesLoading && allLines.length <= 1}
              onChange={(e) => {
                const [s, v, l] = e.target.value.split('|')
                if (!s || !v) return
                const li = Number(l) || 0
                if (s === siteId && v === vodId) {
                  setLineIndex(Math.min(li, Math.max(0, lines.length - 1)))
                } else {
                  const q = detail?.name ? `?n=${encodeURIComponent(detail.name)}` : ''
                  navigate(
                    `/play/${encodeURIComponent(s)}/${encodeURIComponent(v)}/${li}/0${q}`
                  )
                }
              }}
            >
              {linesLoading && allLines.length <= 1 ? <option value="">正在汇总各站线路…</option> : null}
              {Array.from(
                allLines.reduce((m, it) => {
                  const k = `${it.siteId}|${it.vodId}`
                  const arr = m.get(k) ?? []
                  arr.push(it)
                  m.set(k, arr)
                  return m
                }, new Map<string, AllLineItem[]>())
              ).map(([k, list]) => (
                <optgroup
                  key={k}
                  label={`${list[0]?.siteName ?? ''}${list[0]?.current ? '（当前）' : ''}`}
                >
                  {list.map((it) => (
                    <option key={`${k}|${it.lineIndex}`} value={`${it.siteId}|${it.vodId}|${it.lineIndex}`}>
                      {it.siteName} · {it.lineName}
                      {it.episodes ? `（${it.episodes} 集）` : ''}
                      {it.current && it.lineIndex === lineIndex ? ' · 正在看' : ''}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <span className="muted fs-12 line-pick-hint">
              {linesLoading ? '还在汇总别的站…' : `${allLines.length} 条线路 · ${new Set(allLines.map((x) => `${x.siteId}|${x.vodId}`)).size} 个来源`}
            </span>
          </div>
        ) : null}

        <div className="chip-row">
          {lines.length
            ? lines.map((l, i) => (
                <button
                  type="button"
                  key={`${l.name}-${i}`}
                  className={`chip${i === lineIndex ? ' active' : ''}`}
                  onClick={() => setLineIndex(i)}
                >
                  {lineLabel(l.name, i)} <span className="chip-count">{l.episodes.length}</span>
                </button>
              ))
            : loading
              ? Array.from({ length: 4 }).map((_, i) => <span className="sk-chip" key={i} />)
              : null}
        </div>

        <div className="episode-grid">
          {line?.episodes.length
            ? line.episodes.map((ep, i) => {
                const isSaved = saved && saved.lineIndex === lineIndex && saved.epIndex === i
                return (
                  <button
                    type="button"
                    key={`${ep.url}-${i}`}
                    className={`episode${isSaved ? ' saved' : ''}`}
                    title={ep.name}
                    onClick={() => playFrom(lineIndex, i)}
                  >
                    {ep.name}
                  </button>
                )
              })
            : loading
              ? Array.from({ length: 12 }).map((_, i) => <span className="sk-ep" key={i} />)
              : null}
        </div>
      </section>

      {others.length || othersLoading ? (
        <section className="section">
          <div className="section-head">
            <h3 className="section-title">其它片源</h3>
            <span className="section-more muted">
              {othersLoading && !others.length
                ? '正在别的站点搜同名…'
                : `同一部片在 ${others.length + 1} 个站点都有`}
            </span>
          </div>
          <div className="source-row">
            <div className="source-chip active">
              <span className="source-name">{detail.siteName}</span>
              <span className="source-sub">当前</span>
            </div>
            {others.map((other) => (
              <button
                type="button"
                className="source-chip"
                key={`${other.siteId}-${other.vodId}`}
                onClick={() => {
                  const q = detail?.name ? `?n=${encodeURIComponent(detail.name)}` : ''
                  navigate(
                    `/play/${encodeURIComponent(other.siteId)}/${encodeURIComponent(other.vodId)}/0/0${q}`
                  )
                }}
              >
                <span className="source-name">{other.siteName}</span>
                <span className="source-sub">{other.remarks || '换这个源'}</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {castList.length ? (
        <section className="section cast-section">
          <div className="section-head">
            <h3 className="section-title">演职员</h3>
            <span className="section-more muted">
              {credits ? '资料来自豆瓣 · 点人看详情与代表作' : '点人看详情与代表作'}
            </span>
          </div>
          <div className="cast-row">
            {castList.slice(0, 20).map((p, i) => (
              <button
                type="button"
                className="cast-item"
                key={`${p.name}-${p.role ?? ''}-${i}`}
                disabled={!p.id && !p.name}
                title={p.id ? `查看 ${p.name} 的详情与作品` : p.name}
                onClick={() => void openActor(p)}
              >
                <div className="cast-avatar">
                  {p.avatar ? (
                    <img src={imgUrl(p.avatar, "https://movie.douban.com/", true)} alt={p.name} loading="lazy" referrerPolicy="no-referrer" />
                  ) : null}
                  <span>{p.name.slice(0, 1)}</span>
                </div>
                <div className="cast-name" title={p.name}>
                  {p.name}
                </div>
                <div className="cast-role" title={p.role || '演员'}>
                  {p.role || '演员'}
                </div>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {db ? (
        <section className="section">
          <div className="section-head">
            <h3 className="section-title">豆瓣短评</h3>
            <div className="section-actions">
              {!cmtOpen ? (
                <button type="button" className="link-btn" onClick={() => setCmtOpen(true)}>
                  看热门短评
                </button>
              ) : null}
              <button
                type="button"
                className="link-btn"
                onClick={() => void window.api.openExternal(`${db.url}comments?status=P`)}
              >
                豆瓣全部短评 →
              </button>
            </div>
          </div>

          {cmtOpen ? (
            comments.length ? (
              <div className="comment-list">
                {comments.map((c, i) => (
                  <div className="comment-item" key={`${c.user}-${i}`}>
                    <div className="comment-avatar">
                      {c.avatar ? <img src={imgUrl(c.avatar, "https://movie.douban.com/", true)} alt={c.user} loading="lazy" referrerPolicy="no-referrer" /> : null}
                      <span>{c.user.slice(0, 1)}</span>
                    </div>
                    <div className="comment-body">
                      <div className="comment-head">
                        <span className="comment-user">{c.user}</span>
                        {c.rating ? <span className="comment-stars">{starsOf(c.rating)}</span> : null}
                        {c.votes ? <span className="comment-votes">👍 {c.votes}</span> : null}
                      </div>
                      <p className="comment-text">{c.text}</p>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted fs-13">这部片在豆瓣还没有短评。</p>
            )
          ) : (
            <p className="muted fs-13">
              {db.ratingCount
                ? `豆瓣 ${countText(db.ratingCount)}，点「看热门短评」抓一批过来。`
                : '点「看热门短评」抓一批过来。'}
            </p>
          )}
        </section>
      ) : null}

      {actorOpen ? (
        <div className="actor-mask" onClick={() => setActorOpen(false)}>
          <div className="actor-modal" role="dialog" aria-modal="true" aria-label="演员详情" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="actor-close" aria-label="关闭演员详情" onClick={() => setActorOpen(false)}>
              <Icon name="close" size={18} />
            </button>
            <div className="actor-head">
              <div className="actor-avatar-big">
                {actorInfo?.avatar ? <img src={imgUrl(actorInfo.avatar, "https://movie.douban.com/", true)} alt={actorInfo.name || actorQuery} referrerPolicy="no-referrer" /> : null}
                <span>{(actorInfo?.name || actorQuery || '?').slice(0, 1)}</span>
              </div>
              <div className="actor-head-copy">
                <h2 className="actor-name">
                  {actorInfo?.name || actorQuery}
                  {actorInfo?.latin ? <span className="actor-latin">{actorInfo.latin}</span> : null}
                </h2>
                {actorInfo?.info?.length ? (
                  <div className="actor-facts">
                    {actorInfo.info.slice(0, 6).map(([k, v]) => (
                      <span className="tag" key={`${k}-${v}`}>
                        {k}：{v}
                      </span>
                    ))}
                  </div>
                ) : null}
                <p className="actor-sub muted">
                  {actorLoading
                    ? '正在读取豆瓣影人资料与代表作…'
                    : actorInfo
                      ? `出演作品按知名度排序，共展示 ${actorInfo.works.length} 部`
                      : '这部片的演员还没匹配到豆瓣影人 ID，暂时看不了完整代表作。'}
                </p>
              </div>
            </div>
            <div className="actor-body">
              {actorLoading ? (
                <div className="actor-works">
                  {Array.from({ length: 10 }).map((_, i) => (
                    <span className="actor-work-sk" key={i} />
                  ))}
                </div>
              ) : actorInfo?.works?.length ? (
                <div className="actor-works">
                  {actorInfo.works.map((w) => (
                    <button
                      type="button"
                      className="actor-work"
                      key={w.id}
                      title={`${w.title}${w.year ? `（${w.year}）` : ''} · 点开看片`}
                      disabled={Boolean(workBusy)}
                      onClick={() => void openWork(w.title, w.year)}
                    >
                      <span className="actor-work-poster">
                        {w.pic ? <img src={imgUrl(w.pic, undefined, true)} alt={w.title} loading="lazy" /> : null}
                        {w.rating > 0 ? <span className="actor-work-score">{w.rating.toFixed(1)}</span> : null}
                        {workBusy === w.title ? <span className="actor-work-busy">查找中…</span> : null}
                      </span>
                      <span className="actor-work-name">{w.title}</span>
                      <span className="actor-work-sub muted">
                        {w.year || '—'}
                        {w.roles?.length ? ` · ${w.roles.join(' / ')}` : ''}
                        {w.count ? ` · ${countText(w.count)}` : ''}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="muted fs-13">豆瓣暂时没有给出这位影人的作品列表。</p>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
