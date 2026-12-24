import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import type { TodayPick, TodayPicks, Vod, VodDetail } from '@shared/types'
import { Icon } from './Icon'
import { imgUrl } from '@/lib/img'
import { metaKeyOf } from '@/lib/rating'
import { cardMeta } from '@/lib/cardMeta'
import { useStore } from '@/store'
import { useDoubanMark } from './DoubanMarkMenu'

const DOUBAN_REFERER = 'https://movie.douban.com/'
const INTERVAL = 6500
const VISIBLE_MINI = 3
/** 迷你卡片悬停切换：只认卡片中间一小块区域，且停留一下才切，防止鼠标擦边就连续翻页 */
const MINI_HOVER_DELAY = 220

/** 旧缓存没有 stillReferer 字段，按图床域名兜底：豆瓣图床必须带 Referer，其它源默认不带 */
function refererOf(it: TodayPick): string | undefined {
  if (it.stillReferer) return it.stillReferer
  return it.still && /doubanio\.com/i.test(it.still) ? DOUBAN_REFERER : undefined
}

function detailPath(vod: Vod): string {
  return `/detail/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}`
}

function playPath(vod: Vod): string {
  return `/play/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}/0/0?n=${encodeURIComponent(vod.name)}`
}

const SOURCE_LABEL: Record<string, string> = {
  douban: '豆瓣剧照',
  site: '采集站剧照',
  tmdb: 'TMDB 剧照',
  anilist: 'AniList 剧照',
  bing: '网络剧照',
  baidu: '网络剧照'
}

function stillSourceLabel(it: TodayPick): string {
  if (it.stillSource && SOURCE_LABEL[it.stillSource]) return SOURCE_LABEL[it.stillSource]
  if (it.still && /doubanio\.com/i.test(it.still)) return '豆瓣剧照'
  return it.still ? '横版剧照' : '海报兜底'
}

function cleanLine(s?: string): string {
  return (s ?? '').replace(/\s+/g, ' ').trim()
}

/** 导演/主演只展示前几位，太长会挤占 Hero 版面 */
function shortNames(s?: string): string {
  const list = cleanLine(s)
    .split(/[，,、/|]+/)
    .map((x) => x.trim())
    .filter(Boolean)
  if (!list.length) return ''
  return list.slice(0, 3).join(' / ') + (list.length > 3 ? ' 等' : '')
}

