import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import type { CatKey, Vod } from '@shared/types'
import { Icon } from '@/components/Icon'
import { Poster } from '@/components/Poster'
import { imgCss, imgUrl } from '@/lib/img'
import { metaKeyOf } from '@/lib/rating'
import { cardMeta, cardMetaLines } from '@/lib/cardMeta'
import { useDoubanFilter } from '@/lib/doubanFilter'
import { primeRatings, useStore } from '@/store'
import { useDoubanMark } from './DoubanMarkMenu'

const FEEDS_KEY = 'moviesmx.homeShowcase.feeds.v1'
const BGS_KEY = 'moviesmx.homeShowcase.bgs.v1'
const FEED_TTL = 10 * 60 * 1000
const BG_TTL = 7 * 24 * 60 * 60 * 1000
const BG_MISS_TTL = 6 * 60 * 60 * 1000
const FEED_KEYS: CatKey[] = ['movie', 'tv', 'show', 'doc']

interface ShowcaseCache {
  at: number
  feeds: Partial<Record<CatKey, Vod[]>>
}

interface BgCacheItem {
  url: string
  referer?: string
  at: number
}

function readFeedCache(): ShowcaseCache | null {
  try {
    const raw = localStorage.getItem(FEEDS_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as ShowcaseCache
    if (!data || typeof data.at !== 'number' || !data.feeds) return null
    return data
  } catch {
    return null
  }
}

function cacheFresh(c: ShowcaseCache | null): boolean {
  return Boolean(
    c &&
      Date.now() - c.at < FEED_TTL &&
      FEED_KEYS.every((k) => Array.isArray(c.feeds[k]) && (c.feeds[k] as Vod[]).length > 0)
  )
}

function readBgCache(): Record<string, BgCacheItem> {
  try {
    const raw = localStorage.getItem(BGS_KEY)
    if (!raw) return {}
    const data = JSON.parse(raw) as Record<string, BgCacheItem>
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

function writeBgCache(data: Record<string, BgCacheItem>): void {
  try {
    localStorage.setItem(BGS_KEY, JSON.stringify(data))
  } catch {
    /* 缓存写失败不影响展示 */
  }
}

function bgFresh(item: BgCacheItem | undefined): boolean {
  if (!item) return false
  const ttl = item.url ? BG_TTL : BG_MISS_TTL
  return Date.now() - item.at < ttl
}

function normName(s: string): string {
  return String(s ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
}

function yearNum(v: Vod): number {
  const m = String(v.year ?? '').match(/\d{4}/)
  return m ? Number(m[0]) : 0
}

/** 评分优先用豆瓣缓存，还没查到的先用采集站片单自带分数兜底，保证高分榜排序和弹层不为空 */
function scoreOf(v: Vod, ratings: Record<string, { douban?: number }>): { score: number; source: 'douban' | 'feed' | '' } {
  const d = ratings[metaKeyOf(v.name, v.year)]?.douban ?? 0
  if (d > 0) return { score: d, source: 'douban' }
  const n = Number.parseFloat(String(v.score ?? ''))
  if (Number.isFinite(n) && n > 0 && n <= 10) return { score: n, source: 'feed' }
  return { score: 0, source: '' }
}

function uniqueVods(items: Vod[]): Vod[] {
  const seen = new Set<string>()
  const out: Vod[] = []
  for (const v of items) {
    if (!v || !v.name || !v.siteId || !v.vodId) continue
    const k = normName(v.name)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(v)
  }
  return out
}

function sortLatest(items: Vod[]): Vod[] {
  return items
    .map((v, i) => ({ v, i }))
    .sort((a, b) => yearNum(b.v) - yearNum(a.v) || a.i - b.i)
    .map((x) => x.v)
}

function pickDeterministic(list: Vod[], count: number, seed: number): Vod[] {
  const pool = list.slice(0, Math.max(count, 40))
  if (pool.length <= count) return pool
  let s = seed % 2147483647
  if (s <= 0) s += 2147483646
  const rnd = (): number => {
    s = (s * 16807) % 2147483647
    return (s - 1) / 2147483646
  }
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    const t = pool[i]
    pool[i] = pool[j]
    pool[j] = t
  }
  return pool.slice(0, count)
}

function detailPath(v: Vod): string {
  return `/detail/${encodeURIComponent(v.siteId)}/${encodeURIComponent(v.vodId)}`
}

interface CardDef {
  id: string
  title: string
  sub: string
  tone: string
  feed: CatKey
  mode: 'latest' | 'rated'
}

const CARDS: CardDef[] = [
  { id: 'new-movie', title: '近期新片', sub: '院线新片', tone: 'blue', feed: 'movie', mode: 'latest' },
  { id: 'new-tv', title: '近期新剧', sub: '热播剧集', tone: 'violet', feed: 'tv', mode: 'latest' },
  { id: 'new-show', title: '近期新综艺', sub: '下饭综艺', tone: 'amber', feed: 'show', mode: 'latest' },
  { id: 'top-movie', title: '豆瓣高分电影', sub: '口碑电影榜', tone: 'rose', feed: 'movie', mode: 'rated' },
  { id: 'top-tv', title: '豆瓣高分剧集', sub: '高分好剧榜', tone: 'teal', feed: 'tv', mode: 'rated' },
  { id: 'doc-pick', title: '纪录片精选', sub: '高分纪录片', tone: 'green', feed: 'doc', mode: 'rated' }
]

interface CardView {
  def: CardDef
  all: Vod[]
  mini: Vod[]
}

function MiniRail({
  items,
  onOpen
}: {
  items: Vod[]
  onOpen: (v: Vod) => void
}): JSX.Element {
  const railRef = useRef<HTMLDivElement>(null)
  const drag = useRef({ down: false, moved: false, x: 0, left: 0, id: -1 })
  const suppressClick = useRef(false)
  const targetRef = useRef<number | null>(null)
  const rafRef = useRef(0)
  const { openMenu } = useDoubanMark()

  const stopSmooth = (): void => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
    targetRef.current = null
  }

  const smoothScrollTo = (target: number): void => {
    const el = railRef.current
    if (!el) return
    const max = Math.max(0, el.scrollWidth - el.clientWidth)
    targetRef.current = Math.max(0, Math.min(max, target))
    if (rafRef.current) return
    const step = (): void => {
      const node = railRef.current
      if (!node) {
        rafRef.current = 0
        return
      }
      const goal = targetRef.current ?? node.scrollLeft
      const diff = goal - node.scrollLeft
      if (Math.abs(diff) < 0.6) {
        node.scrollLeft = goal
        targetRef.current = null
        rafRef.current = 0
        return
      }
      node.scrollLeft += diff * 0.18
      rafRef.current = requestAnimationFrame(step)
    }
    rafRef.current = requestAnimationFrame(step)
  }

  useEffect(() => {
    const el = railRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      if (el.scrollWidth <= el.clientWidth + 1) return
      let d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX
      if (!d) return
      if (e.deltaMode === 1) d *= 16
      else if (e.deltaMode === 2) d *= el.clientWidth * 0.85
      e.preventDefault()
      smoothScrollTo((targetRef.current ?? el.scrollLeft) + d)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', onWheel)
      stopSmooth()
    }
  }, [])

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const el = railRef.current
    const d = drag.current
    if (d.moved) {
      suppressClick.current = true
      window.setTimeout(() => {
        suppressClick.current = false
      }, 80)
    }
    d.down = false
    d.moved = false
    d.id = -1
    el?.classList.remove('dragging')
    try {
      if (el && e.pointerId != null && el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
  }

  const nudge = (dir: number): void => {
    const el = railRef.current
    if (!el) return
    smoothScrollTo((targetRef.current ?? el.scrollLeft) + dir * 232)
  }

  return (
    <div className="hdc-rail-wrap">
      <div
        ref={railRef}
        className="hdc-rail"
        onPointerDown={(e) => {
          if (e.button !== 0) return
          const el = railRef.current
          if (!el) return
          stopSmooth()
          drag.current = { down: true, moved: false, x: e.clientX, left: el.scrollLeft, id: e.pointerId }
        }}
        onPointerMove={(e) => {
          const el = railRef.current
          const d = drag.current
          if (!el || !d.down) return
          const dx = e.clientX - d.x
          if (!d.moved && Math.abs(dx) > 6) {
            d.moved = true
            el.classList.add('dragging')
            try {
              el.setPointerCapture(e.pointerId)
            } catch {
              /* ignore */
            }
          }
          if (d.moved) {
            e.preventDefault()
            el.scrollLeft = d.left - dx
          }
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClickCapture={(e) => {
          if (suppressClick.current) {
            e.preventDefault()
            e.stopPropagation()
          }
        }}
      >
        {items.map((v, i) => {
          const metaLines = cardMetaLines(v.remarks, v.year, v.area, v.typeName)
          return (
            <button
              key={`mini-${v.siteId}-${v.vodId}`}
              type="button"
              className="hdc-mini"
              title={v.name}
              onContextMenu={(e) => openMenu(v, e)}
              onClick={() => {
                if (!suppressClick.current) onOpen(v)
              }}
            >
              <Poster
                className="hdc-mini-poster"
                src={v.pic}
                name={v.name}
                year={v.year}
                siteId={v.siteId}
                vodId={v.vodId}
                noBadge
                eager={i < 5}
              />
              <span className="hdc-mini-name">{v.name}</span>
              {metaLines.length ? (
                <span className="hdc-mini-sub">
                  {metaLines.map((line, li) => (
                    <span key={li}>{line}</span>
                  ))}
                </span>
              ) : null}
            </button>
          )
        })}
      </div>
      <button
        type="button"
        className="hdc-rail-btn left"
        aria-label="向左翻"
        onClick={() => nudge(-1)}
      >
        <Icon name="chevron-left" size={14} />
      </button>
      <button
        type="button"
        className="hdc-rail-btn right"
        aria-label="向右翻"
        onClick={() => nudge(1)}
      >
        <Icon name="chevron-right" size={14} />
      </button>
    </div>
  )
}

/**
 * PC 首页左侧榜单大卡片：
 * 六张榜单（近期新片 / 新剧 / 新综艺 / 豆瓣高分电影 / 剧集 / 纪录片），
 * 整卡背景图 + 横滑竖版迷你海报；右上角「全部」打开排名弹层。
 */
type SheetView = 'poster' | 'list'
const SHEET_VIEW_KEY = 'moviesmx.hdcview'

export function HomeShowcase({ children }: { children?: ReactNode }): JSX.Element | null {
  const navigate = useNavigate()
  const ratings = useStore((s) => s.ratings)
  const { active: hideWatched, isWatched } = useDoubanFilter()
  const { openMenu } = useDoubanMark()
  const [feeds, setFeeds] = useState<Partial<Record<CatKey, Vod[]>>>(() => readFeedCache()?.feeds ?? {})
  const [loading, setLoading] = useState<boolean>(() => !cacheFresh(readFeedCache()))
  const [openId, setOpenId] = useState<string>('')
  const [sheetView, setSheetView] = useState<SheetView>(() =>
    localStorage.getItem(SHEET_VIEW_KEY) === 'list' ? 'list' : 'poster'
  )
  const [backdrops, setBackdrops] = useState<Record<string, { url: string; referer?: string }>>({})
  const loadedAt = useRef<number>(readFeedCache()?.at ?? 0)
  const backdropTried = useRef<Set<string>>(new Set())
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  /* 片单：优先本地缓存；空片单自动重试，重试仍空则只留在内存里，不写缓存 */
  useEffect(() => {
    if (cacheFresh(readFeedCache())) return
    let alive = true
    let timer = 0
    let pending = FEED_KEYS.length
    setLoading(true)
    const finish = (): void => {
      if (!alive) return
      pending -= 1
      if (pending === 0) {
        setLoading(false)
        loadedAt.current = Date.now()
      }
    }
    const load = (key: CatKey, attempt: number): void => {
      void window.api
        .categoryFeed(key, 0)
        .then((feed) => {
          if (!alive) return
          const items = feed?.items ?? []
          if (items.length) {
            setFeeds((prev) => ({ ...prev, [key]: items }))
            finish()
          } else if (attempt < 2) {
            timer = window.setTimeout(() => load(key, attempt + 1), 700 * (attempt + 1))
          } else {
            finish()
          }
        })
        .catch(() => {
          if (!alive) return
          if (attempt < 2) {
            timer = window.setTimeout(() => load(key, attempt + 1), 700 * (attempt + 1))
          } else {
            finish()
          }
        })
    }
    for (const key of FEED_KEYS) load(key, 0)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [])

  /* 四张片单都非空才落缓存；空片单绝不写缓存 */
  useEffect(() => {
    if (loading) return
    if (!FEED_KEYS.every((k) => (feeds[k]?.length ?? 0) > 0)) return
    try {
      const payload: ShowcaseCache = { at: loadedAt.current || Date.now(), feeds }
      localStorage.setItem(FEEDS_KEY, JSON.stringify(payload))
    } catch {
      /* 缓存写失败不影响展示 */
    }
  }, [feeds, loading])

  const day = Math.floor(Date.now() / 86400000)

  const views = useMemo<CardView[]>(() => {
    const normalized: Partial<Record<CatKey, Vod[]>> = {}
    for (const key of FEED_KEYS) {
      const list = uniqueVods(feeds[key] ?? [])
      normalized[key] = list.filter((v) => !isWatched(v))
    }
    const latestByFeed: Partial<Record<CatKey, Vod[]>> = {}
    for (const key of FEED_KEYS) latestByFeed[key] = sortLatest(normalized[key] ?? [])

    return CARDS.map((def, idx) => {
      const raw = normalized[def.feed] ?? []
      let all: Vod[]
      if (def.mode === 'latest') {
        all = latestByFeed[def.feed] ?? []
      } else {
        // 高分榜：有豆瓣分的按分数从高到低排前排；还没拿到分的按年份兜底排在后面，片单不会因为评分没回来而变空
        all = raw
          .map((v) => {
            const s = scoreOf(v, ratings).score
            return { v, s, y: yearNum(v) }
          })
          .sort((a, b) => b.s - a.s || b.y - a.y)
          .map((x) => x.v)
      }
      const mini = pickDeterministic(all, 12, day * 53 + idx * 71 + 11)
      return { def, all, mini }
    })
  }, [feeds, ratings, day, isWatched])

  /* 卡片背景：取每张卡第一部（首张迷你海报）的横版 backdrop，本地缓存 */
  useEffect(() => {
    const api = (window.api.meta as unknown as { backdrop?: (v: Vod) => Promise<{ url: string; referer?: string } | null> })
      .backdrop
    const cache = readBgCache()
    for (const view of views) {
      const bg = view.mini[0] ?? view.all[0]
      if (!bg || !bg.name) continue
      const key = `${bg.siteId}:${bg.vodId}`
      const triedKey = `${view.def.id}|${key}`
      if (backdropTried.current.has(triedKey)) continue
      const cached = cache[key]
      if (cached && bgFresh(cached)) {
        backdropTried.current.add(triedKey)
        if (cached.url) {
          setBackdrops((prev) =>
            prev[view.def.id]?.url === cached.url
              ? prev
              : { ...prev, [view.def.id]: { url: cached.url, referer: cached.referer } }
          )
          const im = new Image()
          im.src = imgUrl(cached.url, cached.referer)
        }
        continue
      }
      if (!api) continue
      backdropTried.current.add(triedKey)
      void api(bg)
        .then((r) => {
          if (!mounted.current) return
          const url = r?.url || ''
          const referer = r?.referer
          const next = { ...readBgCache(), [key]: { url, referer, at: Date.now() } }
          writeBgCache(next)
          if (url) {
            setBackdrops((prev) =>
              prev[view.def.id]?.url === url ? prev : { ...prev, [view.def.id]: { url, referer } }
            )
            const im = new Image()
            im.src = imgUrl(url, referer)
          }
        })
        .catch(() => {
          backdropTried.current.delete(triedKey)
        })
    }
  }, [views])

  /* 先点亮迷你海报们的评分提示，高分榜和弹层分数能尽快出来 */
  const primeList = useMemo(
    () => {
      // 高分榜优先预热，保证「豆瓣高分电影 / 剧集 / 纪录片」能先拿到分；近期榜随后
      const rated = views.filter((v) => v.def.mode === 'rated')
      const latest = views.filter((v) => v.def.mode !== 'rated')
      return [...rated, ...latest]
        .flatMap((v) => [v.mini, v.all.slice(0, 50)])
        .flat()
        .filter((v, i, arr) => arr.findIndex((x) => metaKeyOf(x.name, x.year) === metaKeyOf(v.name, v.year)) === i)
        .slice(0, 220)
        .map((v) => ({ name: v.name, year: v.year ?? '', sub: v.sub ?? '' }))
    },
    [views]
  )
  useEffect(() => {
    if (primeList.length) void primeRatings(primeList)
  }, [primeList])

  const openView = openId ? views.find((v) => v.def.id === openId) ?? null : null

  useEffect(() => {
    if (!openId) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const close = (): void => setOpenId('')
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prev
      window.removeEventListener('keydown', onKey)
    }
  }, [openId])

  useEffect(() => {
    if (!openView) return
    const list = openView.all.slice(0, 80).map((v) => ({ name: v.name, year: v.year ?? '', sub: v.sub ?? '' }))
    if (list.length) void primeRatings(list)
  }, [openView])

  const setSheetViewAndStore = (next: SheetView): void => {
    setSheetView(next)
    localStorage.setItem(SHEET_VIEW_KEY, next)
  }

  const openDetail = (v: Vod): void => {
    navigate(detailPath(v), { state: v })
  }

  return (
    <>
      <div className="picks-mosaic" aria-label="热门榜单与口碑好片">
          {views.map(({ def, all, mini }) => {
            const first = mini[0] ?? all[0]
            const bg = backdrops[def.id]
            const bgSrc = bg?.url || first?.pic || ''
            const hasBg = Boolean(bg?.url)
            return (
              <article className={`hdc-card tone-${def.tone}${hasBg ? ' has-backdrop' : ''}`} key={def.id}>
                <div
                  className="hdc-bg"
                  style={{ backgroundImage: bgSrc ? imgCss(bgSrc, bg?.referer) : undefined }}
                />
                <div className="hdc-shade" />
                <header className="hdc-head">
                  <div className="hdc-titlewrap">
                    <div className="hdc-titles">
                      <h3 className="hdc-title">{def.title}</h3>
                      <span className="hdc-sub">{def.sub}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="hdc-all"
                    disabled={!all.length}
                    onClick={() => setOpenId(def.id)}
                    aria-label={`查看${def.title}全部榜单`}
                  >
                    全部 <Icon name="chevron-right" size={13} />
                  </button>
                </header>
                {mini.length ? (
                  <MiniRail items={mini} onOpen={openDetail} />
                ) : (
                  <div className="hdc-empty">
                    {loading
                      ? '正在加载片单…'
                      : hideWatched && (feeds[def.feed]?.length ?? 0) > 0
                        ? '看过的影片已按设置隐藏'
                        : '暂无片源'}
                  </div>
                )}
              </article>
            )
          })}
        {children}
      </div>

      {openView
        ? createPortal(
            <div
              className="hdc-sheet-mask"
              onPointerDown={(e) => {
                if (e.target === e.currentTarget) setOpenId('')
              }}
              onClick={(e) => {
                if (e.target === e.currentTarget) setOpenId('')
              }}
            >
              <div
                className={`hdc-sheet${sheetView === 'poster' ? ' is-poster' : ' is-list'}`}
                role="dialog"
                aria-modal="true"
                aria-label={`${openView.def.title}榜单`}
              >
                <header className="hdc-sheet-head">
                  <div className="hdc-sheet-titling">
                    <h3>{openView.def.title}</h3>
                    <span>
                      {openView.def.sub} · 共 {openView.all.length} 部
                    </span>
                  </div>
                  <div className="hdc-sheet-actions">
                    <div className="seg seg-sm hdc-sheet-viewseg" role="group" aria-label="弹层视图切换">
                      <button
                        type="button"
                        className={sheetView === 'poster' ? 'on' : ''}
                        onClick={() => setSheetViewAndStore('poster')}
                      >
                        <Icon name="grid" size={12} /> 大海报
                      </button>
                      <button
                        type="button"
                        className={sheetView === 'list' ? 'on' : ''}
                        onClick={() => setSheetViewAndStore('list')}
                      >
                        <Icon name="list" size={12} /> 列表
                      </button>
                    </div>
                    <button
                      type="button"
                      className="hdc-sheet-close"
                      aria-label="关闭"
                      onClick={() => setOpenId('')}
                    >
                      <Icon name="close" size={18} />
                    </button>
                  </div>
                </header>
                {sheetView === 'poster' ? (
                  <div className="hdc-sheet-grid">
                    {openView.all.slice(0, 80).map((v, i) => {
                      const sc = scoreOf(v, ratings)
                      const baseMeta = cardMeta(v.remarks, v.year, v.siteName, v.area, v.typeName) || '暂无年份'
                      const meta = `${baseMeta}${
                        sc.score > 0
                          ? ` · ${sc.source === 'douban' ? '豆瓣' : '评分'} ${sc.score.toFixed(1)}`
                          : ''
                      }`.replace(/\s*·\s*/g, '·')
                      return (
                        <button
                          key={`${v.siteId}-${v.vodId}`}
                          type="button"
                          className="hdc-poster-card"
                          onContextMenu={(e) => openMenu(v, e)}
                          onClick={() => {
                            setOpenId('')
                            openDetail(v)
                          }}
                        >
                          <span className="hdc-poster-pic">
                            <Poster
                              src={v.pic}
                              name={v.name}
                              year={v.year}
                              siteId={v.siteId}
                              vodId={v.vodId}
                              noBadge
                              eager={i < 12}
                            />
                            <span className={`hdc-poster-no${i < 3 ? ' top' : ''}`}>{i + 1}</span>
                          </span>
                          <span className="hdc-poster-name" title={v.name}>
                            {v.name}
                          </span>
                          <span className="hdc-poster-meta" title={meta}>
                            {meta}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <div className="hdc-sheet-list">
                    {openView.all.slice(0, 80).map((v, i) => {
                      const sc = scoreOf(v, ratings)
                      return (
                        <button
                          key={`${v.siteId}-${v.vodId}`}
                          type="button"
                          className="hdc-rank-row"
                          onContextMenu={(e) => openMenu(v, e)}
                          onClick={() => {
                            setOpenId('')
                            openDetail(v)
                          }}
                        >
                          <span className={`hdc-rank-no${i < 3 ? ' top' : ''}`}>{i + 1}</span>
                          <Poster
                            className="hdc-rank-thumb"
                            src={v.pic}
                            name={v.name}
                            year={v.year}
                            siteId={v.siteId}
                            vodId={v.vodId}
                            noBadge
                            eager={i < 10}
                          />
                          <span className="hdc-row-text">
                            <span className="hdc-row-name">{v.name}</span>
                            <span className="hdc-row-meta">
                              {cardMeta(v.remarks, v.year, v.siteName, v.area, v.typeName) || '暂无年份'}
                            </span>
                          </span>
                          <span className={`hdc-rank-score${sc.score > 0 ? '' : ' muted'}`}>
                            {sc.score > 0 ? `${sc.source === 'douban' ? '豆瓣' : '评分'} ${sc.score.toFixed(1)}` : '暂无评分'}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  )
}