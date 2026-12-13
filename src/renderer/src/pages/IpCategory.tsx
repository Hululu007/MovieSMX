import { useEffect, useMemo, useRef, useState } from 'react'
import type { RatingHint, Vod } from '@shared/types'
import { VodCard } from '@/components/VodCard'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { primeRatings, useStore } from '@/store'
import { metaKeyOf } from '@/lib/rating'

type Owner = 'marvel' | 'dc'
type Kind = 'movie' | 'tv'
type IpSort = 'series' | 'timeline' | 'rating' | 'yearNew' | 'yearOld'

const SORTS: { key: IpSort; label: string; tip: string }[] = [
  { key: 'series', label: '系列聚合', tip: '同一系列排在一块：钢铁侠 1、2、3 挨着' },
  { key: 'timeline', label: '时间线', tip: '按官方剧情时间线顺序，跨系列串联' },
  { key: 'rating', label: '评分', tip: '豆瓣分优先，没有就看烂番茄' },
  { key: 'yearNew', label: '新→旧', tip: '上映年份新的在前' },
  { key: 'yearOld', label: '旧→新', tip: '上映年份老的在前' }
]

const KIND_KEY = 'moviesmx.ipkind'
const SORT_KEY = 'moviesmx.ipsort'

function yearOf(v: Vod): number {
  const hit = /(\d{4})/.exec(String(v.year ?? ''))
  return hit ? Number(hit[1]) : 0
}

function scoreOf(v: Vod, ratings: Record<string, RatingHint>): number {
  const h = ratings[metaKeyOf(v.name, v.year ?? '')]
  if (!h) return -1
  if (typeof h.douban === 'number') return h.douban
  if (typeof h.tomato === 'number') return h.tomato / 10
  return -1
}

/**
 * 同族别名：系列名不一样、但在观众心里就是一家人的，硬归到同一族。
 * 典型的就是「蜘蛛侠」——托比老版、MCU 版、超凡版、动画版，一共几个重启，
 * 分成四行看很别扭，合成一行按年份顺下来才对。
 */
const FAM_ALIAS: Record<string, string> = {
  超凡蜘蛛侠: '蜘蛛侠',
  蜘蛛侠平行宇宙: '蜘蛛侠',
  蜘蛛侠纵横宇宙: '蜘蛛侠'
}

function stem(s: string): string {
  const base = s
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[：:·].*$/, '')
    .replace(/\s+/g, '')
    .trim()
  return FAM_ALIAS[base] ?? base
}

