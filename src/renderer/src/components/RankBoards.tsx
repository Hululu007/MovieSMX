import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import type { RankBoard, RankEntry, Vod } from '@shared/types'
import { Icon } from '@/components/Icon'
import { Poster } from '@/components/Poster'
import { imgCss } from '@/lib/img'
import { useDoubanFilter } from '@/lib/doubanFilter'
import { useDoubanMark } from './DoubanMarkMenu'

type SheetView = 'poster' | 'list'
const SHEET_VIEW_KEY = 'moviesmx.rankview'
const RANK_TABS = new Set(['anime', 'movie', 'tv', 'doc', 'show'])
const RANK_TONES: Record<string, string[]> = {
  home: ['blue', 'violet', 'amber', 'green'],
  anime: ['pink', 'sky', 'amber', 'violet'],
  movie: ['blue', 'rose', 'teal', 'amber'],
  tv: ['violet', 'teal', 'amber', 'blue'],
  doc: ['green', 'teal', 'blue', 'amber'],
  show: ['amber', 'rose', 'violet', 'teal']
}

export function hasRankBoards(cat: string): boolean {
  return RANK_TABS.has(cat)
}

function detailPath(v: Vod): string {
  return `/detail/${encodeURIComponent(v.siteId)}/${encodeURIComponent(v.vodId)}`
}

function entryMeta(e: RankEntry): string[] {
  const lines: string[] = []
  const first = [e.year, e.remarks].filter(Boolean).join(' · ')
  if (first) lines.push(first)
  if (e.score && e.score !== '0.0' && e.score !== '0') lines.push(`评分 ${e.score}`)
  return lines.slice(0, 2)
}

