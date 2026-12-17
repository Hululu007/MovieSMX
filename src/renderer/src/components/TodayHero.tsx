import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import type { TodayPicks, Vod } from '@shared/types'
import { Icon } from './Icon'
import { imgUrl } from '@/lib/img'
import { metaKeyOf } from '@/lib/rating'
import { useStore } from '@/store'

const DOUBAN_REFERER = 'https://movie.douban.com/'
const INTERVAL = 6500
const VISIBLE_MINI = 3

function detailPath(vod: Vod): string {
  return `/detail/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}`
}

function playPath(vod: Vod): string {
  return `/play/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}/0/0?n=${encodeURIComponent(vod.name)}`
}

/** 首页精选页顶部：大幅横图 Hero + 右下角悬浮迷你卡片，自动轮换今日 5 部片 */
export function TodayHero({ picks, eyebrow = '今日精选' }: { picks: TodayPicks; eyebrow?: string }): JSX.Element | null {
  const items = picks.items
  const [active, setActive] = useState(0)
  const [paused, setPaused] = useState(false)
  const [failed, setFailed] = useState<Record<string, true>>({})
  const ratings = useStore((s) => s.ratings)

  const safeActive = items.length ? Math.min(active, items.length - 1) : 0
  const current = items[safeActive]

  useEffect(() => {
    setActive(0)
  }, [picks.date, items.length])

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
      im.src = imgUrl(it.still, DOUBAN_REFERER)
    }
  }, [items])

  const miniStart = Math.max(0, Math.min(items.length - VISIBLE_MINI, safeActive - 1))

  const currentRating = useMemo(() => {
    if (!current) return 0
    if (current.rating && current.rating > 0) return current.rating
    return ratings[metaKeyOf(current.vod.name, current.vod.year)]?.douban ?? 0
  }, [current, ratings])

  if (!current) return null

  const useStill = Boolean(current.still && !failed[current.still])
  const bgSrc = useStill && current.still ? current.still : current.vod.pic
  const bgUrl = imgUrl(bgSrc, useStill ? DOUBAN_REFERER : undefined)
  const metaBits = [
    current.vod.year,
    current.vod.area,
    current.genres?.length ? current.genres.slice(0, 2).join(' / ') : current.vod.typeName
  ].filter(Boolean)

  return (
    <section
      className={`today-hero${paused ? ' is-paused' : ''}${useStill ? ' has-still' : ' no-still'}`}
      aria-label="今日精选"
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
    >
      <div className="today-hero-stage">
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

        <div className="today-hero-copy">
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
          </div>
          <p className="today-hero-desc">{picks.theme.subtitle}</p>
          <div className="today-hero-actions">
            <Link className="today-hero-btn primary" to={detailPath(current.vod)} state={current.vod}>
              <Icon name="info" size={15} /> 查看详情
            </Link>
            <Link className="today-hero-btn ghost" to={playPath(current.vod)}>
              <Icon name="play" size={15} /> 立即播放
            </Link>
          </div>
        </div>

        <div
          className="today-mini"
          aria-label="今日精选片单"
          style={{ '--mini-shift': miniStart } as CSSProperties}
        >
          <div className="today-mini-track">
            {items.map((it, i) => {
              const on = i === safeActive
              const stillOk = Boolean(it.still && !failed[it.still])
              const thumbSrc = imgUrl(stillOk && it.still ? it.still : it.vod.pic, stillOk ? DOUBAN_REFERER : undefined, true)
              const rt = it.rating || ratings[metaKeyOf(it.vod.name, it.vod.year)]?.douban || 0
              return (
                <button
                  key={`${it.vod.siteId}-${it.vod.vodId}`}
                  type="button"
                  className={`today-mini-card${on ? ' on' : ''}`}
                  aria-pressed={on}
                  title={it.vod.name}
                  onClick={() => setActive(i)}
                  onPointerEnter={() => setActive(i)}
                >
                  <span className="today-mini-thumb">
                    <img src={thumbSrc} alt="" draggable={false} />
                    {rt > 0 ? <em className="today-mini-score">{rt.toFixed(1)}</em> : null}
                  </span>
                  <span className="today-mini-name">{it.vod.name}</span>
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