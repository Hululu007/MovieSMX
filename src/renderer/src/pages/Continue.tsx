import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent
} from 'react'
import { createPortal } from 'react-dom'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import type { FavoriteItem, FollowItem, HistoryGroup, HistoryItem } from '@shared/types'
import { followHasUpdate, latestEpisodeText } from '@shared/follow'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { useDoubanMark, type DoubanMarkExtra } from '@/components/DoubanMarkMenu'
import { fmtTime, relativeTime, watchPercent } from '@/lib/format'
import { cardMeta } from '@/lib/cardMeta'
import {
  checkFollows,
  loadFollows,
  loadLibrary,
  removeFollow,
  toast,
  toggleFollowPaused,
  useStore
} from '@/store'

type View = 'card' | 'list'
type Tab = 'all' | 'follow' | 'history' | 'fav'

const VIEW_KEY = 'moviesmx.continue.view'

const TABS: { key: Tab; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'follow', label: '追剧中' },
  { key: 'history', label: '最近观看' },
  { key: 'fav', label: '收藏' }
]

const EMPTY_TIP: Record<Tab, string> = {
  all: '还没有播放记录、追剧或收藏，先去找一部片。',
  follow: '还没追剧。打开剧集、动漫或综艺详情页点「追剧」，有新集时会在这里亮橙边提醒。',
  history: '还没有播放记录，先去看一部。',
  fav: '还没收藏。详情页点一下「收藏」就会出现在这里。'
}

interface Entry {
  key: string
  name: string
  year?: string
  pic: string
  siteId: string
  vodId: string
  siteName?: string
  history?: { group: HistoryGroup; item: HistoryItem }
  follow?: FollowItem
  favorite?: FavoriteItem
  updatedAt: number
}

function parseTab(search: string): Tab {
  const v = new URLSearchParams(search).get('tab')
  return v === 'follow' || v === 'history' || v === 'fav' ? v : 'all'
}

