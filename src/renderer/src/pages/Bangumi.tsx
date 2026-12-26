import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '@/components/Icon'
import { CatBarPortal } from '@/components/CatBarPortal'
import { BangumiSyncPanel } from '@/components/BangumiSyncPanel'
import { useDoubanMark } from '@/components/DoubanMarkMenu'
import { imgUrl } from '@/lib/img'
import { cardMeta } from '@/lib/cardMeta'
import { toast, useStore } from '@/store'
import type {
  BangumiItem,
  BangumiStatus,
  BangumiSyncState,
  FollowItem,
  HistoryGroup,
  HistoryItem,
  Vod,
  VodBundle
} from '@shared/types'

type Match =
  | { kind: 'history'; item: HistoryItem; group: HistoryGroup }
  | { kind: 'follow'; item: FollowItem }

const TABS: { key: BangumiStatus; label: string; hint: string }[] = [
  { key: 'doing', label: '在看', hint: '正在追的番，匹配到本地播放记录可直接接着看' },
  { key: 'want', label: '想看', hint: '想看的先攒着，随时可以改成在看' },
  { key: 'done', label: '看过', hint: '已经看完的番剧，点开能在站内再找出来' },
  { key: 'hold', label: '搁置', hint: '暂时搁下的番，想看时再接着追' },
  { key: 'drop', label: '抛弃', hint: '不再追的番，仍保留在 Bangumi 账号里' }
]

