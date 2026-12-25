import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import type { ActorInfo, AllLineItem, Credit, DoubanComment, DoubanStatus, FavoriteItem, FilmMeta, PlayPayload, Vod, VodDetail } from '@shared/types'
import { followHasUpdate, isFollowableType, latestEpisodeText } from '@shared/follow'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { lineLabel, metaLine, tidyText } from '@/lib/format'
import { imgCss, imgUrl } from '@/lib/img'
import { addFollow, removeFollow, toast, toggleFavorite, useStore } from '@/store'

const DB_MARK_OPTS: { key: DoubanStatus; label: string }[] = [
  { key: 'doing', label: '在看' },
  { key: 'mark', label: '想看' },
  { key: 'done', label: '看过' }
]

function starsOf(rating: number): string {
  const full = Math.round(rating / 2)
  return '★★★★★'.slice(0, full) + '☆☆☆☆☆'.slice(0, 5 - full)
}

function countText(n: number): string {
  if (!n) return ''
  if (n >= 10000) return `${(n / 10000).toFixed(1)} 万人评价`
  return `${n} 人评价`
}

/** 不同图床的防盗链要求不同：豆瓣、百科、必应各带各的 Referer */
function avatarReferer(url?: string): string {
  const u = String(url ?? '').toLowerCase()
  if (u.includes('doubanio.com') || u.includes('douban.com')) return 'https://movie.douban.com/'
  if (u.includes('bcebos.com') || u.includes('baidu.com')) return 'https://baike.baidu.com/'
  if (u.includes('bing.net') || u.includes('bing.com')) return 'https://cn.bing.com/'
  if (u.includes('360tres.com') || u.includes('qhimg.com') || u.includes('so.com')) return 'https://baike.so.com/'
  if (u.includes('meituan.net') || u.includes('maoyan.com')) return 'https://m.maoyan.com/'
  if (u.includes('media-amazon.com') || u.includes('imdb.com')) return 'https://www.imdb.com/'
  return 'https://movie.douban.com/'
}

/**
 * 走 smximg 缓存的图片：偶尔遇到图床超时/软失败先自动重试两轮（rt=N 跳过失败记号），
 * 仍然失败就撤掉 img，露出底下的首字占位，不会出现破图图标和一串 alt 文字。
 */