function formatRankTime(ts: number): string {
  const d = new Date(ts)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}`
}

function RankRail({
  items,
  onOpen
}: {
  items: RankEntry[]
  onOpen: (e: RankEntry) => void
}): JSX.Element {
  const railRef = useRef<HTMLDivElement>(null)
  const drag = useRef({ down: false, moved: false, x: 0, left: 0, id: -1 })
  const suppressClick = useRef(false)
  const targetRef = useRef<number | null>(null)
  const rafRef = useRef(0)
  const [fits, setFits] = useState(false)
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

  // 所有小卡已完整展示时不再横向拦截滚轮，并把箭头收起，滚轮回归页面上下滚动
  useEffect(() => {
    const el = railRef.current
    if (!el) return
    const check = (): void => {
      const fit = el.scrollWidth <= el.clientWidth + 1
      setFits(fit)
      if (fit) {
        stopSmooth()
        el.scrollLeft = 0
      }
    }
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    window.addEventListener('resize', check)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', check)
    }
  }, [items.length])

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
    <div className={`hdc-rail-wrap${fits ? ' is-fit' : ''}`}>
      <div
        ref={railRef}
        className={`hdc-rail${fits ? ' is-fit' : ''}`}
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
        {items.map((e, i) => {
          const metaLines = entryMeta(e)
          const key = `rank-mini-${e.id}-${i}`
          return (
            <button
              key={key}
              type="button"
              className="hdc-mini"
              title={e.name}
              onContextMenu={(ev) => {
                if (e.vod) openMenu(e.vod, ev)
              }}
              onClick={() => {
                if (!suppressClick.current) onOpen(e)
              }}
            >
              <Poster
                className="hdc-mini-poster"
                src={e.pic}
                name={e.name}
                year={e.year}
                siteId={e.vod?.siteId}
                vodId={e.vod?.vodId}
                noBadge
                eager={i < 6}
              />
              <span className="hdc-mini-name">{e.name}</span>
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
      <button type="button" className="hdc-rail-btn left" aria-label="向左翻" onClick={() => nudge(-1)}>
        <Icon name="chevron-left" size={14} />
      </button>
      <button type="button" className="hdc-rail-btn right" aria-label="向右翻" onClick={() => nudge(1)}>
        <Icon name="chevron-right" size={14} />
      </button>
    </div>
  )
}

/**
 * 榜单大卡拼图：分类页和首页共用。
 * 大卡占左侧 3 列，右侧留 2 列普通卡片，逐行往下排。
 */
export function RankBoardMosaic({
  boards,
  cat,
  loading = false,
  skeletonCount,
  children
}: {
  boards: RankBoard[]
  cat: string
  loading?: boolean
  skeletonCount?: number
  children?: ReactNode
}): JSX.Element | null {
  const navigate = useNavigate()
  const { active: hideWatched, isWatched } = useDoubanFilter()
  const { openMenu } = useDoubanMark()
  const [openId, setOpenId] = useState('')
  const [sheetView, setSheetView] = useState<SheetView>(() =>
    localStorage.getItem(SHEET_VIEW_KEY) === 'list' ? 'list' : 'poster'
  )
  /** 每张大卡随机固定一张已加载小海报做磨砂底，同一会话内不随重渲染跳动 */
  const bgPicks = useRef<Record<string, string>>({})

  const views = useMemo(
    () =>
      boards.map((b) => ({
        ...b,
        all: b.entries.filter((e) => !(hideWatched && e.vod && isWatched(e.vod)))
      })),
    [boards, hideWatched, isWatched]
  )

  const openBoard = openId ? views.find((b) => b.id === openId) ?? null : null

  useEffect(() => {
    if (!openBoard) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpenId('')
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prev
      window.removeEventListener('keydown', onKey)
    }
  }, [openBoard])

  const hasKids = Array.isArray(children) ? children.some(Boolean) : Boolean(children)
  if (!views.length && !loading && !hasKids) return null

  const openEntry = (e: RankEntry): void => {
    if (e.vod) {
      navigate(detailPath(e.vod), { state: e.vod })
    } else {
      navigate(`/search?wd=${encodeURIComponent(e.name)}`)
    }
  }

  const setSheetViewAndStore = (next: SheetView): void => {
    setSheetView(next)
    localStorage.setItem(SHEET_VIEW_KEY, next)
  }

  return (
    <>
      <div className="picks-mosaic rank-mosaic" aria-label="热门榜单与分类片单">
        {views.length
          ? views.map((board, idx) => {
              const mini = board.all.slice(0, 6)
              const first = mini[0] ?? board.all[0]
              // 大卡背景从当前已加载的迷你海报里随机抽一张（同一缩略图缓存，不额外拉大图），
              // 再在 CSS 里压暗、模糊、半透明，做成深色磨砂底。
              const bgPool = mini.map((e) => e.pic || e.backdrop).filter(Boolean) as string[]
              let picked: string | undefined = bgPicks.current[board.id]
              if (!picked && bgPool.length) {
                picked = bgPool[Math.floor(Math.random() * bgPool.length)]
                bgPicks.current[board.id] = picked
              }
              const bg = picked || first?.pic || first?.backdrop || ''
              const bgRef = bg && /doubanio\.com/i.test(bg) ? 'https://m.douban.com/' : undefined
              const tones = RANK_TONES[cat] ?? ['blue', 'teal', 'amber']
              const tone = tones[idx % tones.length]
              return (
                <article
                  key={board.id}
                  className={`hdc-card rank-card tone-${tone}${bg ? ' has-backdrop' : ''}`}
                >
                  <div
                    className="hdc-bg"
                    style={{ backgroundImage: bg ? imgCss(bg, bgRef, true) : undefined }}
                  />
                  <div className="hdc-shade" />
                  <header className="hdc-head">
                    <div className="hdc-titlewrap">
                      <div className="hdc-titles">
                        <h3 className="hdc-title">{board.title}</h3>
                        <span className="hdc-sub">
                          {board.all.length} 部 · {board.sub}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="hdc-all"
                      disabled={!board.all.length}
                      onClick={() => setOpenId(board.id)}
                      aria-label={`查看${board.title}全部榜单`}
                    >
                      全部 <Icon name="chevron-right" size={13} />
                    </button>
                  </header>
                  {mini.length ? (
                    <RankRail items={mini} onOpen={openEntry} />
                  ) : (
                    <div className="hdc-empty">暂无片源</div>
                  )}
                  <span className="hdc-source-badge" title="数据源与更新时间">
                    {board.source} · {formatRankTime(board.updatedAt)} 更新
                  </span>
                </article>
              )
            })
          : loading
            ? Array.from({ length: skeletonCount ?? 4 }, (_, i) => (
                <div className="hdc-card rank-card is-skeleton" key={`rank-sk-${i}`} aria-hidden>
                  <span className="skeleton sk-line" />
                  <span className="skeleton sk-line sm" />
                </div>
              ))
            : null}
        {children}
      </div>

      {openBoard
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
                aria-label={`${openBoard.title}榜单`}
              >
                <header className="hdc-sheet-head">
                  <div className="hdc-sheet-titling">
                    <h3>{openBoard.title}</h3>
                    <span>
                      {openBoard.sub} · 共 {openBoard.all.length} 部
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
                    <button type="button" className="hdc-sheet-close" aria-label="关闭" onClick={() => setOpenId('')}>
                      <Icon name="close" size={18} />
                    </button>
                  </div>
                </header>
                {sheetView === 'poster' ? (
                  <div className="hdc-sheet-grid">
                    {openBoard.all.slice(0, 80).map((e, i) => {
                      const meta = entryMeta(e).join(' · ') || '暂无信息'
                      return (
                        <button
                          key={`${e.id}-${i}`}
                          type="button"
                          className="hdc-poster-card"
                          onContextMenu={(ev) => {
                            if (e.vod) openMenu(e.vod, ev)
                          }}
                          onClick={() => {
                            setOpenId('')
                            openEntry(e)
                          }}
                        >
                          <span className="hdc-poster-pic">
                            <Poster
                              src={e.pic}
                              name={e.name}
                              year={e.year}
                              siteId={e.vod?.siteId}
                              vodId={e.vod?.vodId}
                              noBadge
                              eager={i < 12}
                            />
                            <span className={`hdc-poster-no${i < 3 ? ' top' : ''}`}>{i + 1}</span>
                          </span>
                          <span className="hdc-poster-name" title={e.name}>
                            {e.name}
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
                    {openBoard.all.slice(0, 80).map((e, i) => {
                      return (
                        <button
                          key={`${e.id}-${i}`}
                          type="button"
                          className="hdc-rank-row"
                          onContextMenu={(ev) => {
                            if (e.vod) openMenu(e.vod, ev)
                          }}
                          onClick={() => {
                            setOpenId('')
                            openEntry(e)
                          }}
                        >
                          <span className={`hdc-rank-no${i < 3 ? ' top' : ''}`}>{i + 1}</span>
                          <Poster
                            className="hdc-rank-thumb"
                            src={e.pic}
                            name={e.name}
                            year={e.year}
                            siteId={e.vod?.siteId}
                            vodId={e.vod?.vodId}
                            noBadge
                            eager={i < 10}
                          />
                          <span className="hdc-row-text">
                            <span className="hdc-row-name">{e.name}</span>
                            <span className="hdc-row-meta">
                              {entryMeta(e).join(' · ')}
                              {e.vod ? '' : ' · 未匹配本地片源，点击搜索'}
                            </span>
                          </span>
                          <span className={`hdc-rank-score${e.score ? '' : ' muted'}`}>
                            {e.score
                              ? openBoard.source.includes('Bangumi')
                                ? `Bangumi ${e.score}`
                                : openBoard.source.includes('AniList')
                                  ? `AniList ${e.score}%`
                                  : openBoard.source.includes('豆瓣')
                                    ? `豆瓣 ${e.score}`
                                    : openBoard.source.includes('B站')
                                      ? `B站 ${e.score}`
                                      : `评分 ${e.score}`
                              : '暂无评分'}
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

/** 分类页榜单容器：拉取指定分类的榜单后交给通用拼图渲染 */
export function RankBoards({ cat, children }: { cat: string; children?: ReactNode }): JSX.Element | null {
  const supported = RANK_TABS.has(cat)
  const [boards, setBoards] = useState<RankBoard[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!supported) {
      setBoards([])
      return
    }
    let alive = true
    setBoards([])
    setLoading(true)
    void window.api
      .categoryRankings(cat)
      .then((res) => {
        if (!alive) return
        setBoards(Array.isArray(res) ? res : [])
      })
      .catch(() => {
        if (alive) setBoards([])
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [cat, supported])

  if (!supported) return <>{children}</>
  const hiddenHot = cat === 'movie' || cat === 'tv' || cat === 'show'
  const visible = hiddenHot
    ? boards.filter((b) => !['movie-douban-hot', 'tv-douban-hot', 'show-douban-hot'].includes(b.id))
    : boards
  return (
    <RankBoardMosaic
      boards={visible}
      cat={cat}
      loading={loading}
      skeletonCount={hiddenHot || cat === 'doc' ? 3 : 4}
    >
      {children}
    </RankBoardMosaic>
  )
}