import { useMemo } from 'react'
import type { CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import type { Vod } from '@shared/types'
import { ipUniverseOf, type IpUniverse } from '@shared/ipdb'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'

export type ChronSort = 'release' | 'timeline' | 'series'
export type ChronKind = 'all' | 'movie' | 'tv'

export interface ChronEntry {
  vod: Vod
  kind: 'movie' | 'tv'
  isTv: boolean
  universe: IpUniverse
  /** 现实上映年份（优先规则表，缺了回退 vod.year） */
  year: number
  line: number
  series: string
  no: number
}

export const UNIVERSE_META: Record<IpUniverse, { label: string; color: string }> = {
  mcu: { label: 'MCU 主宇宙', color: '#e23636' },
  xmen: { label: 'X战警宇宙', color: '#f0a43c' },
  ff: { label: '神奇四侠宇宙', color: '#3b82f6' },
  sony: { label: '索尼蜘蛛侠宇宙', color: '#ec4899' },
  'marvel-classic': { label: '漫威经典', color: '#94a3b8' },
  dceu: { label: 'DC 扩展宇宙', color: '#3b82f6' },
  dcu: { label: 'DC 新宇宙', color: '#22d3ee' },
  batman: { label: '蝙蝠侠系列', color: '#f2c14e' },
  'dc-indie': { label: 'DC 独立电影', color: '#94a3b8' },
  'dc-tv': { label: 'DC 剧集宇宙', color: '#a78bfa' }
}

export const UNIVERSE_ORDER: Record<'marvel' | 'dc', IpUniverse[]> = {
  marvel: ['mcu', 'xmen', 'ff', 'sony', 'marvel-classic'],
  dc: ['dceu', 'dcu', 'batman', 'dc-indie', 'dc-tv']
}

function yearOfVod(v: Vod): number {
  const hit = /(\d{4})/.exec(String(v.year ?? ''))
  return hit ? Number(hit[1]) : 0
}

/**
 * 把片池整理成编年史条目：同一部片/同一季在多站重复时只留一张，
 * 优先留有封面的那张；同时补齐旧缓存里没有的 universe / year 字段。
 */
export function buildChronEntries(items: Vod[]): ChronEntry[] {
  const map = new Map<string, ChronEntry>()
  for (const v of items) {
    const ip = v.ip
    if (!ip) continue
    const kind: 'movie' | 'tv' = ip.kind === 'tv' ? 'tv' : 'movie'
    const year = Number(ip.year ?? yearOfVod(v)) || 0
    const line = ip.line ?? 999
    const no = ip.no ?? 1
    const universe = ip.universe ?? ipUniverseOf({ owner: ip.owner, kind, series: ip.series, line, year })
    const entry: ChronEntry = {
      vod: v,
      kind,
      isTv: kind === 'tv',
      universe,
      year,
      line,
      series: ip.series,
      no
    }
    const key = `${ip.owner}|${ip.series}|${kind}|${no}|${year}`
    const prev = map.get(key)
    if (!prev || (!prev.vod.pic && v.pic)) map.set(key, entry)
  }
  return [...map.values()]
}

function byRelease(a: ChronEntry, b: ChronEntry): number {
  return (a.year || 9999) - (b.year || 9999) || a.line - b.line || a.no - b.no
}

function sortLane(list: ChronEntry[], sort: ChronSort, universe: IpUniverse): ChronEntry[] {
  const out = [...list]
  // 剧情时间线只对 MCU 主宇宙有意义；其他宇宙没有官方剧情线，按现实上映年份兜底
  if (sort === 'timeline' && universe === 'mcu') {
    out.sort((a, b) => a.line - b.line || (a.year || 9999) - (b.year || 9999) || a.no - b.no)
    return out
  }
  if (sort === 'series') {
    const groups = new Map<string, ChronEntry[]>()
    for (const e of out) {
      const g = groups.get(e.series) ?? []
      g.push(e)
      groups.set(e.series, g)
    }
    const list = [...groups.entries()].map(([series, items]) => {
      items.sort((a, b) => a.no - b.no || (a.year || 9999) - (b.year || 9999) || a.line - b.line)
      const minLine = Math.min(...items.map((x) => x.line))
      const minYear = Math.min(...items.map((x) => x.year || 9999))
      return { series, items, minLine, minYear }
    })
    list.sort((a, b) => a.minLine - b.minLine || a.minYear - b.minYear)
    return list.flatMap((g) => g.items)
  }
  out.sort(byRelease)
  return out
}

function ChronCard({ entry }: { entry: ChronEntry }): JSX.Element {
  const v = entry.vod
  const to = `/detail/${encodeURIComponent(v.siteId)}/${encodeURIComponent(v.vodId)}`
  const sub = entry.series && entry.series !== v.name ? entry.series : ''
  return (
    <Link className={`ipc-card${entry.isTv ? ' is-tv' : ''}`} to={to} state={v} title={v.name}>
      <span className="ipc-poster">
        <Poster src={v.pic} name={v.name} year={String(v.year ?? '')} sub={v.sub} siteId={v.siteId} vodId={v.vodId} />
        <span className={`ipc-kind${entry.isTv ? ' tv' : ''}`}>{entry.isTv ? '剧集' : '电影'}</span>
        {entry.year ? <span className="ipc-year">{entry.year}</span> : null}
      </span>
      <span className="ipc-card-body">
        <span className="ipc-card-name">{v.name}</span>
        {sub ? <span className="ipc-card-sub">{sub}</span> : null}
      </span>
    </Link>
  )
}

interface Props {
  owner: 'marvel' | 'dc'
  entries: ChronEntry[]
  kind: ChronKind
  sort: ChronSort
  universe: IpUniverse | 'all'
  loading: boolean
  scanRunning: boolean
  scanDone: number
  scanTotal: number
}

export function IpChronicle({
  owner,
  entries,
  kind,
  sort,
  universe,
  loading,
  scanRunning,
  scanDone,
  scanTotal
}: Props): JSX.Element {
  const label = owner === 'marvel' ? '漫威' : 'DC'

  const lanes = useMemo(() => {
    const order = UNIVERSE_ORDER[owner]
    const active = universe === 'all' ? order : order.filter((u) => u === universe)
    return active
      .map((u) => {
        const list = entries.filter((e) => e.universe === u && (kind === 'all' || e.kind === kind))
        if (!list.length) return null
        const items = sortLane(list, sort, u)
        const years = items.map((e) => e.year).filter((y) => y > 0)
        const min = years.length ? Math.min(...years) : 0
        const max = years.length ? Math.max(...years) : 0
        const range = min ? (min === max ? `${min}` : `${min}–${max}`) : ''
        return { u, meta: UNIVERSE_META[u], items, range }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
  }, [entries, owner, kind, sort, universe])

  if (!entries.length && (loading || scanRunning)) {
    return (
      <div className="ip-loading ipc-loading">
        <span className="spin" />
        {loading && !scanRunning
          ? `正在加载${label}宇宙片单…`
          : `正在扫片源 ${scanDone}/${scanTotal || '—'}…`}
      </div>
    )
  }

  if (!lanes.length) {
    return (
      <div className="cat-empty">
        <Icon name="folder" size={24} />
        <p>
          {entries.length
            ? `这个${universe === 'all' ? '' : UNIVERSE_META[universe].label + ' '}筛选下暂时没有${
                kind === 'tv' ? '剧集' : kind === 'movie' ? '电影' : '影片'
              }，换个类型或宇宙看看`
            : `${label}分类里还没扫到片子，片源里可能暂时没有，点右上角「重扫」再试一次`}
        </p>
      </div>
    )
  }

  return (
    <div className="ipc-body">
      {lanes.map((lane) => (
        <section
          className="ipc-lane"
          key={lane.u}
          style={{ '--lane': lane.meta.color } as CSSProperties}
          aria-label={lane.meta.label}
        >
          <div className="ipc-lane-head">
            <span className="ipc-lane-dot" />
            <div className="ipc-lane-title">
              <h3 className="ipc-lane-name">{lane.meta.label}</h3>
              <span className="ipc-lane-sub">
                {lane.items.length} 部{lane.range ? ` · ${lane.range}` : ''}
              </span>
            </div>
          </div>
          <div className="ipc-track" role="list">
            {lane.items.map((entry) => (
              <ChronCard key={`${entry.vod.siteId}-${entry.vod.vodId}`} entry={entry} />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}