function normTitle(s: string): string {
  return s.replace(/[\s·・:：\-—()（）.\[\]【】!！?？,，'"“”‘’]/g, '').toLowerCase()
}

function matchLocal(it: BangumiItem, history: HistoryGroup[], follows: FollowItem[]): Match | null {
  const t = normTitle(it.title)
  if (!t) return null
  const pickGroup = (arr: HistoryGroup[]): HistoryGroup | undefined =>
    arr.find((g) => normTitle(g.name) === t) ??
    arr.find((g) => {
      const n = normTitle(g.name)
      return n.length > 2 && (n.includes(t) || t.includes(n))
    })
  const pickFollow = (arr: FollowItem[]): FollowItem | undefined =>
    arr.find((f) => normTitle(f.name) === t) ??
    arr.find((f) => {
      const n = normTitle(f.name)
      return n.length > 2 && (n.includes(t) || t.includes(n))
    })
  const group = pickGroup(history)
  if (group?.items.length) {
    const latest = [...group.items].sort((a, b) => b.updatedAt - a.updatedAt)[0]
    if (latest) return { kind: 'history', item: latest, group }
  }
  const follow = pickFollow(follows)
  if (follow) return { kind: 'follow', item: follow }
  return null
}

function progressInfo(h: HistoryItem): { text: string; pct: number } {
  const pct =
    h.duration > 0 && h.position > 0
      ? Math.min(100, Math.max(0, Math.round((h.position / h.duration) * 100)))
      : 0
  if (pct >= 98) return { text: '本地已看完', pct: 100 }
  const ep = (h.epName || '').trim()
  const movieLike =
    h.epIndex === 0 && (!ep || /^(hd|正片|高清|超清|蓝光|tc|ts|bd|dvd|全集|抢先版)$/i.test(ep))
  if (movieLike) return { text: pct > 0 ? `本地看至 ${pct}%` : '本地看至开头', pct }
  const label = ep || `第 ${h.epIndex + 1} 集`
  return { text: pct > 0 ? `本地看至 ${label} · ${pct}%` : `本地看至 ${label}`, pct }
}

function followInfo(f: FollowItem): string {
  if (f.seenEpisodes > 0) return `本地看到第 ${f.seenEpisodes} 集`
  return '已加入追剧'
}

function pickLocal(list: VodBundle[], it: BangumiItem, loose: boolean): Vod | null {
  const ok = list.filter((b) => b.items.length)
  if (!ok.length) return null
  const t = normTitle(it.title)
  const sameYear = it.year ? ok.filter((b) => String(b.year || '').startsWith(it.year)) : []
  const find = (arr: VodBundle[]): VodBundle | undefined =>
    arr.find((b) => normTitle(b.name) === t) ??
    arr.find((b) => {
      const n = normTitle(b.name)
      return n.length > 2 && (n.includes(t) || t.includes(n))
    })
  const best = find(sameYear) ?? find(ok) ?? (loose ? sameYear[0] ?? ok[0] : undefined)
  return best ? best.items[0] : null
}

export function Bangumi(): JSX.Element {
  const navigate = useNavigate()
  const { openMenu } = useDoubanMark()
  const history = useStore((s) => s.history)
  const follows = useStore((s) => s.follows)
  const [items, setItems] = useState<BangumiItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<BangumiStatus>('doing')
  const [busy, setBusy] = useState('')
  const [syncState, setSyncState] = useState<BangumiSyncState | null>(null)
  const [showSyncPanel, setShowSyncPanel] = useState(false)
  const [note, setNote] = useState('')
  const wasSyncing = useRef(false)
  const removedRef = useRef(new Map<number, BangumiItem>())

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const [list, state] = await Promise.all([
        window.api.bangumi.list(),
        window.api.bangumi.status()
      ])
      if (list.ok) setItems(list.items)
      else setError(list.error || '读取 Bangumi 追番失败')
      setSyncState(state)
    } catch {
      setError('读取 Bangumi 追番失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const off = window.api.bangumi.onEvent((event) => {
      setSyncState(event.state)
      if (wasSyncing.current && !event.state.syncing) {
        void refresh()
      }
      wasSyncing.current = event.state.syncing
    })
    return off
  }, [refresh])

  const counts = (() => {
    const map: Record<BangumiStatus, number> = { want: 0, doing: 0, done: 0, hold: 0, drop: 0 }
    for (const it of items) map[it.status]++
    return map
  })()

  const curItems = items.filter((it) => it.status === tab)
  const connected = Boolean(syncState?.connected)
  const syncing = Boolean(syncState?.syncing)

  const pickTab = (k: BangumiStatus): void => {
    setTab(k)
    document.querySelector('.app-content')?.scrollTo({ top: 0 })
  }

  const searchAndOpen = async (it: BangumiItem): Promise<void> => {
    if (busy) return
    setBusy(`search:${it.id}`)
    toast(`正在站内找《${it.title}》…`)
    const streamId = `${Date.now()}-${Math.random()}`
    let done = false
    let off = (): void => undefined
    const go = (vod: Vod): void => {
      if (done) return
      done = true
      off()
      navigate(`/detail/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}`, {
        state: vod
      })
    }
    off = window.api.onSearchChunk((sid, list) => {
      if (sid !== streamId) return
      const hit = pickLocal(list as VodBundle[], it, false)
      if (hit) go(hit)
    })
    try {
      const all = (await window.api.search(it.title, streamId)) as VodBundle[]
      if (!done) {
        const hit = pickLocal(all, it, true)
        if (hit) go(hit)
        else toast(`站内没搜到《${it.title}》`)
      }
    } catch {
      if (!done) toast('搜索出错了，稍后再试')
    } finally {
      off()
      setBusy('')
    }
  }

  const openItem = async (it: BangumiItem, match: Match | null): Promise<void> => {
    if (busy) return
    if (match?.kind === 'history') {
      const h = match.item
      if (tab === 'doing') {
        navigate(
          `/play/${encodeURIComponent(h.siteId)}/${encodeURIComponent(h.vodId)}/${h.lineIndex}/${h.epIndex}?n=${encodeURIComponent(h.name)}`,
          { state: { fromDetail: true } }
        )
        return
      }
      navigate(`/detail/${encodeURIComponent(h.siteId)}/${encodeURIComponent(h.vodId)}`)
      return
    }
    if (match?.kind === 'follow') {
      navigate(`/detail/${encodeURIComponent(match.item.siteId)}/${encodeURIComponent(match.item.vodId)}`)
      return
    }
    await searchAndOpen(it)
  }

  const applyStatus = (id: number, status: BangumiStatus | 'none'): void => {
    if (status === 'none') {
      setItems((list) => {
        const hit = list.find((it) => it.id === id)
        if (hit) removedRef.current.set(id, hit)
        return list.filter((it) => it.id !== id)
      })
      return
    }
    const removed = removedRef.current.get(id)
    if (removed) {
      removedRef.current.delete(id)
      setItems((list) =>
        list.some((it) => it.id === id)
          ? list.map((it) => (it.id === id ? { ...it, status, updatedAt: Date.now() } : it))
          : [...list, { ...removed, status, updatedAt: Date.now() }]
      )
      return
    }
    setItems((list) =>
      list.map((it) => (it.id === id ? { ...it, status, updatedAt: Date.now() } : it))
    )
  }

  const runSync = async (): Promise<void> => {
    if (syncing) return
    setNote('')
    const r = await window.api.bangumi.syncNow()
    if (r.state) setSyncState(r.state)
    if (!r.ok) {
      setNote(r.error || '同步失败')
      return
    }
    const up = r.uploaded ?? 0
    const down = r.downloaded ?? 0
    setNote(
      up || down
        ? `同步完成 · 上传 ${up} 条，补全本地 ${down} 条`
        : '同步完成 · 本地与 Bangumi 状态已一致'
    )
    await refresh()
  }

  const openSyncPanel = (): void => {
    setShowSyncPanel((v) => !v)
  }

  const authUrl = 'https://next.bgm.tv/demo/access-token'
  const progress = syncState?.progress
  const progressPct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.current / progress.total) * 100))
      : 0

  return (
    <div className="page page-cat db-page bg-page">
      <CatBarPortal>
        <h2 className="page-title">Bangumi</h2>
        <div className="cat-tools">
          <span className="cat-count">
            {connected ? `@${syncState?.username || '已连接'}` : '未连接账号'} · 在看{' '}
            {counts.doing} · 想看 {counts.want} · 看过 {counts.done} · 搁置 {counts.hold} · 抛弃{' '}
            {counts.drop}
          </span>
          <div className="seg seg-sm" role="group" aria-label="追番状态">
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
          <button
            type="button"
            className="btn btn-sm"
            title="重新读取本地追番记录"
            disabled={loading}
            onClick={() => void refresh()}
          >
            <Icon name="refresh" size={13} /> 刷新
          </button>
          <button
            type="button"
            className={`btn btn-sm db-login-btn${showSyncPanel ? ' is-open' : ''}`}
            title="展开或收起 Bangumi 账号与同步设置"
            aria-expanded={showSyncPanel}
            onClick={openSyncPanel}
          >
            <Icon name="settings" size={13} /> {showSyncPanel ? '收起同步设置' : '账号与同步'}
          </button>
        </div>
      </CatBarPortal>

      {showSyncPanel ? (
        <div className="bgm-account-panel">
          <BangumiSyncPanel onChanged={() => void refresh()} />
        </div>
      ) : null}

      {!connected ? (
        <div className="db-login-hero">
          <div className="db-login-card">
            <h3>连接 Bangumi，同步你的追番状态</h3>
            <p>
              点右上角「账号与同步」展开面板，粘贴 Bangumi Access Token 后，可以把「在看 / 想看 / 看过 / 搁置 / 抛弃」和
              Bangumi 账号双向同步；不连接也能先在卡片右键标 Bangumi 状态。
            </p>
            <div className="bgm-hero-actions">
              <button
                type="button"
                className="btn btn-primary db-login-main"
                onClick={() => setShowSyncPanel(true)}
              >
                连接 Bangumi 账号
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void window.api.openExternal(authUrl)}
              >
                获取授权码
              </button>
            </div>
            <span className="db-login-tip">授权码页面在浏览器打开，登录后创建个人令牌，粘贴到上方展开的「账号与同步」面板里</span>
          </div>
        </div>
      ) : (
        <>
          <div className="bgm-sync-bar">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={syncing}
              onClick={() => void runSync()}
            >
              {syncing ? <span className="spin" /> : <Icon name="refresh" size={13} />}{' '}
              {syncing ? '同步中…' : '立即同步追番'}
            </button>
            <span className={`muted bgm-sync-hint${syncState?.lastError && !syncing ? ' is-error' : ''}`}>
              {syncing && progress
                ? `${progress.message}${progress.total > 0 ? `（${progress.current}/${progress.total}）` : ''}`
                : syncState?.lastError
                  ? syncState.lastError
                  : syncState?.enabled
                    ? '自动同步已开启：修改追番状态时写回 Bangumi'
                    : '自动同步已关闭：当前只在点「立即同步追番」时双向合并'}
            </span>
            {syncing && progress && progress.total > 0 ? (
              <span className="bgm-sync-bar-track" aria-hidden>
                <i style={{ width: `${progressPct}%` }} />
              </span>
            ) : null}
          </div>
          {note ? <div className="bk-note selectable">{note}</div> : null}
        </>
      )}

      <p className="db-hint">{TABS.find((t) => t.key === tab)?.hint}</p>

      {loading && !items.length ? (
        <div className="db-grid">
          {Array.from({ length: 18 }).map((_, i) => (
            <div className="db-card db-skel" key={i}>
              <span className="sk-poster skeleton" />
              <span className="db-title"> </span>
            </div>
          ))}
        </div>
      ) : null}

      {!loading && error ? (
        <div className="empty">
          <Icon name="star" size={24} />
          <p>{error}</p>
          <button type="button" className="btn btn-primary" onClick={() => void refresh()}>
            重试
          </button>
        </div>
      ) : null}

      {!loading && !error && !curItems.length ? (
        <div className="empty">
          <Icon name="star" size={24} />
          <p>
            {items.length
              ? `Bangumi 这一栏还没有「${TABS.find((t) => t.key === tab)?.label}」的番。`
              : connected
                ? '本地还没有追番记录，点右上角「立即同步追番」从 Bangumi 拉取。'
                : '还没有追番记录，连接 Bangumi 或右键卡片标记后会出现在这里。'}
          </p>
          {connected && !items.length ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={syncing}
              onClick={() => void runSync()}
            >
              {syncing ? <span className="spin" /> : null} 立即同步追番
            </button>
          ) : null}
        </div>
      ) : null}

      {curItems.length ? (
        <div className="db-grid" key={tab}>
          {curItems.map((it) => {
            const match = matchLocal(it, history, follows)
            const prog = match
              ? match.kind === 'history'
                ? progressInfo(match.item)
                : null
              : null
            const base = prog
              ? prog.text
              : match?.kind === 'follow'
                ? followInfo(match.item)
                : it.eps > 0
                  ? `共 ${it.eps} 集`
                  : ''
            const sub = cardMeta(base, it.year) || '—'
            return (
              <button
                type="button"
                className="db-card"
                key={it.id}
                title={`${it.title}${it.year ? ` (${it.year})` : ''}${sub && sub !== '—' ? ` · ${sub}` : ''}`}
                onClick={() => void openItem(it, match)}
                onContextMenu={(e) =>
                  openMenu(
                    {
                      name: it.title,
                      year: it.year,
                      sub,
                      bangumiId: it.id,
                      defaultTab: 'bangumi',
                      onBangumiChanged: (status) => applyStatus(it.id, status)
                    },
                    e
                  )
                }
              >
                <span className="db-poster">
                  <span className="db-noimg">{it.title.slice(0, 1)}</span>
                  {it.pic ? (
                    <img
                      src={imgUrl(it.pic, 'https://bgm.tv/')}
                      alt={it.title}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none'
                      }}
                    />
                  ) : null}
                  {it.score > 0 ? <span className="db-rate">{it.score.toFixed(1)}</span> : null}
                  {match ? (
                    <span className="db-inlib">
                      {match.kind === 'history' ? '本地有进度' : '追剧中'}
                    </span>
                  ) : null}
                  {busy === `search:${it.id}` ? (
                    <span className="db-busy">
                      <span className="db-spin" />
                    </span>
                  ) : null}
                </span>
                <span className="db-title">{it.title}</span>
                {prog && prog.pct > 0 && prog.pct < 100 ? (
                  <span className="db-prog-bar">
                    <i style={{ width: `${prog.pct}%` }} />
                  </span>
                ) : null}
                <span className={prog ? 'db-year db-year-prog' : 'db-year'}>{sub}</span>
              </button>
            )
          })}
        </div>
      ) : null}

      {curItems.length ? (
        <p className="db-foot">
          共 {curItems.length} 部「{TABS.find((t) => t.key === tab)?.label}」番剧；右键卡片可以直接改
          Bangumi 状态，点卡片会匹配本地片源或跳站内搜索。
        </p>
      ) : null}
    </div>
  )
}