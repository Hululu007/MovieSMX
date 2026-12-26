import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '@/components/Icon'
import { CatBarPortal } from '@/components/CatBarPortal'
import { useDoubanMark } from '@/components/DoubanMarkMenu'
import { imgUrl } from '@/lib/img'
import { cardMeta } from '@/lib/cardMeta'
import { refreshDoubanWatched, toast, updateSettings, useStore } from '@/store'
import type {
  DoubanInterest,
  DoubanStatus,
  FollowItem,
  HistoryGroup,
  HistoryItem,
  Vod,
  VodBundle
} from '@shared/types'

type Match =
  | { kind: 'history'; item: HistoryItem; group: HistoryGroup }
  | { kind: 'follow'; item: FollowItem }

const TABS: { key: DoubanStatus; label: string; hint: string }[] = [
  { key: 'doing', label: '在看', hint: '正在追的剧，匹配到播放记录可直接接着看' },
  { key: 'mark', label: '想看', hint: '想看的先攒着，点开就是站内同名片' },
  { key: 'done', label: '看过', hint: '已经看完的片子，点开能在站内再找出来' }
]

const ORDER: DoubanStatus[] = ['doing', 'mark', 'done']

interface State {
  items: DoubanInterest[]
  total: number
  loading: boolean
  error?: string
  needLogin?: boolean
}

const EMPTY: State = { items: [], total: 0, loading: true }

function normTitle(s: string): string {
  return s.replace(/[\s·・:：\-—()（）.\[\]【】]/g, '').toLowerCase()
}