function RetryImg({
  src,
  referer,
  thumb,
  loading,
  onDead
}: {
  src?: string
  referer?: string
  thumb?: boolean
  loading?: 'lazy' | 'eager'
  onDead?: () => void
}): JSX.Element | null {
  const [attempt, setAttempt] = useState(0)
  const [dead, setDead] = useState(false)
  useEffect(() => {
    setAttempt(0)
    setDead(false)
  }, [src])
  if (!src || dead) return null
  let url = imgUrl(src, referer, thumb)
  if (attempt > 0) url += `${url.includes('?') ? '&' : '?'}rt=${attempt}`
  return (
    <img
      src={url}
      alt=""
      loading={loading}
      referrerPolicy="no-referrer"
      onError={() => {
        if (attempt < 2) setAttempt(attempt + 1)
        else {
          setDead(true)
          onDead?.()
        }
      }}
    />
  )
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
  /** 各条线路的可播性探测结果：先探测中，再 可播/不可播 */
  const [probes, setProbes] = useState<Record<string, { status: 'probing' | 'ok' | 'bad'; reason?: string }>>({})
  const [probeTick, setProbeTick] = useState(0)
  const startedProbes = useRef<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [lineIndex, setLineIndex] = useState(0)
  const [showFull, setShowFull] = useState(false)
  const [meta, setMeta] = useState<FilmMeta | null>(null)
  const [metaLoading, setMetaLoading] = useState(false)
  const [cmtOpen, setCmtOpen] = useState(true)
  const [comments, setComments] = useState<DoubanComment[]>([])
  const [cmtLoading, setCmtLoading] = useState(false)
  const [cmtSource, setCmtSource] = useState('全部')
  const [credits, setCredits] = useState<{ directors: Credit[]; actors: Credit[] } | null>(null)
  const [portraits, setPortraits] = useState<Record<string, string>>({})
  const [actorSeed, setActorSeed] = useState<Credit | null>(null)
  const [actorOpen, setActorOpen] = useState(false)
  const [actorInfo, setActorInfo] = useState<ActorInfo | null>(null)
  const [actorLoading, setActorLoading] = useState(false)
  const [actorQuery, setActorQuery] = useState('')
  const [workBusy, setWorkBusy] = useState('')
  const detailRetriedRef = useRef(false)
  const favorites = useStore((s) => s.favorites)
  const follows = useStore((s) => s.follows)
  const history = useStore((s) => s.history)
  const subs = useStore((s) => s.subs)
  const hiddenSite =
    subs.some((s) => s.hidden && s.sites?.some((x) => x.id === siteId)) &&
    !subs.some((s) => !s.hidden && s.enabled && s.sites?.some((x) => x.id === siteId && x.enabled))
  const [privFavs, setPrivFavs] = useState<FavoriteItem[]>([])
  const [dbMark, setDbMark] = useState<DoubanStatus | 'none' | null>(null)
  const [dbMarkBusy, setDbMarkBusy] = useState(false)
  const [dbMarkNeedLogin, setDbMarkNeedLogin] = useState(false)
  const [dbMarkErr, setDbMarkErr] = useState('')

  useEffect(() => {
    if (!hiddenSite) {
      setPrivFavs([])
      return
    }
    let alive = true
    window.api.privacy
      .favs()
      .then((list) => {
        if (alive) setPrivFavs(list)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [hiddenSite, siteId, vodId])

  useEffect(() => {
    let alive = true
    detailRetriedRef.current = false
    setLoading(true)
    setPayload(null)
    setOthers([])
    setAllLines([])
    setProbes({})
    startedProbes.current = new Set()
    setLineIndex(0)
    setShowFull(false)
    setMeta(null)
    setCmtOpen(true)
    setComments([])
    setCmtLoading(false)
    setCmtSource('全部')
    setCredits(null)
    setPortraits({})
    setActorSeed(null)
    setActorOpen(false)
    setActorInfo(null)
    window.api
      .play(siteId, vodId)
      .then((p) => {
        if (!alive) return
        setPayload(p)
        if (p.detail?.name) {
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

  // 详情偶尔拿到空选集：自动补拉一次，避免选集区域一直空白
  useEffect(() => {
    const d = payload?.detail
    if (loading || !d || d.lines.length || detailRetriedRef.current) return
    detailRetriedRef.current = true
    let alive = true
    const timer = window.setTimeout(() => {
      setLoading(true)
      void window.api
        .play(siteId, vodId)
        .then((p) => {
          if (alive && p?.detail) setPayload(p)
        })
        .catch(() => undefined)
        .finally(() => {
          if (alive) setLoading(false)
        })
    }, 700)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [loading, payload, siteId, vodId])

  const db = meta?.douban

  const saved = useMemo(() => {
    for (const group of history) {
      const hit = group.items.find((i) => i.siteId === siteId && i.vodId === vodId)
      if (hit) return hit
    }
    return null
  }, [history, siteId, vodId])

  const savedPct =
    saved && saved.duration > 0 && saved.position > 0
      ? Math.min(100, Math.max(0, Math.round((saved.position / saved.duration) * 100)))
      : 0
  const savedEp = saved ? saved.epName || `第 ${saved.epIndex + 1} 集` : ''

  // 详情页回显当前账号在这部片上的豆瓣标记
  useEffect(() => {
    const id = db?.id
    if (!id) {
      setDbMark(null)
      setDbMarkNeedLogin(false)
      setDbMarkErr('')
      return
    }
    let alive = true
    setDbMark(null)
    setDbMarkNeedLogin(false)
    setDbMarkErr('')
    window.api
      .doubanStatus(id)
      .then((r) => {
        if (!alive) return
        if (r.ok) {
          setDbMark(r.status)
          setDbMarkErr('')
        } else {
          setDbMark(null)
          setDbMarkNeedLogin(Boolean(r.needLogin))
          setDbMarkErr(r.error || '读取豆瓣状态失败')
        }
      })
      .catch(() => {
        if (alive) setDbMarkErr('读取豆瓣状态失败')
      })
    return () => {
      alive = false
    }
  }, [db?.id])

  const refreshDbMark = async (id: string): Promise<void> => {
    try {
      const s = await window.api.doubanStatus(id)
      if (s.ok) {
        setDbMark(s.status)
        setDbMarkNeedLogin(false)
        setDbMarkErr('')
      } else {
        setDbMark(null)
        setDbMarkNeedLogin(Boolean(s.needLogin))
        setDbMarkErr(s.error || '读取豆瓣状态失败')
      }
    } catch {
      setDbMarkErr('读取豆瓣状态失败')
    }
  }

  const loginDouban = async (): Promise<void> => {
    const r = await window.api.doubanLogin()
    if (r.ok) {
      toast('豆瓣已登录')
      if (db?.id) await refreshDbMark(db.id)
    } else if (r.error) {
      toast(r.error)
    }
  }

  const applyDbMark = async (next: DoubanStatus | 'none'): Promise<void> => {
    if (!db?.id || dbMarkBusy || dbMark === null) return
    setDbMarkBusy(true)
    try {
      const r = await window.api.doubanMark(db.id, next)
      if (r.ok) {
        setDbMark(r.status)
        setDbMarkNeedLogin(false)
        setDbMarkErr('')
        toast(
          next === 'none'
            ? '已清除豆瓣标记'
            : `已同步到豆瓣：${DB_MARK_OPTS.find((o) => o.key === next)?.label ?? next}`
        )
      } else if (r.needLogin) {
        setDbMark(null)
        setDbMarkNeedLogin(true)
        setDbMarkErr(r.error || '请重新登录豆瓣')
        toast(r.error || '请重新登录豆瓣')
      } else {
        if (r.status && r.status !== 'none') setDbMark(r.status)
        setDbMarkErr(r.error || '同步豆瓣失败')
        toast(r.error || '同步豆瓣失败')
      }
    } catch {
      setDbMarkErr('同步豆瓣失败')
      toast('同步豆瓣失败')
    } finally {
      setDbMarkBusy(false)
    }
  }

  const faved = hiddenSite
    ? privFavs.some((f) => f.siteId === siteId && f.vodId === vodId)
    : favorites.some((f) => f.siteId === siteId && f.vodId === vodId)

  async function onToggleFavorite(): Promise<void> {
    if (!detail) {
      toast('详情还在加载，稍后再试')
      return
    }
    const payload = {
      siteId,
      siteName: detail.siteName,
      vodId,
      name: detail.name,
      pic: detail.pic,
      year: detail.year,
      area: detail.area,
      typeName: detail.typeName,
      remarks: detail.remarks,
      score: detail.score
    }
    if (!hiddenSite) {
      await toggleFavorite(payload)
      return
    }
    try {
      const exists = privFavs.some((f) => f.siteId === siteId && f.vodId === vodId)
      const next = exists
        ? await window.api.privacy.removeFav(siteId, vodId)
        : await window.api.privacy.addFav({ ...payload, addedAt: Date.now() })
      setPrivFavs(next)
      toast(exists ? '已取消私藏' : '已加入私藏')
    } catch (e) {
      toast((e as Error).message || '操作失败')
    }
  }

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

  /** 全部线路（本站 + 其它站的聚合线路）探测任务 */
  const lineProbeItems = useMemo(() => {
    const list: { key: string; siteId: string; vodId: string; lineIndex: number }[] = []
    const seen = new Set<string>()
    const add = (s: string, v: string, l: number): void => {
      const key = `${s}|${v}|${l}`
      if (seen.has(key)) return
      seen.add(key)
      list.push({ key, siteId: s, vodId: v, lineIndex: l })
    }
    for (const it of allLines) add(it.siteId, it.vodId, it.lineIndex)
    lines.forEach((_, i) => add(siteId, vodId, i))
    return list
  }, [allLines, lines, siteId, vodId])

  /** 探测队列：全部线路 + 其它片源前 12 个（其余不硬测，保持原序） */
  const probeItems = useMemo(() => {
    const list = [...lineProbeItems]
    const seen = new Set(list.map((x) => x.key))
    for (const o of others.slice(0, 12)) {
      const key = `${o.siteId}|${o.vodId}|0`
      if (seen.has(key)) continue
      seen.add(key)
      list.push({ key, siteId: o.siteId, vodId: o.vodId, lineIndex: 0 })
    }
    return list
  }, [lineProbeItems, others])

  useEffect(() => {
    if (!probeItems.length) return
    const todo = probeItems.filter((x) => !startedProbes.current.has(x.key))
    if (!todo.length) return
    let alive = true
    const done = new Set<string>()
    todo.forEach((x) => startedProbes.current.add(x.key))
    setProbes((prev) => {
      const next = { ...prev }
      for (const x of todo) if (!next[x.key]) next[x.key] = { status: 'probing' }
      return next
    })
    const queue = [...todo]
    const worker = async (): Promise<void> => {
      while (alive) {
        const item = queue.shift()
        if (!item) return
        let res: { ok: boolean; reason?: string }
        try {
          res = await window.api.probeLine(item.siteId, item.vodId, item.lineIndex)
        } catch (e) {
          res = { ok: false, reason: String((e as Error)?.message || '检测失败') }
        }
        if (!alive) return
        done.add(item.key)
        setProbes((prev) => ({
          ...prev,
          [item.key]: { status: res.ok ? 'ok' : 'bad', reason: res.reason }
        }))
      }
    }
    for (let i = 0; i < 3; i++) void worker()
    return () => {
      alive = false
      // 没跑完的放回队列，下次进来还能测（页面切走/StrictMode 双跑时不至于卡在「检测中」）
      for (const x of todo) if (!done.has(x.key)) startedProbes.current.delete(x.key)
    }
  }, [probeItems, probeTick])

  /** 可播的排前面：可播 0 < 检测中/未测 1 < 不可播 2 */
  const probeRankOf = (s: string, v: string, l: number): number => {
    const st = probes[`${s}|${v}|${l}`]?.status
    return st === 'ok' ? 0 : st === 'bad' ? 2 : 1
  }

  /** 「全部线路」下拉分组：组内可播在前，组间当前站优先、有可播的在前、全挂的沉底 */
  const lineGroups = useMemo(() => {
    const groups: { key: string; list: AllLineItem[]; current: boolean; hasOk: boolean; allBad: boolean; order: number }[] = []
    const map = new Map<string, AllLineItem[]>()
    for (const it of allLines) {
      const k = `${it.siteId}|${it.vodId}`
      const arr = map.get(k) ?? []
      arr.push(it)
      map.set(k, arr)
    }
    let order = 0
    map.forEach((raw, key) => {
      const rank = (it: AllLineItem): number => probeRankOf(it.siteId, it.vodId, it.lineIndex)
      const list = raw.map((it, i) => ({ it, i })).sort((a, b) => rank(a.it) - rank(b.it) || a.i - b.i).map((x) => x.it)
      groups.push({
        key,
        list,
        current: raw.some((it) => it.current),
        hasOk: raw.some((it) => probes[`${it.siteId}|${it.vodId}|${it.lineIndex}`]?.status === 'ok'),
        allBad: raw.length > 0 && raw.every((it) => probes[`${it.siteId}|${it.vodId}|${it.lineIndex}`]?.status === 'bad'),
        order: order++
      })
    })
    groups.sort((a, b) => {
      if (a.current !== b.current) return a.current ? -1 : 1
      if (a.allBad !== b.allBad) return a.allBad ? 1 : -1
      if (a.hasOk !== b.hasOk) return a.hasOk ? -1 : 1
      return a.order - b.order
    })
    return groups
  }, [allLines, probes])

  /** 「其它片源」卡片：可播的排前面 */
  const sortedOthers = useMemo(() => {
    const list = others.map((o, i) => ({ o, i, rank: probeRankOf(o.siteId, o.vodId, 0) }))
    return list.sort((a, b) => a.rank - b.rank || a.i - b.i).map((x) => x.o)
  }, [others, probes])

  const follow = follows.find((f) => f.siteId === siteId && f.vodId === vodId)
  const maxEpisodes = lines.reduce((max, l) => Math.max(max, l.episodes.length), 0)
  const followable =
    !hiddenSite && (Boolean(follow) || isFollowableType(detail?.typeName, meta?.douban?.isTv, maxEpisodes))

  async function onToggleFollow(): Promise<void> {
    if (!detail) {
      toast('详情还在加载，稍后再试')
      return
    }
    if (follow) {
      await removeFollow(siteId, vodId)
      return
    }
    let bestIdx = Math.min(lineIndex, Math.max(0, lines.length - 1))
    let bestCount = lines[bestIdx]?.episodes.length ?? 0
    lines.forEach((l, i) => {
      if (l.episodes.length > bestCount) {
        bestCount = l.episodes.length
        bestIdx = i
      }
    })
    await addFollow({
      siteId,
      siteName: detail.siteName,
      vodId,
      name: detail.name,
      pic: detail.pic,
      typeName: detail.typeName,
      area: detail.area,
      year: detail.year,
      remarks: detail.remarks,
      lineIndex: bestIdx,
      latestEpisodes: bestCount
    })
  }

  // 线路数变化（切换影片/重拉详情）时把越界的选中线路归零，避免选集取到空线路
  useEffect(() => {
    if (lines.length > 0 && lineIndex >= lines.length) setLineIndex(0)
  }, [lines.length, lineIndex])

  // 演员详情弹窗支持 Esc 关闭，与点遮罩 / × 一致
  useEffect(() => {
    if (!actorOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      setActorOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [actorOpen])

  // 豆瓣/烂番茄资料：拿到片名就开始拉，不等采集站详情接口（站点慢或超时也不能耽误演职员头像）
  const metaName = detail?.name || ''
  const metaYear = detail?.year || ''
  useEffect(() => {
    if (!metaName) return
    let alive = true
    setMetaLoading(true)
    void (async () => {
      try {
        let m = await window.api.meta.detail(metaName, metaYear)
        for (let k = 0; k < 2 && alive && (!m || (!m.douban && !m.tomato)); k++) {
          await new Promise((r) => window.setTimeout(r, 3500 * (k + 1)))
          if (!alive) return
          m = await window.api.meta.detail(metaName, metaYear)
        }
        if (alive) setMeta(m)
      } catch {
        /* ignore */
      } finally {
        if (alive) setMetaLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [siteId, vodId, metaName, metaYear])

  // 短评多源：豆瓣（详情缓存）+ 猫眼（按片名年份匹配后拉热评）
  useEffect(() => {
    if (!metaName) return
    let alive = true
    setCmtLoading(true)
    void window.api.meta
      .comments(metaName, metaYear)
      .then((list) => {
        if (!alive) return
        const merged = Array.isArray(list) ? list : []
        if (merged.length) setComments(merged)
        else if (meta?.comments?.length) setComments(meta.comments.map((c) => ({ ...c, source: c.source || '豆瓣' })))
      })
      .catch(() => {
        if (alive && meta?.comments?.length) {
          setComments(meta.comments.map((c) => ({ ...c, source: c.source || '豆瓣' })))
        }
      })
      .finally(() => {
        if (alive) setCmtLoading(false)
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId, vodId, metaName, metaYear, meta])

  // 豆瓣演员表（带头像 + 影人 ID）：旧缓存里 db.actors 是空的，这里按豆瓣 id 单独补一份
  useEffect(() => {
    const id = meta?.douban?.id
    // 等豆瓣详情（通常 1 秒内，缓存命中最快）给出准确 id，避免先用片名猜一次浪费请求
    if (!id && metaLoading) return
    // 不等豆瓣详情页长超时：先用片名+年份反查影人表，后面拿到豆瓣 id 再补一遍（会命中缓存）
    if (!id && !detail?.name) return
    let alive = true
    let timer: number | undefined
    const run = async (attempt: number): Promise<void> => {
      try {
        const c = await window.api.meta
          .credits(id || '', detail?.name || '', detail?.year || '')
          .catch(() => null)
        if (!alive) return
        if (c && (c.actors.length || c.directors.length)) {
          setCredits(c)
          return
        }
      } catch {
        /* 下面重试 */
      }
      // 豆瓣偶发限流/超时返回空：隔一会儿再试几次，别让演职员一直停在无头像的文字占位
      if (alive && attempt < 3) {
        timer = window.setTimeout(() => void run(attempt + 1), 1200 * (attempt + 1))
      }
    }
    void run(0)
    return () => {
      alive = false
      if (timer) window.clearTimeout(timer)
    }
  }, [meta?.douban?.id, metaLoading, detail?.name, detail?.year])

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
      : splitNames(detail?.director).slice(0, 4).map((name) => ({ name, role: '导演' }))
  const castActors: Credit[] = credits?.actors?.length
    ? credits.actors
    : db?.actors?.length
      ? db.actors
      : splitNames(detail?.actor).slice(0, 12).map((name) => ({ name, role: '演员' }))
  const castList: Credit[] = [
    ...castDirectors.map((d) => ({ ...d, role: d.role || '导演' })),
    ...castActors.map((a) => ({ ...a, role: a.role || '演员' }))
  ]
  const castMissing = Array.from(new Set(castList.filter((c) => !c.avatar).map((c) => c.name))).filter(Boolean)
  const castMissingKey = castMissing.join('|')

  // 豆瓣没头像 / 连豆瓣都没匹配到时，用百度百科、360百科、IMDb、必应图片把头像补齐
  useEffect(() => {
    if (!castMissing.length) return
    let alive = true
    void window.api.meta
      .portraits(castMissing)
      .then((map) => {
        if (alive && map && Object.keys(map).length) {
          setPortraits((prev) => ({ ...prev, ...map }))
        }
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [castMissingKey])
  const castWithAvatars: Credit[] = castList.map((c) =>
    c.avatar ? c : { ...c, avatar: portraits[c.name] || '' }
  )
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
    navigate(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/${li}/${ep}${q}`, {
      state: { fromDetail: true }
    })
  }

  const intro = tidyText(db?.intro ?? '') || tidyText(detail.content)
  const bg = db?.pic || detail.pic
  const year = db?.year || detail.year
  const countries = db?.countries?.length ? db.countries.join(' / ') : detail.area
  const genres = db?.genres?.length ? db.genres.join(' / ') : detail.typeName
  const runtime = db?.durations?.[0] || ''
  const hasRating = Boolean(db?.rating) || Boolean(meta?.tomato?.critics)
  const cmtSources = Array.from(new Set(comments.map((c) => c.source || '豆瓣')))
  const shownComments =
    cmtSource === '全部' ? comments : comments.filter((c) => (c.source || '豆瓣') === cmtSource)

  async function openActor(person: Credit): Promise<void> {
    setActorOpen(true)
    setActorQuery(person.name)
    setActorSeed(person)
    setActorInfo(null)
    setActorLoading(true)
    try {
      const info = await window.api.meta.actor(person.id || '', person.name, person.latin || '')
      if (info) setActorInfo(info)
    } catch {
      /* ignore */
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

          {db?.id ? (
            <div className="detail-dbmark" aria-label="同步到豆瓣">
              <span className="detail-dbmark-label">豆瓣标记</span>
              <div className="seg seg-sm" role="group" aria-label="豆瓣观影状态">
                {DB_MARK_OPTS.map((o) => {
                  const active = dbMark === o.key
                  return (
                    <button
                      key={o.key}
                      type="button"
                      className={active ? 'on' : ''}
                      disabled={dbMarkBusy || dbMark === null}
                      title={active ? '再点一次清除豆瓣标记' : `同步到豆瓣「${o.label}」`}
                      onClick={() => void applyDbMark(active ? 'none' : o.key)}
                    >
                      {o.label}
                    </button>
                  )
                })}
              </div>
              {dbMark === null && !dbMarkErr ? (
                <span className="muted fs-12 detail-dbmark-note">
                  <span className="dl-spin" /> 读取豆瓣状态…
                </span>
              ) : null}
              {dbMarkBusy ? (
                <span className="muted fs-12 detail-dbmark-note">
                  <span className="dl-spin" /> 正在同步到豆瓣…
                </span>
              ) : null}
              {dbMarkNeedLogin ? (
                <button type="button" className="link-btn" onClick={() => void loginDouban()}>
                  登录豆瓣
                </button>
              ) : null}
              {dbMarkErr && !dbMarkNeedLogin ? (
                <span className="muted fs-12 detail-dbmark-note">{dbMarkErr}</span>
              ) : null}
              {dbMark && saved ? (
                <span className="detail-dbmark-prog" title="匹配到本机播放记录">
                  本地进度：{savedEp}
                  {savedPct > 0 ? ` · ${savedPct}%` : ''}
                </span>
              ) : null}
            </div>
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
              onClick={() => void onToggleFavorite()}
            >
              <Icon name="star" size={16} /> {faved ? (hiddenSite ? '已私藏' : '已收藏') : hiddenSite ? '私藏' : '收藏'}
            </button>
            {followable ? (
              <button
                type="button"
                className={`btn btn-lg btn-follow${follow ? ' is-following' : ''}${
                  follow && followHasUpdate(follow) ? ' has-update' : ''
                }`}
                title={follow ? '点击取消追剧' : '有新集时提醒我'}
                onClick={() => void onToggleFollow()}
              >
                <Icon name={follow ? 'check' : 'bell'} size={16} />
                {follow ? `已追剧 · ${latestEpisodeText(follow)}` : '追剧'}
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-lg"
              onClick={() => {
                setCmtOpen(true)
                document.getElementById('detail-comments')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }}
            >
              <Icon name="chat" size={16} /> 短评 {comments.length ? comments.length : ''}
            </button>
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
                    `/play/${encodeURIComponent(s)}/${encodeURIComponent(v)}/${li}/0${q}`,
                    { state: { fromDetail: true } }
                  )
                }
              }}
            >
              {linesLoading && allLines.length <= 1 ? <option value="">正在汇总各站线路…</option> : null}
              {lineGroups.map((g) => (
                <optgroup
                  key={g.key}
                  label={`${g.list[0]?.siteName ?? ''}${g.list[0]?.current ? '（当前）' : ''}`}
                >
                  {g.list.map((it) => {
                    const p = probes[`${it.siteId}|${it.vodId}|${it.lineIndex}`]
                    const mark = p?.status === 'ok' ? '✓ ' : p?.status === 'bad' ? '✕ ' : p?.status === 'probing' ? '… ' : ''
                    return (
                      <option key={`${g.key}|${it.lineIndex}`} value={`${it.siteId}|${it.vodId}|${it.lineIndex}`}>
                        {mark}
                        {it.siteName} · {it.lineName}
                        {it.episodes ? `（${it.episodes} 集）` : ''}
                        {p?.status === 'bad' ? ' · 不可播' : ''}
                        {it.current && it.lineIndex === lineIndex ? ' · 正在看' : ''}
                      </option>
                    )
                  })}
                </optgroup>
              ))}
            </select>
            <span className="muted fs-12 line-pick-hint">
              {linesLoading
                ? '还在汇总别的站…'
                : `${allLines.length} 条线路 · ${new Set(allLines.map((x) => `${x.siteId}|${x.vodId}`)).size} 个来源`}
              {lineProbeItems.length ? (
                <>
                  {' · '}
                  {(() => {
                    const done = lineProbeItems.filter(
                      (x) => probes[x.key]?.status === 'ok' || probes[x.key]?.status === 'bad'
                    ).length
                    const ok = lineProbeItems.filter((x) => probes[x.key]?.status === 'ok').length
                    if (done < lineProbeItems.length) return `线路检测中 ${done}/${lineProbeItems.length}`
                    return ok === lineProbeItems.length
                      ? `全部 ${lineProbeItems.length} 条可播`
                      : `${ok} 条可播 / ${lineProbeItems.length} 条`
                  })()}
                </>
              ) : null}
            </span>
            <button
              type="button"
              className="btn btn-sm line-reprobe"
              title="重新检测每条线路能不能播"
              onClick={() => {
                startedProbes.current = new Set()
                setProbes({})
                setProbeTick((t) => t + 1)
              }}
            >
              重测线路
            </button>
          </div>
        ) : null}

        <div className="chip-row line-chips">
          {lines.length
            ? lines.map((l, i) => {
                const p = probes[`${siteId}|${vodId}|${i}`]
                const st = p?.status ?? 'probing'
                const statusText =
                  st === 'ok' ? '可播' : st === 'bad' ? `不可播${p?.reason ? `：${p.reason}` : ''}` : '检测中…'
                return (
                  <button
                    type="button"
                    key={`${l.name}-${i}`}
                    className={`chip line-chip is-${st}${i === lineIndex ? ' active' : ''}`}
                    title={statusText}
                    onClick={() => setLineIndex(i)}
                  >
                    <span className={`line-dot ${st}`} />
                    {lineLabel(l.name, i)} <span className="chip-count">{l.episodes.length}</span>
                  </button>
                )
              })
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
              : (
                  <div className="episode-empty">
                    <span className="muted fs-13">
                      这个片源暂时没有返回选集，可能正在重新获取；也可以在上方「全部线路」换一个来源。
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setLoading(true)
                        void window.api
                          .play(siteId, vodId)
                          .then((p) => {
                            if (p?.detail) setPayload(p)
                          })
                          .catch(() => undefined)
                          .finally(() => setLoading(false))
                      }}
                    >
                      重新加载选集
                    </button>
                  </div>
                )}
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
            {sortedOthers.map((other) => {
              const p = probes[`${other.siteId}|${other.vodId}|0`]
              const st = p?.status ?? 'idle'
              const tip =
                st === 'ok'
                  ? '可播'
                  : st === 'bad'
                    ? `不可播${p?.reason ? `：${p.reason}` : ''}`
                    : st === 'probing'
                      ? '检测中…'
                      : '未检测'
              return (
                <button
                  type="button"
                  className={`source-chip is-${st}`}
                  key={`${other.siteId}-${other.vodId}`}
                  title={tip}
                  onClick={() => {
                    const q = detail?.name ? `?n=${encodeURIComponent(detail.name)}` : ''
                    navigate(
                      `/play/${encodeURIComponent(other.siteId)}/${encodeURIComponent(other.vodId)}/0/0${q}`,
                      { state: { fromDetail: true } }
                    )
                  }}
                >
                  <span className="source-name">
                    <span className={`line-dot ${st}`} />
                    {other.siteName}
                  </span>
                  <span className="source-sub">{st === 'bad' ? '不可播' : other.remarks || '换这个源'}</span>
                </button>
              )
            })}
          </div>
        </section>
      ) : null}

      {castList.length ? (
        <section className="section cast-section">
          <div className="section-head">
            <h3 className="section-title">演职员</h3>
            <span className="section-more muted">
              资料来自豆瓣、百度百科等公开资料 · 点人看详情与代表作
            </span>
          </div>
          <div className="cast-row">
            {castWithAvatars.slice(0, 20).map((p, i) => (
              <button
                type="button"
                className="cast-item"
                key={`${p.name}-${p.role ?? ''}-${i}`}
                disabled={!p.id && !p.name}
                title={p.id ? `查看 ${p.name} 的详情与作品` : p.name}
                onClick={() => void openActor(p)}
              >
                <div className="cast-avatar">
                  <RetryImg src={p.avatar} referer={avatarReferer(p.avatar)} thumb loading="lazy" />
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

      <section className="section" id="detail-comments">
        <div className="section-head">
          <h3 className="section-title">短评</h3>
          <div className="section-actions">
            <button type="button" className="link-btn" onClick={() => setCmtOpen((v) => !v)}>
              {cmtOpen ? '收起短评' : '看热门短评'}
            </button>
            {db?.url ? (
              <button
                type="button"
                className="link-btn"
                onClick={() => void window.api.openExternal(`${db.url}comments?status=P`)}
              >
                到豆瓣看全部 →
              </button>
            ) : null}
          </div>
        </div>

        {cmtOpen ? (
          <>
            <div className="comment-tools">
              <div className="comment-sources">
                <button
                  type="button"
                  className={`chip ${cmtSource === '全部' ? 'active' : ''}`}
                  onClick={() => setCmtSource('全部')}
                >
                  全部 {comments.length}
                </button>
                {cmtSources.map((s) => (
                  <button
                    type="button"
                    key={s}
                    className={`chip ${cmtSource === s ? 'active' : ''}`}
                    onClick={() => setCmtSource(s)}
                  >
                    {s} {comments.filter((c) => (c.source || '豆瓣') === s).length}
                  </button>
                ))}
              </div>
              {cmtLoading ? <span className="muted fs-12">正在补充其他来源…</span> : null}
            </div>
            {shownComments.length ? (
              <div className="comment-list">
                {shownComments.map((c, i) => (
                  <div className="comment-item" key={`${c.source || '豆瓣'}-${c.user}-${i}`}>
                    <div className="comment-avatar">
                      <RetryImg src={c.avatar} referer={avatarReferer(c.avatar)} thumb loading="lazy" />
                      <span>{c.user.slice(0, 1)}</span>
                    </div>
                    <div className="comment-body">
                      <div className="comment-head">
                        <span className="comment-source" data-source={c.source || '豆瓣'}>
                          {c.source || '豆瓣'}
                        </span>
                        <span className="comment-user">{c.user}</span>
                        {c.rating ? (
                          <span className="comment-stars">
                            {starsOf(c.rating <= 5 ? c.rating * 2 : c.rating)}
                          </span>
                        ) : null}
                        {c.votes ? <span className="comment-votes">👍 {c.votes}</span> : null}
                      </div>
                      <p className="comment-text">{c.text}</p>
                    </div>
                  </div>
                ))}
              </div>
            ) : cmtLoading ? (
              <p className="muted fs-13">正在加载短评…</p>
            ) : (
              <p className="muted fs-13">暂时还没有从豆瓣、猫眼等平台抓到这部片的短评。</p>
            )}
          </>
        ) : (
          <p className="muted fs-13">
            汇总豆瓣、猫眼等平台的热门短评
            {db?.ratingCount ? `（豆瓣 ${countText(db.ratingCount)}）` : ''}，点「看热门短评」展开。
          </p>
        )}
      </section>

      {actorOpen ? (
        <div className="actor-mask" onClick={() => setActorOpen(false)}>
          <div className="actor-modal" role="dialog" aria-modal="true" aria-label="演员详情" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="actor-close" aria-label="关闭演员详情" onClick={() => setActorOpen(false)}>
              <Icon name="close" size={18} />
            </button>
            <div className="actor-head">
              <div className="actor-avatar-big">
                <RetryImg
                  src={actorInfo?.avatar || actorSeed?.avatar}
                  referer={avatarReferer(actorInfo?.avatar || actorSeed?.avatar)}
                  thumb
                />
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
                    ? '正在读取影人资料与代表作…'
                    : actorInfo
                      ? `资料来自${actorInfo.source || '公开资料'}${actorInfo.works.length ? ` · 代表作 ${actorInfo.works.length} 部` : ''}`
                      : '暂时没有在豆瓣、百度百科等公开资料里匹配到这位影人。'}
                </p>
              </div>
            </div>
            {actorInfo?.bio ? <p className="actor-bio">{actorInfo.bio}</p> : null}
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
                        <RetryImg src={w.pic} thumb loading="lazy" />
                        {!w.pic ? <span className="actor-work-fallback">{w.title.slice(0, 1)}</span> : null}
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
                <p className="muted fs-13">公开资料里暂时没有给出这位影人的作品列表。</p>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