function normTitle(s: string): string {
  return s
    .replace(/[\s·・:：\-—()（）.\[\]【】!！?？,，'"“”‘’]/g, '')
    .toLowerCase()
}

function buildEntries(
  history: HistoryGroup[],
  follows: FollowItem[],
  favorites: FavoriteItem[]
): Entry[] {
  const map = new Map<string, Entry>()
  const resolveKey = (name: string, year: string | undefined, siteId: string, vodId: string): string => {
    const n = normTitle(name)
    if (!n) return `${siteId}:${vodId}`
    const yr = (year || '').slice(0, 4)
    const exact = `${n}|${yr}`
    if (map.has(exact)) return exact
    if (!yr) {
      for (const k of map.keys()) {
        if (k.startsWith(`${n}|`)) return k
      }
    }
    return exact
  }
  const put = (seed: Entry): void => {
    const key = resolveKey(seed.name, seed.year, seed.siteId, seed.vodId)
    const seedEntry = { ...seed, key }
    const cur = map.get(key)
    if (!cur) {
      map.set(key, seedEntry)
      return
    }
    if (!cur.history && seedEntry.history) cur.history = seedEntry.history
    if (!cur.follow && seedEntry.follow) cur.follow = seedEntry.follow
    if (!cur.favorite && seedEntry.favorite) cur.favorite = seedEntry.favorite
    if (!cur.pic && seedEntry.pic) cur.pic = seedEntry.pic
    if (!cur.year && seedEntry.year) cur.year = seedEntry.year
    if (!cur.siteName && seedEntry.siteName) cur.siteName = seedEntry.siteName
    cur.updatedAt = Math.max(cur.updatedAt, seedEntry.updatedAt)
  }

  for (const group of history) {
    const item = group.items[0]
    if (!item) continue
    put({
      key: '',
      name: group.name,
      year: item.year,
      pic: item.pic || group.pic,
      siteId: item.siteId,
      vodId: item.vodId,
      siteName: item.siteName,
      history: { group, item },
      updatedAt: item.updatedAt || 0
    })
  }
  for (const it of follows) {
    put({
      key: '',
      name: it.name,
      year: it.year,
      pic: it.pic,
      siteId: it.siteId,
      vodId: it.vodId,
      siteName: it.siteName,
      follow: it,
      updatedAt: it.checkedAt || it.updatedAt || it.addedAt || 0
    })
  }
  for (const fav of favorites) {
    put({
      key: '',
      name: fav.name,
      year: fav.year,
      pic: fav.pic,
      siteId: fav.siteId,
      vodId: fav.vodId,
      siteName: fav.siteName,
      favorite: fav,
      updatedAt: fav.addedAt || 0
    })
  }
  return [...map.values()]
}

function historyPlayPath(item: HistoryItem, name: string): string {
  return `/play/${encodeURIComponent(item.siteId)}/${encodeURIComponent(item.vodId)}/${item.lineIndex}/${item.epIndex}?n=${encodeURIComponent(name)}`
}

function followPlayPath(it: FollowItem): string {
  const lineCount = Number(it.lineEpisodes) || 0
  const latest = Number(it.latestEpisodes) || 0
  const targetEp = lineCount > 0 ? lineCount : Math.max(latest, 1)
  const lineIdx = Math.max(0, Number(it.lineIndex) || 0)
  const epIdx = targetEp - 1
  return `/play/${encodeURIComponent(it.siteId)}/${encodeURIComponent(it.vodId)}/${lineIdx}/${epIdx}?n=${encodeURIComponent(it.name)}`
}

function detailPath(siteId: string, vodId: string): string {
  return `/detail/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}`
}

function followDetailState(it: FollowItem): Record<string, string> {
  return {
    siteId: it.siteId,
    siteName: it.siteName,
    vodId: it.vodId,
    name: it.name,
    pic: it.pic,
    year: it.year || '',
    remarks: it.remarks || ''
  }
}

function favoriteDetailState(f: FavoriteItem): Record<string, string> {
  return {
    siteId: f.siteId,
    siteName: f.siteName,
    vodId: f.vodId,
    name: f.name,
    pic: f.pic,
    year: f.year || '',
    area: f.area || '',
    typeName: f.typeName || '',
    remarks: f.remarks
  }
}

function targetOf(e: Entry): { to: string; state?: Record<string, string> } {
  if (e.history) return { to: historyPlayPath(e.history.item, e.name) }
  if (e.follow) {
    if ((Number(e.follow.lineEpisodes) || 0) > 0) return { to: followPlayPath(e.follow) }
    return { to: detailPath(e.follow.siteId, e.follow.vodId), state: followDetailState(e.follow) }
  }
  if (e.favorite) {
    return { to: detailPath(e.favorite.siteId, e.favorite.vodId), state: favoriteDetailState(e.favorite) }
  }
  return { to: '/continue' }
}

function canPlay(e: Entry): boolean {
  return Boolean(e.history) || Boolean(e.follow && (Number(e.follow.lineEpisodes) || 0) > 0)
}

function entrySub(e: Entry): string {
  if (e.history) {
    const item = e.history.item
    return [
      item.duration > item.position
        ? `还剩 ${fmtTime(item.duration - item.position)}`
        : relativeTime(item.updatedAt),
      cardMeta('', item.year, '', item.area, item.typeName)
    ]
      .filter(Boolean)
      .join(' · ')
  }
  if (e.follow) {
    const it = e.follow
    const seen = Number(it.seenEpisodes) || 0
    const base = cardMeta(latestEpisodeText(it), it.year, '', it.area, it.typeName)
    return [base, seen > 0 ? `看到第 ${seen} 集` : ''].filter(Boolean).join(' · ') || '追剧中'
  }
  if (e.favorite) {
    const f = e.favorite
    return cardMeta(f.remarks, f.year, f.siteName, f.area, f.typeName) || '已收藏'
  }
  return ''
}

function entryStatus(e: Entry): string {
  const bits = [
    e.follow ? (followHasUpdate(e.follow) ? '追剧 · 有更新' : '追剧中') : '',
    e.favorite ? '已收藏' : '',
    e.history ? '最近看过' : ''
  ].filter(Boolean)
  return bits.join(' · ') || '—'
}

function entryTime(e: Entry): number {
  return Math.max(
    e.history?.item.updatedAt || 0,
    e.follow?.checkedAt || e.follow?.updatedAt || e.follow?.addedAt || 0,
    e.favorite?.addedAt || 0
  )
}

function entryNote(e: Entry): string {
  if (e.history) {
    const item = e.history.item
    return item.duration > item.position ? `还剩 ${fmtTime(item.duration - item.position)}` : '已看完'
  }
  if (e.follow) return latestEpisodeText(e.follow) || '追剧中'
  if (e.favorite) return e.favorite.remarks || '已收藏'
  return '—'
}

function EntryFlags({ entry }: { entry: Entry }): JSX.Element | null {
  const f = entry.follow
  const hasUpdate = Boolean(f && followHasUpdate(f))
  const flags = Boolean(f || entry.favorite || hasUpdate)
  if (!flags) return null
  return (
    <span className="ucc-flags">
      {f ? (
        <span className="ucc-badge is-follow" title={f.paused ? '追剧提醒已暂停' : '追剧中'}>
          追剧
        </span>
      ) : null}
      {hasUpdate ? <span className="ucc-badge is-update">新集</span> : null}
      {f?.lastError ? (
        <span className="ucc-badge is-error" title={f.lastError}>
          异常
        </span>
      ) : null}
      {entry.favorite ? <span className="ucc-badge is-fav">收藏</span> : null}
    </span>
  )
}

export function Continue(): JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const history = useStore((s) => s.history)
  const follows = useStore((s) => s.follows)
  const favorites = useStore((s) => s.favorites)
  const checking = useStore((s) => s.followChecking)
  const [view, setView] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'card'))
  const [tab, setTab] = useState<Tab>(() => parseTab(location.search))
  const { openMenu } = useDoubanMark()
  /* 分类栏和首页一样挂到 Layout 的 #catbar-host，脱离滚动容器，页面滚动时按钮不会跟着上移 */
  const [barHost, setBarHost] = useState<HTMLElement | null>(null)
  const barRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    setBarHost(document.getElementById('catbar-host'))
  }, [])

  useEffect(() => {
    const el = barRef.current
    if (!el) return
    const sync = (): void => {
      document.documentElement.style.setProperty('--catbar-h', `${Math.round(el.offsetHeight)}px`)
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => {
      ro.disconnect()
      document.documentElement.style.removeProperty('--catbar-h')
    }
  }, [barHost])

  useEffect(() => {
    void loadFollows()
    void loadLibrary()
  }, [])

  useEffect(() => {
    setTab(parseTab(location.search))
  }, [location.search])

  const entries = useMemo(() => buildEntries(history, follows, favorites), [history, follows, favorites])

  const counts = useMemo(
    () => ({
      all: entries.length,
      follow: entries.filter((e) => e.follow).length,
      history: entries.filter((e) => e.history).length,
      fav: entries.filter((e) => e.favorite).length
    }),
    [entries]
  )

  const visible = useMemo(() => {
    let list = entries
    if (tab === 'follow') list = list.filter((e) => e.follow)
    else if (tab === 'history') list = list.filter((e) => e.history)
    else if (tab === 'fav') list = list.filter((e) => e.favorite)
    const sortAt = (e: Entry): number => {
      if (tab === 'history') return e.history?.item.updatedAt || 0
      if (tab === 'follow') return e.follow?.checkedAt || e.follow?.updatedAt || e.follow?.addedAt || 0
      if (tab === 'fav') return e.favorite?.addedAt || 0
      return entryTime(e)
    }
    return [...list].sort((a, b) => {
      const ua = a.follow && followHasUpdate(a.follow) ? 1 : 0
      const ub = b.follow && followHasUpdate(b.follow) ? 1 : 0
      if (ua !== ub) return ub - ua
      return sortAt(b) - sortAt(a)
    })
  }, [entries, tab])

  const updateCount = follows.filter((f) => followHasUpdate(f)).length
  const lastCheck = follows.reduce((max, f) => Math.max(max, f.checkedAt || 0), 0)

  const deleteRecord = (item: HistoryItem): void => {
    void window.api.library.removeHistory(item.siteId, item.vodId).then(() => void loadLibrary())
  }

  const dropFavorite = (f: FavoriteItem): void => {
    void window.api.library.removeFavorite(f.siteId, f.vodId).then(() => void loadLibrary())
  }

  const pick = (v: View): void => {
    setView(v)
    localStorage.setItem(VIEW_KEY, v)
  }

  const pickTab = (k: Tab): void => {
    setTab(k)
    const target = k === 'all' ? '/continue' : `/continue?tab=${k}`
    if (`${location.pathname}${location.search}` !== target) navigate(target, { replace: true })
    document.querySelector('.app-content')?.scrollTo({ top: 0 })
  }

  async function runCheck(): Promise<void> {
    const r = await checkFollows()
    if (!r) return
    if (!follows.length) {
      toast('还没追剧，先在详情页点「追剧」')
    } else if (r.errors > 0) {
      toast(
        r.updated > 0
          ? `检查完成：${r.updated} 部有更新，${r.errors} 部片源异常`
          : `检查完成，${r.errors} 部片源异常`
      )
    } else {
      toast(r.updated > 0 ? `检查完成：${r.updated} 部有更新` : '检查完成：全部已追平')
    }
  }

  function openEntryMenu(e: ReactMouseEvent, entry: Entry): void {
    const extras: DoubanMarkExtra[] = []
    if (entry.follow) {
      const f = entry.follow
      extras.push({
        label: f.paused ? '恢复追剧提醒' : '暂停追剧提醒',
        onClick: () => void toggleFollowPaused(f.siteId, f.vodId, !f.paused)
      })
    }
    if (entry.history) {
      const item = entry.history.item
      extras.push({ label: '删除观看记录', danger: true, onClick: () => deleteRecord(item) })
    }
    if (entry.favorite) {
      const f = entry.favorite
      extras.push({ label: '取消收藏', danger: true, onClick: () => dropFavorite(f) })
    }
    if (entry.follow) {
      const f = entry.follow
      extras.push({
        label: '移除追剧',
        danger: true,
        onClick: () => {
          void removeFollow(f.siteId, f.vodId)
        }
      })
    }
    openMenu({ name: entry.name, year: entry.year }, e, extras)
  }

  const catBar = (
    <div className="cat-bar follow-cat-bar" ref={barRef}>
      <h2 className="page-title">继续观看</h2>
      <div className="seg seg-sm continue-filter" role="group" aria-label="片单筛选">
        {TABS.map((t) => (
          <button
            type="button"
            key={t.key}
            className={tab === t.key ? 'on' : ''}
            onClick={() => pickTab(t.key)}
          >
            {t.label}
            {counts[t.key] > 0 ? <span className="seg-n">{counts[t.key]}</span> : null}
          </button>
        ))}
      </div>
      <div className="cat-tools">
        {visible.length ? (
          <span
            className="cat-count"
            title={lastCheck ? `上次检查：${new Date(lastCheck).toLocaleString()}` : ''}
          >
            {visible.length} 部{updateCount ? ` · ${updateCount} 部有更新` : ''}
          </span>
        ) : null}
        <button
          type="button"
          className="btn btn-sm follow-check-btn"
          disabled={checking}
          title={lastCheck ? `上次检查：${new Date(lastCheck).toLocaleString()}` : '检查追的剧有没有新集'}
          onClick={() => void runCheck()}
        >
          {checking ? <span className="spin" /> : <Icon name="refresh" size={13} />}
          {checking ? '检查中…' : '检查更新'}
        </button>
        <div className="seg seg-sm" role="group" aria-label="展示方式">
          <button
            type="button"
            className={view === 'card' ? 'on' : ''}
            title="海报网格"
            onClick={() => pick('card')}
          >
            <Icon name="grid" size={14} /> 海报
          </button>
          <button
            type="button"
            className={view === 'list' ? 'on' : ''}
            title="列表：带状态、进度、片源和最近时间"
            onClick={() => pick('list')}
          >
            <Icon name="list" size={14} /> 列表
          </button>
        </div>
      </div>
    </div>
  )

  return (
    <div className="page page-cat follow-page">
      {barHost ? createPortal(catBar, barHost) : null}

      {visible.length ? (
        view === 'card' ? (
          <div className="continue-grid">
            {visible.map((entry) => {
              const target = targetOf(entry)
              const h = entry.history
              const p = h ? watchPercent(h.item) : null
              const hasUpdate = Boolean(entry.follow && followHasUpdate(entry.follow))
              const hasFlags = Boolean(entry.follow || entry.favorite || hasUpdate)
              return (
                <Link
                  className={`continue-card${hasUpdate ? ' has-update' : ''}${hasFlags ? ' has-flags' : ''}`}
                  key={entry.key}
                  to={target.to}
                  state={target.state}
                  onContextMenu={(e) => openEntryMenu(e, entry)}
                >
                  <div className="continue-poster">
                    <Poster
                      src={entry.pic}
                      name={entry.name}
                      siteId={entry.siteId}
                      vodId={entry.vodId}
                      noBadge
                    />
                    {h ? (
                      <span className="continue-ep">
                        {h.item.epName || `第 ${h.item.epIndex + 1} 集`}
                      </span>
                    ) : null}
                    <EntryFlags entry={entry} />
                    {canPlay(entry) ? (
                      <span className="continue-play">
                        <Icon name="play" size={18} />
                      </span>
                    ) : null}
                    {p !== null ? (
                      <span className="continue-bar">
                        <span style={{ width: `${Math.max(2, p)}%` }} />
                      </span>
                    ) : null}
                  </div>
                  <div className="continue-title" title={entry.name}>
                    {entry.name}
                  </div>
                  <div className="continue-sub">{entrySub(entry)}</div>
                </Link>
              )
            })}
          </div>
        ) : (
          <div className="cw-list">
            <div className="cw-head">
              <span className="cw-c1">影片</span>
              <span className="cw-c2">状态</span>
              <span className="cw-c3">进度</span>
              <span className="cw-c4">片源</span>
              <span className="cw-c5">最近</span>
              <span className="cw-c6">备注</span>
            </div>
            {visible.map((entry) => {
              const target = targetOf(entry)
              const h = entry.history
              const p = h ? watchPercent(h.item) : null
              const seen = entry.follow ? Number(entry.follow.seenEpisodes) || 0 : 0
              const latest = entry.follow ? Number(entry.follow.latestEpisodes) || 0 : 0
              return (
                <Link
                  className="cw-row"
                  key={entry.key}
                  to={target.to}
                  state={target.state}
                  onContextMenu={(e) => openEntryMenu(e, entry)}
                >
                  <span className="cw-c1 cw-title">
                    <span className="cw-poster">
                      <Poster
                        src={entry.pic}
                        name={entry.name}
                        siteId={entry.siteId}
                        vodId={entry.vodId}
                        noBadge
                      />
                    </span>
                    <span className="cw-name">{entry.name}</span>
                  </span>
                  <span className="cw-c2">{entryStatus(entry)}</span>
                  <span className="cw-c3">
                    {p !== null ? (
                      <span className="cw-prog">
                        <span className="cw-bar">
                          <span style={{ width: `${Math.max(2, p)}%` }} />
                        </span>
                        <span className="cw-pct">{Math.round(p)}%</span>
                      </span>
                    ) : entry.follow ? (
                      <span className="muted">{seen > 0 ? `看到第 ${seen} 集` : `最新 ${latest} 集`}</span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </span>
                  <span className="cw-c4">
                    {entry.history?.item.siteName || entry.follow?.siteName || entry.favorite?.siteName || '—'}
                  </span>
                  <span className="cw-c5">{relativeTime(entryTime(entry))}</span>
                  <span className="cw-c6">{entryNote(entry)}</span>
                </Link>
              )
            })}
          </div>
        )
      ) : (
        <div className="empty">
          <Icon name={tab === 'fav' ? 'star' : tab === 'follow' ? 'bell' : 'continue'} size={24} />
          <p>{EMPTY_TIP[tab]}</p>
          {tab !== 'all' ? (
            <button type="button" className="btn btn-sm" onClick={() => pickTab('all')}>
              查看全部
            </button>
          ) : (
            <Link className="btn btn-primary" to="/">
              去首页
            </Link>
          )}
        </div>
      )}
    </div>
  )
}