/** 把豆瓣条目和本地播放记录 / 追剧对起来，优先带进度的播放记录 */
function matchLocal(
  it: DoubanInterest,
  history: HistoryGroup[],
  follows: FollowItem[]
): Match | null {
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

/** 本地看到哪了：电影只报百分比，剧集报集数 + 百分比 */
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

export function Douban(): JSX.Element {
  const navigate = useNavigate()
  const { openMenu } = useDoubanMark()
  const history = useStore((s) => s.history)
  const follows = useStore((s) => s.follows)
  const hideWatched = useStore((s) => s.settings.doubanHideWatched === true)
  const cookieSaved = useStore((s) => s.settings.doubanCookie ?? '')
  const [cookieDraft, setCookieDraft] = useState(cookieSaved)
  const [savingCookie, setSavingCookie] = useState(false)
  const [cookieNote, setCookieNote] = useState('')
  const watchedLoading = useStore((s) => s.doubanWatchedLoading)
  const watchedError = useStore((s) => s.doubanWatchedError)
  const watchedNeedLogin = useStore((s) => s.doubanWatchedNeedLogin)
  const [tab, setTab] = useState<DoubanStatus>('done')
  const [togglingHide, setTogglingHide] = useState(false)
  const [loggingIn, setLoggingIn] = useState(false)
  const [data, setData] = useState<Record<DoubanStatus, State>>({
    doing: { ...EMPTY },
    mark: { ...EMPTY },
    done: { ...EMPTY }
  })
  const [busy, setBusy] = useState('')

  const load = useCallback(async (status: DoubanStatus, force = false): Promise<void> => {
    setData((d) => ({ ...d, [status]: { ...d[status], loading: true, error: undefined } }))
    let r: Awaited<ReturnType<typeof window.api.doubanInterests>>
    try {
      r = await window.api.doubanInterests(status, force)
    } catch {
      r = { ok: false, total: 0, items: [], error: '读取豆瓣失败' }
    }
    setData((d) => ({
      ...d,
      [status]: {
        items: r.items ?? [],
        total: r.total ?? 0,
        loading: false,
        error: r.ok ? undefined : r.error,
        needLogin: Boolean(r.needLogin)
      }
    }))
  }, [])

  // 第一栏真去豆瓣拉一次（含在看/想看/看过），后两栏直接从内存分桶
  const reloadAll = useCallback(
    async (force = false): Promise<void> => {
      for (let i = 0; i < ORDER.length; i++) {
        await load(ORDER[i], force && i === 0)
      }
      void refreshDoubanWatched()
    },
    [load]
  )

  useEffect(() => {
    void reloadAll(false)
  }, [reloadAll])

  useEffect(() => {
    setCookieDraft(cookieSaved)
  }, [cookieSaved])

  const cur = data[tab]

  /** 在豆瓣页右键改标记后，立即把卡片移到对应栏位，不等重新拉取整个片单 */
  const applyMarkedStatus = (it: DoubanInterest, status: DoubanStatus | 'none'): void => {
    setData((prev) => {
      const next: Record<DoubanStatus, State> = { ...prev }
      for (const key of ORDER) {
        const had = prev[key].items.some((x) => x.id === it.id)
        if (!had) continue
        next[key] = {
          ...prev[key],
          items: prev[key].items.filter((x) => x.id !== it.id),
          total: Math.max(0, prev[key].total - 1)
        }
      }
      if (status !== 'none') {
        const bucket = next[status]
        next[status] = {
          ...bucket,
          items: [{ ...it, status }, ...bucket.items],
          total: bucket.total + 1
        }
      }
      return next
    })
    void refreshDoubanWatched()
  }

  /** 切栏：列表整块重挂（带淡入），顺手回到顶部，别让人以为没变 */
  const pickTab = (k: DoubanStatus): void => {
    setTab(k)
    document.querySelector('.app-content')?.scrollTo({ top: 0 })
  }

  /** 从一堆同名候选里挑最像的那部：先同年同名，再同名；loose 时才允许兜底取第一个 */
  const pick = (list: VodBundle[], it: DoubanInterest, loose: boolean): Vod | null => {
    const ok = list.filter((b) => b.items.length)
    if (!ok.length) return null
    const norm = (s: string): string =>
      s.replace(/[\s·・:：\-—()（）.\[\]【】]/g, '').toLowerCase()
    const t = norm(it.title)
    const sameYear = it.year ? ok.filter((b) => String(b.year || '').startsWith(it.year)) : []
    const find = (arr: VodBundle[]): VodBundle | undefined =>
      arr.find((b) => norm(b.name) === t) ??
      arr.find((b) => {
        const n = norm(b.name)
        return n.length > 2 && (n.includes(t) || t.includes(n))
      })
    const best = find(sameYear) ?? find(ok) ?? (loose ? sameYear[0] ?? ok[0] : undefined)
    return best ? best.items[0] : null
  }

  /** 匹配到本地记录就直接跳，匹配不到再站内搜 */
  const searchAndOpen = async (it: DoubanInterest): Promise<void> => {
    if (busy) return
    setBusy(it.id)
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
      const hit = pick(list as VodBundle[], it, false)
      if (hit) go(hit)
    })
    try {
      const all = (await window.api.search(it.title, streamId)) as VodBundle[]
      if (!done) {
        const hit = pick(all, it, true)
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

  const open = async (it: DoubanInterest, match: Match | null): Promise<void> => {
    if (busy) return
    if (match?.kind === 'history') {
      const h = match.item
      // 「在看」匹配到播放记录：直接回播放页接着看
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

  const login = async (): Promise<void> => {
    if (loggingIn) return
    setLoggingIn(true)
    try {
      const r = await window.api.doubanLogin()
      if (r.ok) {
        toast('豆瓣已登录，正在拉取片单…')
        await reloadAll(true)
        void refreshDoubanWatched()
      } else if (r.error) {
        toast(r.error)
      }
    } finally {
      setLoggingIn(false)
    }
  }

  const saveCookie = async (): Promise<void> => {
    if (savingCookie) return
    setSavingCookie(true)
    setCookieNote('')
    try {
      await updateSettings({ doubanCookie: cookieDraft.trim() })
      setCookieNote(cookieDraft.trim() ? 'Cookie 已保存，正在重新拉取片单…' : '已清空 Cookie')
      await reloadAll(true)
      void refreshDoubanWatched()
    } catch (e) {
      setCookieNote(`保存失败：${(e as Error).message}`)
    } finally {
      setSavingCookie(false)
    }
  }

  const toggleHide = async (on: boolean): Promise<void> => {
    if (togglingHide) return
    setTogglingHide(true)
    try {
      await updateSettings({ doubanHideWatched: on })
      if (on) {
        await refreshDoubanWatched()
        toast('已开启：首页会自动隐藏豆瓣看过的卡片')
      } else {
        toast('已关闭自动隐藏')
      }
    } catch {
      toast('保存设置失败，请稍后再试')
    } finally {
      setTogglingHide(false)
    }
  }

  const needLogin =
    data.doing.needLogin || data.mark.needLogin || data.done.needLogin || watchedNeedLogin
  const listsLoading = data.doing.loading || data.mark.loading || data.done.loading

  return (
    <div className="page page-cat db-page">
      <CatBarPortal>
        <h2 className="page-title">豆瓣</h2>
        <div className="cat-tools">
          <span className="cat-count">
            在看 {data.doing.total || data.doing.items.length} · 想看{' '}
            {data.mark.total || data.mark.items.length} · 看过{' '}
            {data.done.total || data.done.items.length}
          </span>
          <div className="seg seg-sm" role="group" aria-label="片单">
            {TABS.map((t) => {
              const n = data[t.key].total || data[t.key].items.length
              return (
                <button
                  type="button"
                  key={t.key}
                  className={tab === t.key ? 'on' : ''}
                  onClick={() => pickTab(t.key)}
                >
                  {t.label}
                  {n > 0 ? <span className="seg-n">{n}</span> : null}
                </button>
              )
            })}
          </div>
          {!needLogin && !listsLoading ? (
            <button
              type="button"
              className="btn btn-sm db-login-btn"
              disabled={loggingIn}
              title="重新登录豆瓣或切换账号"
              onClick={() => void login()}
            >
              <Icon name="douban" size={13} /> {loggingIn ? '登录中…' : '重新登录'}
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-sm"
            title="重新从豆瓣拉一次"
            disabled={cur.loading}
            onClick={() => void reloadAll(true)}
          >
            <Icon name="refresh" size={13} /> 刷新
          </button>
        </div>
      </CatBarPortal>

      <details className="db-manual db-manual-page">
        <summary>不想扫码登录？也可以手动粘贴 Cookie</summary>
        <div className="kv kv-col">
          <div className="kv-value">
            <div className="cookie-row">
              <input
                className="input"
                type="password"
                placeholder="浏览器登录豆瓣后复制整条 Cookie 粘贴进来"
                value={cookieDraft}
                onChange={(e) => setCookieDraft(e.target.value)}
              />
              <button type="button" className="btn btn-sm" disabled={savingCookie} onClick={() => void saveCookie()}>
                {savingCookie ? '保存中…' : '保存'}
              </button>
            </div>
            <div className="muted cookie-note">
              {cookieNote ||
                '留空即为不登录。带 Cookie 的请求只发往 douban.com，只存本地，不落日志、不上传。'}
            </div>
          </div>
        </div>
      </details>

      {needLogin ? (
        <div className="db-login-hero">
          <div className="db-login-card">
            <span className="db-login-icon" aria-hidden>
              <Icon name="douban" size={32} />
            </span>
            <h3>登录豆瓣，同步你的片单</h3>
            <p>登录后可同步「在看 / 想看 / 看过」，也可以直接在首页卡片右键标记豆瓣状态。</p>
            <button
              type="button"
              className="btn btn-primary db-login-main"
              disabled={loggingIn}
              onClick={() => void login()}
            >
              <Icon name="douban" size={16} /> {loggingIn ? '等待登录…' : '登录豆瓣'}
            </button>
            <span className="db-login-tip">登录窗口会在软件内打开，按窗口提示完成登录即可</span>
          </div>
        </div>
      ) : (
        <>
      <div className="db-filter-row">
        <label
          className={`db-filter-toggle${needLogin ? ' is-disabled' : ''}`}
          title={
            needLogin
              ? '先登录豆瓣才能按看过自动过滤'
              : '开启后，Hero 和首页/分类页的片单会自动隐藏豆瓣标记为「看过」的卡片'
          }
        >
          <input
            type="checkbox"
            checked={hideWatched}
            disabled={needLogin || togglingHide || watchedLoading}
            onChange={(e) => void toggleHide(e.target.checked)}
          />
          <span className="db-filter-box" aria-hidden />
          <span>自动隐藏首页看过的卡片</span>
          {watchedLoading && hideWatched ? <span className="spin db-filter-spin" /> : null}
        </label>
        <span className="db-filter-note">
          {needLogin
            ? '登录豆瓣后可用'
            : watchedError && hideWatched
              ? watchedError
              : '只过滤首页 Hero 和分类片单，搜索、收藏、追剧不受影响'}
        </span>
      </div>

      <p className="db-hint">{TABS.find((t) => t.key === tab)?.hint}</p>

      {cur.loading && !cur.items.length ? (
        <div className="db-grid">
          {Array.from({ length: 18 }).map((_, i) => (
            <div className="db-card db-skel" key={i}>
              <span className="sk-poster skeleton" />
              <span className="db-title"> </span>
            </div>
          ))}
        </div>
      ) : null}

      {!cur.loading && cur.error ? (
        <div className="empty">
          <Icon name="star" size={24} />
          <p>{cur.error}</p>
          {cur.needLogin ? (
            <button type="button" className="btn btn-primary" onClick={() => void login()}>
              登录豆瓣
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void load(tab, true)}
            >
              重试
            </button>
          )}
        </div>
      ) : null}

      {!cur.loading && !cur.error && !cur.items.length ? (
        <div className="empty">
          <Icon name="star" size={24} />
          <p>豆瓣里这一栏还是空的。</p>
        </div>
      ) : null}

      {cur.items.length ? (
        <div className="db-grid" key={tab}>
          {cur.items.map((it) => {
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
                : ''
            const sub = cardMeta(base, it.year) || '—'
            return (
              <button
                type="button"
                className="db-card"
                key={`${it.id}-${it.createTime ?? ''}`}
                title={`${it.title}${it.year ? ` (${it.year})` : ''}${sub && sub !== '—' ? ` · ${sub}` : ''}`}
                onClick={() => void open(it, match)}
                onContextMenu={(e) =>
                  openMenu(
                    {
                      name: it.title,
                      year: it.year,
                      sub,
                      doubanId: it.id,
                      onChanged: (status) => applyMarkedStatus(it, status)
                    },
                    e
                  )
                }
              >
                <span className="db-poster">
                  <span className="db-noimg">{it.title.slice(0, 1)}</span>
                  {it.pic ? (
                    // 豆瓣图床没 Referer 直接 418，走 smximg 缓存协议让主进程带 referer 下，顺便落盘
                    <img
                      src={imgUrl(it.pic, 'https://movie.douban.com/')}
                      alt={it.title}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none'
                      }}
                    />
                  ) : null}
                  {it.rating > 0 ? <span className="db-rate">{it.rating.toFixed(1)}</span> : null}
                  {it.myRating > 0 ? <span className="db-mine">★{it.myRating}</span> : null}
                  {match ? <span className="db-inlib">{match.kind === 'history' ? '本地有进度' : '追剧中'}</span> : null}
                  {busy === it.id ? (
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

      {cur.items.length ? (
        <p className="db-foot">
          共 {cur.total || cur.items.length} 部，来自你自己的豆瓣账号；右键卡片可以直接修改「在看 / 想看 / 看过」，
          「在看」匹配到本地进度可直接续播。
        </p>
      ) : null}
        </>
      )}
    </div>
  )
}