export function IpCategory({ owner }: { owner: Owner }): JSX.Element {
  const [kind, setKind] = useState<Kind>(() => (localStorage.getItem(KIND_KEY) === 'tv' ? 'tv' : 'movie'))
  const [sort, setSort] = useState<IpSort>(() => {
    const saved = localStorage.getItem(SORT_KEY)
    return (SORTS.find((s) => s.key === saved)?.key ?? 'series') as IpSort
  })
  const [items, setItems] = useState<Vod[]>([])
  const [scan, setScan] = useState({ running: false, done: 0, total: 0, at: 0 })
  /** 首次请求还没回来：这时既没有片也没在「扫」，界面必须自己说一声正在加载 */
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)
  const alive = useRef(true)
  const forceRef = useRef(false)
  const ratings = useStore((s) => s.ratings)

  // 扫片源是慢活：先给缓存，扫的过程每 800ms 轮询一次进度，边扫边出片
  useEffect(() => {
    alive.current = true
    let timer = 0
    const pull = async (): Promise<void> => {
      try {
        const force = forceRef.current
        forceRef.current = false
        const r = await window.api.ip.feed(owner, force)
        if (!alive.current) return
        setItems(r.items)
        setScan({ running: r.running, done: r.done, total: r.total, at: r.at })
        setLoading(false)
        if (r.running) timer = window.setTimeout(() => void pull(), 250)
      } catch {
        if (alive.current) {
          setScan((s) => ({ ...s, running: false }))
          setLoading(false)
        }
      }
    }
    void pull()
    return () => {
      alive.current = false
      window.clearTimeout(timer)
    }
  }, [owner, tick])

  useEffect(() => {
    if (!items.length) return
    void primeRatings(items.map((v) => ({ name: v.name, year: v.year ?? '', sub: v.sub ?? '' })))
  }, [items])

  const pool = useMemo(() => items.filter((v) => (v.ip?.kind ?? 'movie') === kind), [items, kind])

  /**
   * 系列聚类：名字主干相同的归一族。
   * 「蜘蛛侠」「蜘蛛侠（老版）」「蜘蛛侠：平行宇宙」「超凡蜘蛛侠」都落到「蜘蛛侠」，
   * 这样老版、MCU 版、超凡版能挨在一块，而不是被时间线序号拆到两处。
   */
  /** 系列聚合：族内按序号，族之间按最早的时间线位置 */
  const groups = useMemo(() => {
    if (sort !== 'series') return null
    const map = new Map<string, Vod[]>()
    for (const v of pool) {
      const s = v.ip?.series ?? '其他'
      const arr = map.get(s) ?? []
      arr.push(v)
      map.set(s, arr)
    }
    const list = [...map.entries()].map(([series, arr]) => {
      arr.sort((a, b) => {
        const na = a.ip?.no ?? 1
        const nb = b.ip?.no ?? 1
        if (na !== nb) return na - nb
        return (a.ip?.line ?? 0) - (b.ip?.line ?? 0)
      })
      const min = Math.min(...arr.map((v) => v.ip?.line ?? 999))
      const year = Math.min(...arr.map((v) => yearOf(v) || 9999))
      return { series, stem: stem(series), items: arr, min, year }
    })
    list.sort((a, b) => a.min - b.min || a.year - b.year)

    // 并族：同名主干合成一条，族内仍按时间线/序号排
    const fams: { key: string; label: string; items: Vod[]; min: number; year: number }[] = []
    for (const g of list) {
      const hit = fams.find((f) => f.key === g.stem)
      if (hit) {
        hit.items.push(...g.items)
        hit.min = Math.min(hit.min, g.min)
        hit.year = Math.min(hit.year, g.year)
      } else {
        fams.push({ key: g.stem, label: g.stem, items: [...g.items], min: g.min, year: g.year })
      }
    }
    for (const f of fams) {
      f.items.sort(
        (a, b) =>
          (a.ip?.line ?? 999) - (b.ip?.line ?? 999) ||
          (a.ip?.no ?? 0) - (b.ip?.no ?? 0) ||
          (yearOf(a) || 9999) - (yearOf(b) || 9999)
      )
    }
    fams.sort((a, b) => a.min - b.min || a.year - b.year)
    return fams
  }, [pool, sort])

  /** 成系列的（≥2 部）单独成行，单片汇到末尾一行，别让 18 个单片把版面撑散 */
  const seriesRows = useMemo(() => groups?.filter((g) => g.items.length > 1) ?? null, [groups])
  const singles = useMemo(() => groups?.filter((g) => g.items.length === 1).flatMap((g) => g.items) ?? [], [groups])

  /** 只看某一个系列 */
  const [focus, setFocus] = useState<string | null>(null)
  const focused = useMemo(() => groups?.find((g) => g.key === focus) ?? null, [groups, focus])

  // 换厂牌 / 电影↔剧集 / 换排序，聚焦的那个系列就不再有效了
  useEffect(() => {
    setFocus(null)
  }, [owner, kind, sort])

  /**
   * 漫威和 DC 两块现在都常驻，各自有一份 state。
   * 「电影 / 剧集」「排序」是全局偏好，一块改了另一块得跟上，不然切过去画风就变了。
   */
  useEffect(() => {
    const sync = (): void => {
      setKind(localStorage.getItem(KIND_KEY) === 'tv' ? 'tv' : 'movie')
      const saved = localStorage.getItem(SORT_KEY)
      setSort((SORTS.find((s) => s.key === saved)?.key ?? 'series') as IpSort)
    }
    window.addEventListener('moviesmx:ipsync', sync)
    return () => window.removeEventListener('moviesmx:ipsync', sync)
  }, [])

  const flat = useMemo(() => {
    if (sort === 'series') return null
    const arr = [...pool]
    if (sort === 'timeline')
      arr.sort(
        (a, b) =>
          (a.ip?.line ?? 999) - (b.ip?.line ?? 999) ||
          (a.ip?.no ?? 0) - (b.ip?.no ?? 0) ||
          (yearOf(a) || 9999) - (yearOf(b) || 9999)
      )
    else if (sort === 'rating') arr.sort((a, b) => scoreOf(b, ratings) - scoreOf(a, ratings))
    else if (sort === 'yearNew') arr.sort((a, b) => yearOf(b) - yearOf(a))
    else arr.sort((a, b) => (yearOf(a) || 9999) - (yearOf(b) || 9999))
    return arr
  }, [pool, sort, ratings])

  const ratedCount = pool.reduce((n, v) => n + (scoreOf(v, ratings) > 0 ? 1 : 0), 0)
  const label = owner === 'marvel' ? '漫威' : 'DC'

  return (
    <div className="ip-wrap">
      {/* 子分类 + 排序 + 系列筛选：跟着分类栏一起吸顶，往下翻片时也能随时换 */}
      <div className="ip-sticky">
        <div className="cat-tools ip-tools">
          <div className="seg seg-sm" role="group" aria-label="子分类">
            <button
              type="button"
              className={kind === 'movie' ? 'on' : ''}
              onClick={() => {
                setKind('movie')
                localStorage.setItem(KIND_KEY, 'movie')
                window.dispatchEvent(new Event('moviesmx:ipsync'))
              }}
            >
              电影
            </button>
            <button
              type="button"
              className={kind === 'tv' ? 'on' : ''}
              onClick={() => {
                setKind('tv')
                localStorage.setItem(KIND_KEY, 'tv')
                window.dispatchEvent(new Event('moviesmx:ipsync'))
              }}
            >
              剧集
            </button>
          </div>

          <span className="cat-sort-label">排序</span>
          <div className="seg seg-sm" role="group" aria-label="排序方式">
            {SORTS.map((s) => (
              <button
                key={s.key}
                type="button"
                title={s.tip}
                className={sort === s.key ? 'on' : ''}
                onClick={() => {
                  setSort(s.key)
                  localStorage.setItem(SORT_KEY, s.key)
                  window.dispatchEvent(new Event('moviesmx:ipsync'))
                }}
              >
                {s.label}
              </button>
            ))}
          </div>

          {scan.running ? (
            <span className="cat-count">
              <span className="spin" /> 正在扫片源 {scan.done}/{scan.total}
            </span>
          ) : pool.length ? (
            <span className="cat-count">
              {pool.length} 部{sort === 'rating' ? ` · 已评分 ${ratedCount}` : ''}
            </span>
          ) : null}

          {!scan.running ? (
            <button
              type="button"
              className="btn btn-sm ip-rescan"
              title="重新扫一遍片源"
              onClick={() => {
                forceRef.current = true
                setScan({ running: true, done: 0, total: 0, at: 0 })
                setTick((n) => n + 1)
              }}
            >
              <Icon name="refresh" size={12} /> 重扫
            </button>
          ) : null}
      </div>

      {/* 系列筛选：点一个只看那一族，长列表就不用一路往下翻了 */}
      {groups && groups.length > 2 ? (
        <div className="ip-filter">
          <button
            type="button"
            className={`ip-chip${focus === null ? ' on' : ''}`}
            onClick={() => setFocus(null)}
          >
            全部 <span>{pool.length}</span>
          </button>
          {groups.map((g) => (
            <button
              key={g.key}
              type="button"
              className={`ip-chip${focus === g.key ? ' on' : ''}`}
              onClick={() => setFocus(focus === g.key ? null : g.key)}
            >
              {g.label} <span>{g.items.length}</span>
            </button>
          ))}
        </div>
      ) : null}
      </div>

      {/* 只看一个系列：铺成网格，一屏看全 */}
      {focused ? (
        <section className="ip-group">
          <div className="ip-group-head">
            <button type="button" className="ip-back" onClick={() => setFocus(null)}>
              <Icon name="left" size={13} /> 全部系列
            </button>
            <h3 className="ip-group-title">
              {focused.label}
              <span className="muted"> · {focused.items.length} 部</span>
            </h3>
          </div>
          <div className="home-grid cat-grid">
            {focused.items.map((v) => (
              <VodCard key={`${v.siteId}-${v.vodId}`} vod={v} />
            ))}
          </div>
        </section>
      ) : null}

      {/* 默认：一族一张封面，一屏就能把整个宇宙扫完；点进去看这一族全部影片 */}
      {!focused && seriesRows ? (
        <>
          <div className="ip-fams">
            {seriesRows.map((g) => {
              const cover = g.items[0]
              return (
                <button
                  type="button"
                  className="ip-fam"
                  key={g.key}
                  title={`${g.label} · ${g.items.length} 部`}
                  onClick={() => setFocus(g.key)}
                >
                  <span className="ip-fam-poster">
                    <Poster src={cover.pic} name={cover.name} siteId={cover.siteId} vodId={cover.vodId} />
                    <span className="ip-fam-n">{g.items.length}</span>
                  </span>
                  <span className="ip-fam-name">{g.label}</span>
                </button>
              )
            })}
          </div>

          {singles.length ? (
            <section className="ip-row-wrap">
              <div className="ip-row-head">
                <h3 className="ip-row-title">
                  单片
                  <span className="muted"> · {singles.length} 部</span>
                </h3>
              </div>
              <div className="ip-row">
                {singles.map((v) => (
                  <VodCard key={`${v.siteId}-${v.vodId}`} vod={v} />
                ))}
              </div>
            </section>
          ) : null}
        </>
      ) : null}

      {flat?.length ? (
        <div className="home-grid cat-grid">
          {flat.map((v) => (
            <VodCard key={`${v.siteId}-${v.vodId}`} vod={v} />
          ))}
        </div>
      ) : null}

      {!pool.length && (loading || scan.running) ? (
        <>
          <div className="ip-loading">
            <span className="spin" />
            {loading && !scan.running
              ? `正在加载${label}片单…`
              : `正在扫片源 ${scan.done}/${scan.total || '—'}…`}
          </div>
          <div className="home-grid cat-grid">
            {Array.from({ length: 12 }, (_, i) => (
              <div className="vod-card" key={i}>
                <span className="skeleton sk-poster" />
                <div className="vod-card-body">
                  <span className="skeleton sk-line" />
                </div>
              </div>
            ))}
          </div>
        </>
      ) : null}

      {!pool.length && !scan.running && !loading ? (
        <div className="cat-empty">
          <Icon name="folder" size={24} />
          <p>
            {label}分类里还没扫到{kind === 'movie' ? '电影' : '剧集'}，片源里可能暂时没有，点「重扫」再试一次
          </p>
        </div>
      ) : null}
    </div>
  )
}