/** 首页精选页顶部：大幅横图 Hero + 右下角悬浮迷你卡片，自动轮换今日 5 部片 */
export function TodayHero({
  picks,
  eyebrow = '今日精选',
  cat = 'picks',
  onPicks
}: {
  picks: TodayPicks
  eyebrow?: string
  cat?: string
  onPicks?: (res: TodayPicks | null) => void
}): JSX.Element | null {
  const items = picks.items
  const [active, setActive] = useState(0)
  const [paused, setPaused] = useState(false)
  const [failed, setFailed] = useState<Record<string, true>>({})
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState('')
  const hoverTimer = useRef(0)
  /** 一次悬停切换后锁住，鼠标离开迷你卡片区才解锁，避免轨道移动后指针落到下一张上连环切换 */
  const hoverLocked = useRef(false)
  /** 当前这部的详情接口结果（剧情简介 / 导演 / 主演），按站点+影片缓存 */
  const [detailCache, setDetailCache] = useState<Record<string, VodDetail>>({})
  const [detailLoading, setDetailLoading] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)
  const copyRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const miniRef = useRef<HTMLDivElement>(null)
  const ratings = useStore((s) => s.ratings)
  const { openMenu } = useDoubanMark()
  const safeActive = items.length ? Math.min(active, items.length - 1) : 0
  const current = items[safeActive]

  const fetchPicks = async (): Promise<TodayPicks | null> =>
    cat === 'picks' ? window.api.todayPicks() : window.api.categoryHero(cat)

  const doRefresh = async (): Promise<void> => {
    if (busy) return
    setBusy('refresh')
    setNote('')
    try {
      const res =
        cat === 'picks' ? await window.api.heroRefresh() : await window.api.heroRefresh(cat)
      if (res?.items.length) {
        onPicks?.(res)
        setActive(0)
      } else {
        setNote('暂时没换出新的一批，稍后再试')
      }
    } catch {
      setNote('换一批失败，请稍后再试')
    } finally {
      setBusy('')
    }
  }

  const doDismiss = async (): Promise<void> => {
    if (busy || !current) return
    const nm = current.vod.name
    setBusy('dismiss')
    setNote('')
    try {
      await window.api.heroDismiss(nm)
      const res = await fetchPicks()
      onPicks?.(res && res.items.length ? res : null)
      setActive(0)
    } catch {
      setNote('操作失败，请稍后再试')
    } finally {
      setBusy('')
    }
  }

  const doStillRetry = async (): Promise<void> => {
    if (busy || !current) return
    setBusy('still')
    setNote('')
    try {
      const vod = current.vod as Vod & { sub?: string }
      const r = await window.api.heroStillRetry(vod.name, vod.year ?? '', vod.sub ?? '')
      if (r.ok && r.url) {
        setFailed((m) => {
          const next = { ...m }
          delete next[r.url as string]
          return next
        })
        const res = await fetchPicks()
        if (res) onPicks?.(res)
      } else {
        setNote('暂时没找到新的横版剧照，稍后再试')
      }
    } catch {
      setNote('换图失败，请稍后再试')
    } finally {
      setBusy('')
    }
  }

  useEffect(() => {
    setActive(0)
    setNote('')
  }, [picks.date, items.length])

  useEffect(() => {
    return () => window.clearTimeout(hoverTimer.current)
  }, [])

  const cancelHoverSwitch = (): void => {
    window.clearTimeout(hoverTimer.current)
    hoverTimer.current = 0
  }

  const armHoverSwitch = (i: number): void => {
    if (hoverLocked.current || i === safeActive) return
    cancelHoverSwitch()
    hoverTimer.current = window.setTimeout(() => {
      if (hoverLocked.current) return
      hoverLocked.current = true
      setActive(i)
    }, MINI_HOVER_DELAY)
  }

  const resetMiniHover = (): void => {
    cancelHoverSwitch()
    hoverLocked.current = false
  }

  // 自动轮换；悬停时暂停，离开后从当前这张重新计时
  useEffect(() => {
    if (paused || items.length < 2) return
    const t = window.setTimeout(() => {
      setActive((i) => (i + 1) % items.length)
    }, INTERVAL)
    return () => window.clearTimeout(t)
  }, [safeActive, paused, items.length])

  // 其它几张的横图提前走一遍图片缓存，切换时不闪白
  useEffect(() => {
    for (const it of items) {
      if (!it.still) continue
      const im = new Image()
      im.src = imgUrl(it.still, refererOf(it))
    }
  }, [items])

  // 搜索接口有时不带完整简介，切到某部时补拉一次详情（剧情、导演、主演、集数备注）
  useEffect(() => {
    const vod = current?.vod
    if (!vod) {
      setDetailLoading(false)
      return
    }
    const key = `${vod.siteId}:${vod.vodId}`
    if (detailCache[key]) {
      setDetailLoading(false)
      return
    }
    let alive = true
    setDetailLoading(true)
    void window.api
      .detail(vod.siteId, vod.vodId)
      .then((d) => {
        if (alive && d) setDetailCache((m) => ({ ...m, [key]: d }))
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setDetailLoading(false)
      })
    return () => {
      alive = false
    }
  }, [current?.vod.siteId, current?.vod.vodId, detailCache])

  const miniStart = Math.max(0, Math.min(items.length - VISIBLE_MINI, safeActive - 1))

  const currentRating = useMemo(() => {
    if (!current) return 0
    if (current.rating && current.rating > 0) return current.rating
    return ratings[metaKeyOf(current.vod.name, current.vod.year)]?.douban ?? 0
  }, [current, ratings])

  // 窄窗下 Hero 文案改为顶部排版后，右下角迷你卡片要与左侧操作按钮保持同一水平线
  useLayoutEffect(() => {
    const stage = stageRef.current
    const copy = copyRef.current
    const actions = actionsRef.current
    const mini = miniRef.current
    if (!stage || !copy || !actions || !mini) return
    const align = (): void => {
      const narrow = window.matchMedia('(max-width: 1160px) and (min-width: 641px)').matches
      if (!narrow) {
        stage.style.removeProperty('--hero-mini-top')
        stage.style.removeProperty('--hero-stage-h')
        return
      }
      const sr = stage.getBoundingClientRect()
      const ar = actions.getBoundingClientRect()
      const desired = Math.round(ar.top - sr.top)
      const top = Math.max(12, desired)
      stage.style.setProperty('--hero-mini-top', `${top}px`)
      // 窄窗下 Hero 高度跟着内容走，底部只给迷你卡留一小段呼吸空间，不再固定 520px 留一大块空白
      const cr = copy.getBoundingClientRect()
      const mr = mini.getBoundingClientRect()
      const contentBottom = Math.max(cr.bottom, mr.bottom) - sr.top
      const height = Math.ceil(Math.max(320, contentBottom + 20))
      stage.style.setProperty('--hero-stage-h', `${height}px`)
    }
    align()
    const ro = new ResizeObserver(align)
    ro.observe(stage)
    ro.observe(copy)
    ro.observe(actions)
    ro.observe(mini)
    window.addEventListener('resize', align)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', align)
    }
  }, [current?.vod.siteId, current?.vod.vodId, items.length])

  if (!current) return null

  const useStill = Boolean(current.still && !failed[current.still])
  const bgSrc = useStill && current.still ? current.still : current.vod.pic
  const bgUrl = imgUrl(bgSrc, useStill ? refererOf(current) : undefined)
  const detailKey = `${current.vod.siteId}:${current.vod.vodId}`
  const info = detailCache[detailKey]
  const remarks = cleanLine(info?.remarks || current.vod.remarks)
  const metaBits = [
    cardMeta(
      remarks,
      current.vod.year || info?.year,
      '',
      current.vod.area,
      current.genres?.length ? current.genres : current.vod.typeName
    )
  ].filter(Boolean)
  const synopsis = cleanLine(info?.content || current.vod.content)
  const director = shortNames(info?.director || current.vod.director)
  const actors = shortNames(info?.actor || current.vod.actor)

  return (
    <section
      className={`today-hero${paused ? ' is-paused' : ''}${useStill ? ' has-still' : ' no-still'}`}
      aria-label="今日精选"
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onContextMenu={(e) => openMenu({ ...current.vod, doubanId: current.doubanId }, e)}
    >
      <div className="today-hero-stage" ref={stageRef}>
        <div className="today-hero-bg">
          <img
            key={`${current.vod.siteId}-${current.vod.vodId}-${bgUrl}`}
            className="today-hero-img"
            src={bgUrl}
            alt=""
            draggable={false}
            onError={() => {
              if (current.still && !failed[current.still]) {
                setFailed((m) => ({ ...m, [current.still as string]: true }))
              }
            }}
          />
        </div>
        <div className="today-hero-scrim" aria-hidden />

        <div className="today-hero-copy" ref={copyRef}>
          <div className="today-hero-kicker">
            <span className="today-hero-dot" />
            <span>{eyebrow}</span>
            <span className="today-hero-sep">/</span>
            <span className="today-hero-theme">{picks.theme.title}</span>
          </div>
          <h2 className="today-hero-title">{current.vod.name}</h2>
          <div className="today-hero-meta">
            {currentRating > 0 ? (
              <span className="today-hero-score">
                <Icon name="star" size={13} /> 豆瓣 {currentRating.toFixed(1)}
              </span>
            ) : null}
            {metaBits.map((b) => (
              <span key={b}>{b}</span>
            ))}
            <span
              className={`today-hero-src${useStill ? '' : ' is-poster'}`}
              title={useStill ? '当前横图来源；点击「换一张图」可再找一次' : '横版剧照暂缺，先用竖版海报模糊垫底'}
            >
              {stillSourceLabel(current)}
            </span>
          </div>
          <div className="today-hero-details">
            {synopsis ? (
              <p className="today-hero-desc" title={synopsis}>
                {synopsis}
              </p>
            ) : (
              <p className="today-hero-desc is-empty">
                {detailLoading ? '正在读取剧集详情…' : '暂无剧情简介'}
              </p>
            )}
            {director || actors ? (
              <div className="today-hero-people">
                {director ? (
                  <span>
                    <b>导演</b>
                    {director}
                  </span>
                ) : null}
                {actors ? (
                  <span>
                    <b>主演</b>
                    {actors}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="today-hero-actions" ref={actionsRef}>
            <Link className="today-hero-btn primary" to={detailPath(current.vod)} state={current.vod}>
              <Icon name="info" size={15} /> 查看详情
            </Link>
            <Link className="today-hero-btn ghost" to={playPath(current.vod)}>
              <Icon name="play" size={15} /> 立即播放
            </Link>
          </div>
          <div className="today-hero-more">
            <button
              type="button"
              className="today-hero-act"
              disabled={Boolean(busy)}
              title="给这部片再找一次豆瓣 / 采集站 / TMDB / AniList 的横版剧照"
              onClick={() => void doStillRetry()}
            >
              {busy === 'still' ? '换图中…' : '换一张图'}
            </button>
            <button
              type="button"
              className="today-hero-act"
              disabled={Boolean(busy)}
              title="之后 30 天内不再推荐这部片"
              onClick={() => void doDismiss()}
            >
              {busy === 'dismiss' ? '处理中…' : '不感兴趣'}
            </button>
            <button
              type="button"
              className="today-hero-act"
              disabled={Boolean(busy)}
              title="换一组片子，当天不再推当前这组"
              onClick={() => void doRefresh()}
            >
              {busy === 'refresh' ? '正在换一批…' : '换一批'}
            </button>
            {note ? <span className="today-hero-note">{note}</span> : null}
          </div>
        </div>

        <div
          className="today-mini"
          ref={miniRef}
          aria-label="今日精选片单"
          style={{ '--mini-shift': miniStart } as CSSProperties}
          onPointerLeave={resetMiniHover}
        >
          <div className="today-mini-track">
            {items.map((it, i) => {
              const on = i === safeActive
              const stillOk = Boolean(it.still && !failed[it.still])
              const thumbSrc = imgUrl(
                stillOk && it.still ? it.still : it.vod.pic,
                stillOk ? refererOf(it) : undefined,
                true
              )
              const rt = it.rating || ratings[metaKeyOf(it.vod.name, it.vod.year)]?.douban || 0
              const metaText = cardMeta(
                '',
                it.vod.year,
                '',
                it.vod.area,
                it.genres?.length ? it.genres : it.vod.typeName
              )
              return (
                <button
                  key={`${it.vod.siteId}-${it.vod.vodId}`}
                  type="button"
                  className={`today-mini-card${on ? ' on' : ''}`}
                  aria-pressed={on}
                  title={it.vod.name}
                  onContextMenu={(e) => openMenu({ ...it.vod, doubanId: it.doubanId }, e)}
                  onClick={() => {
                    cancelHoverSwitch()
                    setActive(i)
                  }}
                >
                  <span className="today-mini-thumb">
                    <img src={thumbSrc} alt="" draggable={false} />
                    <span className="today-mini-caption">
                      {rt > 0 ? <em className="today-mini-score">{rt.toFixed(1)}</em> : null}
                      <span className="today-mini-name">{it.vod.name}</span>
                    </span>
                    <span
                      className="today-mini-zone"
                      aria-hidden
                      onPointerEnter={() => armHoverSwitch(i)}
                      onPointerLeave={cancelHoverSwitch}
                    />
                  </span>
                  {metaText ? <span className="today-mini-sub">{metaText}</span> : null}
                </button>
              )
            })}
          </div>
        </div>

        <div className="today-hero-progress" aria-hidden>
          <i key={`${safeActive}-${paused ? 'p' : 'r'}`} style={{ animationDuration: `${INTERVAL}ms` }} />
        </div>
      </div>
    </section>
  )
}