import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { CatKey, RatingHint, SiteCatKey, TodayPicks, Vod } from '@shared/types'
import {
  EMPTY_CAT_FILTER,
  REGION_FILTER_OPTIONS,
  YEAR_FILTER_OPTIONS,
  catFilterActive,
  catFilterCount,
  catFilterSummary,
  genreFilterOptions,
  isFilterCat
} from '@shared/catfilter'
import type { CatFilter } from '@shared/catfilter'
import { isAdult } from '@shared/adult'
import { curatedRank } from '@shared/curated'
import { VodCard } from '@/components/VodCard'
import { TodayHero } from '@/components/TodayHero'
import { HomeShowcase } from '@/components/HomeShowcase'
import { RankBoards, hasRankBoards } from '@/components/RankBoards'
import { Icon } from '@/components/Icon'
import { McuTimelineDialog, MCU_TIMELINE_SOURCE_URL } from '@/components/McuTimelineDialog'
import { DcTimelineDialog, DC_TIMELINE_SOURCE_URL } from '@/components/DcTimelineDialog'
import { primeRatings, refreshDoubanWatched, toast, useStore } from '@/store'
import { metaKeyOf } from '@/lib/rating'
import { imgUrl } from '@/lib/img'
import { useDoubanFilter } from '@/lib/doubanFilter'
import { IpCategory } from './IpCategory'
import marvelLogo from '@/assets/marvel-logo.svg'
import dcLogo from '@/assets/dc-logo.svg'

type TabKey = CatKey | 'picks'

const CHIPS: { key: TabKey; label: string }[] = [
  { key: 'picks', label: '精选口碑好片' },
  { key: 'movie', label: '电影' },
  { key: 'tv', label: '剧集' },
  { key: 'show', label: '综艺' },
  { key: 'anime', label: '动漫' },
  { key: 'doc', label: '纪录片' },
  { key: 'marvel', label: '漫威' },
  { key: 'dc', label: 'DC' }
]

/** 有「今日精选」大幅 Hero 的页签：首页精选页 + 五个内容分类 */
const HERO_TABS = new Set<TabKey>(['picks', 'movie', 'tv', 'show', 'anime', 'doc'])
const HERO_EYEBROW: Partial<Record<TabKey, string>> = {
  picks: '今日精选',
  movie: '电影 · 今日精选',
  tv: '剧集 · 今日精选',
  show: '综艺 · 今日精选',
  anime: '动漫 · 今日精选',
  doc: '纪录片 · 今日精选'
}

/** 隐藏分类：平时不出现，连续快速点「电影 / DC」5 次才解锁显示 */
const ETHICS_CHIP: { key: TabKey; label: string } = { key: 'ethics', label: '伦理片' }
const ETHICS_KEY = 'moviesmx.cat.ethics'
/** 解锁后显示 5 分钟，到点自动隐藏 */
const ETHICS_TTL = 5 * 60_000

function readEthicsUntil(): number {
  try {
    const n = Number(localStorage.getItem(ETHICS_KEY) || 0)
    if (Number.isFinite(n) && n > Date.now()) return n
    localStorage.removeItem(ETHICS_KEY)
  } catch {
    /* ignore */
  }
  return 0
}

/** 漫威 / DC 走本地规则表的片池，不走站点分类接口 */
const IP_KEYS = new Set<TabKey>(['marvel', 'dc'])
const isIp = (k: TabKey): k is 'marvel' | 'dc' => IP_KEYS.has(k)
const isEthicsKey = (k: TabKey): boolean => k === 'movie' || k === 'dc'

/**
 * 推荐档的会话种子：每次开软件换一个。
 * 片单本身由主进程打散（不同启动取队列的不同段），这里再把同一档里
 * 的排列打散一次，所以既不会永远是同一屏，也不会把低分片顶到前面。
 */
let SESSION_SEED = Math.floor(Math.random() * 2 ** 31)

function hashKey(s: string, seed: number): number {
  let h = (seed ^ 0x811c9dc5) >>> 0
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

const LAST_KEY = 'moviesmx.cat'

interface FeedEntry {
  items: Vod[]
  hasMore: boolean
  at: number
}

/**
 * 五个分类的首屏常驻内存：软件一开就按顺序摸一遍，
 * 之后切分类直接出图，不用先看一屏骨架再等 IPC。
 */
const FEED_CACHE = new Map<CatKey, FeedEntry>()
/** 片单本身一天之内不会变多少，留 6 小时；过期也只是不直接铺，照样会重新拉 */
const FEED_TTL = 6 * 60 * 60_000
const FEED_LS = 'moviesmx.feed.'
const WARM_KEYS: CatKey[] = ['movie', 'tv', 'show', 'anime', 'doc']

let warmStarted = false

/** 上次开软件时抓到的片单，重启也能接着用 */
function readFeed(key: CatKey): FeedEntry | null {
  try {
    const raw = localStorage.getItem(FEED_LS + key)
    if (!raw) return null
    const db = JSON.parse(raw) as FeedEntry
    if (!Array.isArray(db?.items) || !db.items.length) return null
    if (!db.at || Date.now() - db.at > FEED_TTL) return null
    // 老缓存里可能存着成人/擦边片，读回来先清一遍；伦理片分类本身按分类放行
    const items = db.items.filter((v) => v && (key === 'ethics' || !isAdult(v)))
    if (!items.length) return null
    return { items, hasMore: db.hasMore, at: db.at }
  } catch {
    return null
  }
}

function writeFeed(key: CatKey, entry: FeedEntry): void {
  try {
    localStorage.setItem(FEED_LS + key, JSON.stringify(entry))
  } catch {
    /* 配额满了就算了，内存里那份还在 */
  }
}

function hydrateFeeds(): void {
  for (const key of WARM_KEYS) {
    if (FEED_CACHE.has(key)) continue
    const hit = readFeed(key)
    if (hit) FEED_CACHE.set(key, hit)
  }
}

// 模块一加载就把上次的片单读回来，别等任何 effect 排到
hydrateFeeds()

/** 预取用的 Image 对象要留着引用：GC 掉了 Chromium 有时会中止还没下完的请求 */
const KEEP_IMGS: HTMLImageElement[] = []

/** 分类首屏的封面也顺手预取：主进程后台落缓存 + 渲染层提前解码，切页/切分类都不断流 */
function prefetchPics(items: Vod[], limit: number): void {
  const urls: string[] = []
  for (const v of items.slice(0, limit)) {
    const pic = String(v.pic ?? '')
    if (!/^https?:\/\//i.test(pic)) continue
    urls.push(pic)
    const im = new Image()
    im.decoding = 'async'
    im.src = imgUrl(pic, undefined, true)
    KEEP_IMGS.push(im)
  }
  if (KEEP_IMGS.length > 400) KEEP_IMGS.splice(0, KEEP_IMGS.length - 400)
  // 主进程用原图落盘：即使马上切到直播页，后台下载也不会被渲染层卸载打断
  try {
    void window.api.coverPrefetch?.(urls)
  } catch {
    /* ignore */
  }
}

let picksWarmStarted = false
/** 开机后台把默认首页「精选口碑好片」的片单和整屏海报一起拉好（不依赖首页组件是否还挂着） */
function warmPicksFeed(): void {
  if (picksWarmStarted) return
  picksWarmStarted = true
  void window.api
    .curatedMix(30, 0)
    .then((list) => {
      const ok = (list ?? []).filter((v) => v && v.pic && !isAdult(v))
      if (!ok.length) {
        picksWarmStarted = false
        return
      }
      prefetchPics(ok, ok.length)
      void primeRatings(ok.map((v) => ({ name: v.name, year: v.year ?? '', sub: v.sub ?? '' })))
    })
    .catch(() => {
      picksWarmStarted = false
    })
}

/** 后台分类只让主进程悄悄落缓存：不额外占浏览器连接，把首屏连接留给当前首页海报 */
function prefetchPicsBehind(items: Vod[], limit: number): void {
  const urls: string[] = []
  for (const v of items.slice(0, limit)) {
    const pic = String(v.pic ?? '')
    if (/^https?:\/\//i.test(pic)) urls.push(pic)
  }
  try {
    void window.api.coverPrefetch?.(urls)
  } catch {
    /* ignore */
  }
}

/** 摸一个分类：有缓存就只补封面预取，没缓存才真去拉；失败隔 20 秒再来，最多三次 */
function warmOne(key: CatKey, tries = 0): void {
  const hit = FEED_CACHE.get(key)
  if (hit && Date.now() - hit.at < FEED_TTL) {
    prefetchPicsBehind(hit.items, 18)
    return
  }
  void window.api
    .categoryFeed(key as SiteCatKey, 0)
    .then((res) => {
      if (!res.items.length) return
      const entry: FeedEntry = { items: res.items, hasMore: res.hasMore, at: Date.now() }
      FEED_CACHE.set(key, entry)
      writeFeed(key, entry)
      prefetchPicsBehind(res.items, 18)
      void primeRatings(
        res.items.map((v) => ({ name: v.name, year: v.year ?? '', sub: v.sub ?? '' }))
      )
    })
    .catch(() => {
      if (tries >= 2) return
      window.setTimeout(() => warmOne(key, tries + 1), 20_000)
    })
}

/** 启动预热：错开一点慢慢取，别把采集站和封面一起打满 */
export function warmCategoryFeeds(): void {
  if (warmStarted) return
  warmStarted = true
  hydrateFeeds()
  warmPicksFeed()
  WARM_KEYS.forEach((key, i) => {
    window.setTimeout(() => warmOne(key), 1400 + i * 900)
  })
}

/**
 * 排序只认豆瓣和烂番茄：豆瓣分优先，没有就按 10 分制折算烂番茄。
 * 片源自带的 score 不参与——各站打分口径混乱，会把莫名其妙的片顶到前排。
 */
function scoreOf(v: Vod, ratings: Record<string, RatingHint>): number {
  const h = ratings[metaKeyOf(v.name, v.year ?? '')]
  if (!h) return -1
  if (typeof h.douban === 'number') return h.douban
  if (typeof h.tomato === 'number') return h.tomato / 10
  return -1
}

export function Categories(): JSX.Element {
  // 分类写进地址栏：进详情再返回（或鼠标侧键后退）时回到原分类；
  // 直接打开软件没有 ?cat= 时仍然默认进「精选口碑好片」。
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const subs = useStore((s) => s.subs)
  const ready = useStore((s) => s.ready)
  const activeSiteCount = useMemo(
    () =>
      subs.reduce(
        (n, sub) =>
          sub.hidden || !sub.enabled
            ? n
            : n + (sub.sites ?? []).filter((s) => s.enabled !== false).length,
        0
      ),
    [subs]
  )
  const noSources = ready && activeSiteCount === 0
  const rawCat = searchParams.get('cat')
  const cat: TabKey =
    CHIPS.some((c) => c.key === rawCat) || rawCat === 'ethics' ? (rawCat as TabKey) : 'picks'
  const selectCat = useCallback(
    (next: TabKey): void => {
      setSearchParams(
        (prev) => {
          const p = new URLSearchParams(prev)
          if (next === 'picks') p.delete('cat')
          else p.set('cat', next)
          return p
        },
        { replace: true }
      )
    },
    [setSearchParams]
  )
  const [items, setItems] = useState<Vod[]>([])
  const [loading, setLoading] = useState(false)
  const [busyShuffle, setBusyShuffle] = useState(false)
  const [hasMore, setHasMore] = useState(true)
  const [err, setErr] = useState('')
  const filterCat = isFilterCat(cat) ? cat : null
  const [filter, setFilter] = useState<CatFilter>(() => ({ ...EMPTY_CAT_FILTER }))
  const [filterOpen, setFilterOpen] = useState(false)
  const [ipMenu, setIpMenu] = useState<{ x: number; y: number; kind: 'marvel' | 'dc' } | null>(null)
  const [mcuTlOpen, setMcuTlOpen] = useState(false)
  const [dcTlOpen, setDcTlOpen] = useState(false)
  useEffect(() => {
    if (!ipMenu) return
    const close = (): void => setIpMenu(null)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [ipMenu])
  const filterRef = useRef<CatFilter>({ ...EMPTY_CAT_FILTER })
  const filterWrapRef = useRef<HTMLDivElement>(null)
  const filterCount = filterCat ? catFilterCount(filter) : 0
  const filterOn = !!filterCat && catFilterActive(filter)
  const filterSummary = filterCat ? catFilterSummary(filterCat, filter) : []
  const ratings = useStore((s) => s.ratings)
  const settings = useStore((s) => s.settings)
  const { active: hideWatched, isWatched } = useDoubanFilter()
  // 首页开着「隐藏看过」时，进首页/切页签都跟主进程对一次（详情页改过标记也能马上生效）
  useEffect(() => {
    if (settings.doubanHideWatched) void refreshDoubanWatched()
  }, [settings.doubanHideWatched, cat])
  const [ethicsUntil, setEthicsUntil] = useState<number>(readEthicsUntil)
  const ethicsUnlocked = ethicsUntil > Date.now()
  const ethicsClickRef = useRef({ n: 0, at: 0 })

  /* 伦理片只解锁 5 分钟，到点自动收回并隐藏页签 */
  useEffect(() => {
    if (!ethicsUntil) return
    const left = ethicsUntil - Date.now()
    const expire = (): void => {
      try {
        localStorage.removeItem(ETHICS_KEY)
      } catch {
        /* ignore */
      }
      setEthicsUntil(0)
    }
    if (left <= 0) {
      expire()
      return
    }
    const timer = window.setTimeout(expire, left)
    return () => window.clearTimeout(timer)
  }, [ethicsUntil])

  /* 首页自定义：模块开关决定显示哪些页签（设置里关掉的就不出现在分类栏） */
  const chips = useMemo(() => {
    const base = CHIPS.filter((c) => {
      // 精选口碑好片是默认首页，始终保留
      if (c.key === 'picks') return true
      if (c.key === 'marvel' || c.key === 'dc') return settings.modIp !== false
      return true
    })
    return ethicsUnlocked ? [...base, ETHICS_CHIP] : base
  }, [settings.modIp, ethicsUnlocked])

  // 当前页签被关掉了就落到「电影」，别停在一个看不见的分区上
  useEffect(() => {
    if (!chips.some((c) => c.key === cat)) selectCat('movie')
  }, [chips, cat, selectCat])

  /**
   * 漫威 / DC 两块常驻：切换只切可见性，不卸组件。
   * 一卸一挂封面就得从磁盘重读一遍，中间会闪一整屏灰块，看着像作品丢了。
   * 第一次进到这两类里才挂，挂上就不拆了。
   */
  const [ipOn, setIpOn] = useState(() => settings.modIp !== false)
  useEffect(() => {
    if (isIp(cat) || settings.modIp !== false) setIpOn(true)
  }, [cat, settings.modIp])

  const pageRef = useRef(0)
  const seqRef = useRef(0)
  const busyRef = useRef(false)
  const hasMoreRef = useRef(true)
  const catRef = useRef<TabKey>(cat)
  const sentinel = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  /* 分类栏渲染到 Layout 的 #catbar-host（在滚动容器外），首帧渲染时宿主还没挂到 DOM，挂载后再取 */
  const [barHost, setBarHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    setBarHost(document.getElementById('catbar-host'))
  }, [])
  /** 采集站回空的自动重试次数，换分类或成功一次就归零 */
  const emptyTries = useRef(0)

  /**
   * 换一批：主进程换个种子重新选组合，本地的片单缓存和交付顺序一起作废，
   * 这样点一下就是另一批片，而不是同一批换个排法。
   */
  async function reshuffle(): Promise<void> {
    setBusyShuffle(true)
    try {
      await window.api.categoryReseed()
      SESSION_SEED = Math.floor(Math.random() * 2 ** 31)
      setSeed(SESSION_SEED)
      if (cat === 'picks') {
        setMixSalt((n) => n + 1)
        return
      }
      if (!filterOn) {
        FEED_CACHE.delete(cat)
        try {
          localStorage.removeItem(FEED_LS + cat)
        } catch {
          /* 删不掉也无所谓，内存里那份已经没了 */
        }
      }
      setItems([])
      pageRef.current = 0
      hasMoreRef.current = true
      await load(cat, 0, true)
    } finally {
      setBusyShuffle(false)
    }
  }

  const load = useCallback(async (target: CatKey, next: number, reset: boolean): Promise<void> => {
    if (isIp(target) || (target as string) === 'picks') return
    const siteCat = target as SiteCatKey
    const activeFilter =
      isFilterCat(target) && catFilterActive(filterRef.current) ? filterRef.current : undefined
    const filtered = !!activeFilter
    // 换分类时新请求直接顶掉旧的；同分类滚动时不允许并发
    if (!reset && busyRef.current) return
    if (!reset && !hasMoreRef.current) return
    // 首屏有内存缓存：先把图铺上，再静默刷新第一页；筛选结果不进普通分类缓存
    if (reset && !filtered) {
      const hit = FEED_CACHE.get(target)
      if (hit && Date.now() - hit.at < FEED_TTL && hit.items.length) {
        setItems(hit.items)
        hasMoreRef.current = hit.hasMore
        setHasMore(hit.hasMore)
        pageRef.current = 0
      }
    }
    const seq = ++seqRef.current
    busyRef.current = true
    setLoading(true)
    setErr('')
    try {
      const res = await window.api.categoryFeed(siteCat, next, activeFilter)
      if (seq !== seqRef.current) return
      /*
       * 采集站偶尔整个回空（限流、抽风）。以前这里直接 setItems([])，
       * 屏幕上已经铺好的卡片会瞬间全清掉，看着就像「卡片全丢了、加载不出来」。
       * 现在只要有旧片单就留着，并自动再试两次，别让用户盯着空页。
       * 带筛选条件时不自动重试：空结果就是当前条件下没有片，交给空状态引导重置。
       */
      if (reset && !res.items.length) {
        if (filtered) {
          emptyTries.current = 0
          pageRef.current = 0
          hasMoreRef.current = false
          setHasMore(false)
          setItems([])
          return
        }
        if (emptyTries.current < 2) {
          emptyTries.current += 1
          setErr('这个分类这会儿没返回片子，正在自动重试…')
          window.setTimeout(() => {
            void load(target, 0, true)
          }, 900 * emptyTries.current)
        } else {
          emptyTries.current = 0
          setErr('这个分类暂时没抓到片，换个分类或点重试')
        }
        return
      }
      emptyTries.current = 0
      if (reset && res.items.length && !filtered) {
        const entry: FeedEntry = { items: res.items, hasMore: res.hasMore, at: Date.now() }
        FEED_CACHE.set(target, entry)
        writeFeed(target, entry)
      }
      setItems((prev) => {
        if (reset) return res.items
        const seen = new Set(prev.map((v) => `${v.siteId}-${v.vodId}`))
        return [...prev, ...res.items.filter((v) => !seen.has(`${v.siteId}-${v.vodId}`))]
      })
      pageRef.current = next
      hasMoreRef.current = res.hasMore
      setHasMore(res.hasMore)
    } catch (e) {
      if (seq !== seqRef.current) return
      setErr(`加载失败：${(e as Error).message}`)
    } finally {
      if (seq === seqRef.current) {
        busyRef.current = false
        setLoading(false)
      }
    }
  }, [])

  const applyFilter = (patch: Partial<CatFilter>): void => {
    const next: CatFilter = { ...filterRef.current, ...patch }
    if (
      next.year === filterRef.current.year &&
      next.region === filterRef.current.region &&
      next.genre === filterRef.current.genre
    ) {
      return
    }
    filterRef.current = next
    setFilter(next)
    if (!isFilterCat(cat)) return
    setErr('')
    setItems([])
    setHasMore(true)
    setLoading(true)
    pageRef.current = 0
    hasMoreRef.current = true
    emptyTries.current = 0
    const box = document.querySelector('.app-content')
    if (box) box.scrollTop = 0
    void load(cat, 0, true)
  }

  const resetFilter = (): void => {
    applyFilter({ ...EMPTY_CAT_FILTER })
  }

  useEffect(() => {
    if (!filterOpen) return
    const onDown = (e: PointerEvent): void => {
      const wrap = filterWrapRef.current
      if (wrap && e.target instanceof Node && !wrap.contains(e.target)) setFilterOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setFilterOpen(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [filterOpen])

  // 换分类：有内存缓存就直接铺上（不闪骨架），没有才清空等新的一页
  useEffect(() => {
    catRef.current = cat
    localStorage.setItem(LAST_KEY, cat)
    const emptyFilter = { ...EMPTY_CAT_FILTER }
    filterRef.current = emptyFilter
    setFilter(emptyFilter)
    setFilterOpen(false)
    hasMoreRef.current = true
    pageRef.current = 0
    emptyTries.current = 0
    // 换分类回到顶部：不然上个分类滚到的位置会带到新列表中间，
    // 一进来就是一屏没有封面的中段，看着像内容丢了
    const box = document.querySelector('.app-content')
    if (box) box.scrollTop = 0
    if (cat === 'picks') {
      setItems([])
      setErr('')
      return
    }
    const hit = FEED_CACHE.get(cat)
    const fresh = hit && Date.now() - hit.at < FEED_TTL && hit.items.length > 0
    setItems(fresh ? hit.items : [])
    setHasMore(fresh ? hit.hasMore : true)
    setErr('')
    void load(cat, 0, true)
  }, [cat, load])

  /* ---------------- 精选口碑好片：整页名作墙 ---------------- */

  const [mix, setMix] = useState<Vod[]>([])
  const [mixLoading, setMixLoading] = useState(false)
  const [mixErr, setMixErr] = useState('')
  const [mixSalt, setMixSalt] = useState(0)
  const [hero, setHero] = useState<TodayPicks | null>(null)
  const [heroLoading, setHeroLoading] = useState(false)
  const heroCache = useRef(new Map<TabKey, TodayPicks>())
  const MIX_N = 30

  // 今日精选独立于「换一批」：同一天固定主题和 5 部片，剧照补齐后再静默刷新一次
  useEffect(() => {
    if (!HERO_TABS.has(cat)) {
      setHero(null)
      setHeroLoading(false)
      return
    }
    let live = true
    let timer = 0
    let tries = 0
    const cached = heroCache.current.get(cat)
    setHero(cached ?? null)
    setHeroLoading(!cached)
    const key = cat
    const load = async (): Promise<void> => {
      try {
        const res =
          key === 'picks' ? await window.api.todayPicks() : await window.api.categoryHero(key)
        if (!live) return
        if (res?.items.length) heroCache.current.set(key, res)
        setHero(res)
        setHeroLoading(false)
        const missing = res?.items.filter((it) => !it.still).length ?? 0
        if (missing > 0 && tries < 4) {
          tries++
          timer = window.setTimeout(() => void load(), 4200)
        }
      } catch {
        if (live) setHeroLoading(false)
      }
    }
    void load()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [cat])

  useEffect(() => {
    if (cat !== 'picks') return
    let live = true
    let retryTimer = 0
    setMixLoading(true)
    setMixErr('')
    const bail = window.setTimeout(() => {
      if (live) setMixLoading(false)
    }, 30_000)

    const run = async (attempt: number): Promise<void> => {
      try {
        const list = await window.api.curatedMix(MIX_N, mixSalt)
        if (!live) return
        const ok = (list ?? []).filter((v) => v && v.pic && !isAdult(v))
        if (ok.length) {
          setMix(ok)
          prefetchPics(ok, ok.length)
          setMixErr('')
          setMixLoading(false)
          return
        }
        // 采集站偶尔一起抽风回空：自动再试两次，别让首页直接空着等用户切分类
        if (attempt < 2) {
          retryTimer = window.setTimeout(() => {
            if (live) void run(attempt + 1)
          }, 800 + attempt * 600)
          return
        }
        setMixErr('这一批没搜到，点「换一批」再试试')
        setMixLoading(false)
      } catch (e) {
        if (!live) return
        if (attempt < 2) {
          retryTimer = window.setTimeout(() => {
            if (live) void run(attempt + 1)
          }, 800 + attempt * 600)
          return
        }
        setMixErr(`抓取失败：${(e as Error).message}`)
        setMixLoading(false)
      }
    }
    void run(0)
    return () => {
      live = false
      window.clearTimeout(bail)
      window.clearTimeout(retryTimer)
    }
  }, [cat, mixSalt])

  // 名作墙先把评分点亮，卡片上能直接看到豆瓣分
  useEffect(() => {
    if (!mix.length) return
    void primeRatings(mix.map((v) => ({ name: v.name, year: v.year ?? '', sub: v.sub ?? '' })))
  }, [mix])

  // 片单到手先把已缓存的豆瓣/番茄角标一次点亮（只读内存，秒回）
  useEffect(() => {
    if (!items.length) return
    void primeRatings(items.map((v) => ({ name: v.name, year: v.year ?? '', sub: v.sub ?? '' })))
  }, [items])

  /* 分类页固定使用推荐排序：本地按评分分档，评分陆续回来会自己往前挪，不用重新抓片单 */
  const [seed, setSeed] = useState(SESSION_SEED)
  const visibleItems = useMemo(
    () => (hideWatched ? items.filter((v) => !isWatched(v)) : items),
    [items, hideWatched, isWatched]
  )
  const visibleMix = useMemo(
    () => (hideWatched ? mix.filter((v) => !isWatched(v)) : mix),
    [mix, hideWatched, isWatched]
  )
  const visibleHero = useMemo(() => {
    if (!hero) return null
    if (!hideWatched) return hero
    return {
      ...hero,
      items: hero.items.filter((it) => !isWatched({ ...it.vod, doubanId: it.doubanId }))
    }
  }, [hero, hideWatched, isWatched])
  const shown = useMemo(() => {
    /*
     * 推荐档：前 72 条按豆瓣分分四档（≥7.5 / 6.5-7.5 / 有分但更低 / 没查到分），
     * 档内用会话种子打散。所以「前排一定是好片」这件事是稳的，
     * 但每次打开具体哪几部、什么顺序都不一样。之后的条目保持原序，滚动时不会乱跳。
     */
    const HEAD = 72
    const head = visibleItems.slice(0, HEAD)
    const tail = visibleItems.slice(HEAD)
    const arr = head.map((v, i) => {
      const s = scoreOf(v, ratings)
      // 口碑片单里的片单列一档，永远压在其他片前面，档内按片单排名（越出名越靠前）
      const cr = curatedRank(v.name)
      if (cr >= 0) return { v, tier: -1, s: 10, k: cr }
      const tier = s < 0 ? 3 : s >= 7.5 ? 0 : s >= 6.5 ? 1 : 2
      return { v, tier, s, k: hashKey(`${v.siteId}-${v.vodId}`, seed + i) }
    })
    // 同档里评分高的在前；同分再用种子打散，所以每次打开顺序略有不同但前排都是高分
    arr.sort((a, b) => (a.tier !== b.tier ? a.tier - b.tier : b.s !== a.s ? b.s - a.s : a.k - b.k))
    return [...arr.map((x) => x.v), ...tail]
  }, [visibleItems, ratings, seed])

  // 触底再拉一页
  useEffect(() => {
    if (isIp(cat) || cat === 'picks') return
    const el = sentinel.current
    if (!el) return
    const root = document.querySelector('.app-content')
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !busyRef.current && hasMoreRef.current) {
          void load(catRef.current as CatKey, pageRef.current + 1, false)
        }
      },
      { root, rootMargin: '600px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [load])

  /*
   * 分类栏吸顶的高度要喂给下面的漫威/DC 筛选行，
   * 让它俩接在一起而不是叠在一起，窄窗口下分类换行也不会错位。
   */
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

  const clickChip = (key: TabKey): void => {
    const now = Date.now()
    if (isEthicsKey(key)) {
      if (!ethicsUnlocked) {
        const ref = ethicsClickRef.current
        const n = now - ref.at <= 2500 ? ref.n + 1 : 1
        ref.n = n
        ref.at = now
        if (n >= 5) {
          ref.n = 0
          const until = Date.now() + ETHICS_TTL
          try {
            localStorage.setItem(ETHICS_KEY, String(until))
          } catch {
            /* 存不了就只在本轮短时生效 */
          }
          setEthicsUntil(until)
        }
      }
    } else {
      ethicsClickRef.current.n = 0
    }
    if (key !== cat) selectCat(key)
  }

  const catBar = (
    <div className="cat-bar" ref={barRef}>
        <div className="chip-row" role="tablist" aria-label="片源分类">
          {chips.map((c) => {
            if (c.key === 'marvel' || c.key === 'dc') {
              const active = cat === c.key
              const title = c.key === 'marvel' ? '漫威宇宙' : 'DC宇宙'
              return (
                <button
                  key={c.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  title={title}
                  aria-label={title}
                  className={`chip-ip is-${c.key}${active ? ' active' : ''}`}
                  onClick={() => clickChip(c.key)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    const w = 236
                    const h = 104
                    setIpMenu({
                      x: Math.max(8, Math.min(e.clientX, window.innerWidth - w - 8)),
                      y: Math.max(8, Math.min(e.clientY, window.innerHeight - h - 8)),
                      kind: c.key as 'marvel' | 'dc'
                    })
                  }}
                >
                  {c.key === 'marvel' ? (
                    <img className="chip-ip-mark" src={marvelLogo} alt="" />
                  ) : (
                    <span className="chip-ip-dc">
                      <img src={dcLogo} alt="" />
                    </span>
                  )}
                </button>
              )
            }
            return (
              <button
                key={c.key}
                type="button"
                role="tab"
                aria-selected={cat === c.key}
                className={`chip${cat === c.key ? ' active' : ''}`}
                onClick={() => clickChip(c.key)}
              >
                {c.label}
              </button>
            )
          })}
        </div>
        <div className={`cat-tools${cat === 'picks' ? ' picks-tools' : ''}${isIp(cat) ? ' ip-cat-tools' : ''}`}>
          {cat === 'picks' ? (
            <>
              {mix.length ? <span className="cat-count">{mix.length} 部</span> : null}
              <button
                type="button"
                className="btn btn-sm cat-shuffle"
                title="换一批：从五个榜单里重新抽一屏名作"
                disabled={mixLoading}
                onClick={() => setMixSalt((n) => n + 1)}
              >
                {mixLoading ? <span className="spin" /> : <Icon name="refresh" size={12} />}{' '}
                {mixLoading ? (mix.length ? '换一批中…' : '正在加载…') : '换一批'}
              </button>
            </>
          ) : isIp(cat) ? (
            <div id="ip-catbar-slot" className="ip-catbar-slot" />
          ) : (
            <>
              {items.length ? (
                <span className="cat-count">
                  {filterOn ? `已筛选 · ${items.length}${hasMore ? '+' : ''} 部` : `${items.length} 部`}
                </span>
              ) : null}
              {filterCat ? (
                <div className="cf-wrap" ref={filterWrapRef}>
                  <button
                    type="button"
                    className={`btn btn-sm cf-btn${filterCount ? ' has-on' : ''}`}
                    title={filterCount ? `筛选：${filterSummary.join(' / ')}` : '筛选年份、地区、类型'}
                    aria-haspopup="dialog"
                    aria-expanded={filterOpen}
                    onClick={() => setFilterOpen((v) => !v)}
                  >
                    <Icon name="filter" size={12} /> 筛选
                    {filterCount ? <span className="cf-badge">{filterCount}</span> : null}
                  </button>
                  {filterOpen ? (
                    <div className="cf-pop" role="dialog" aria-label="筛选条件">
                      <div className="cf-head">
                        <span className="cf-title">筛选</span>
                        <span className="cf-sub">
                          {filterCount ? `已选 ${filterCount} 项` : '单选条件，可同时组合'}
                        </span>
                        <button
                          type="button"
                          className="cf-reset"
                          disabled={!filterCount}
                          onClick={resetFilter}
                        >
                          清空
                        </button>
                        <button
                          type="button"
                          className="cf-close"
                          aria-label="关闭筛选"
                          onClick={() => setFilterOpen(false)}
                        >
                          <Icon name="close" size={13} />
                        </button>
                      </div>
                      {(
                        [
                          { key: 'year' as const, label: '年份', options: YEAR_FILTER_OPTIONS },
                          { key: 'region' as const, label: '地区', options: REGION_FILTER_OPTIONS },
                          {
                            key: 'genre' as const,
                            label: '类型',
                            options: genreFilterOptions(filterCat)
                          }
                        ] as const
                      ).map((row) => (
                        <div className="cf-row" key={row.key}>
                          <span className="cf-label">{row.label}</span>
                          <div className="cf-opts">
                            {row.options.map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                className={`cf-opt${filter[row.key] === opt.value ? ' on' : ''}`}
                                onClick={() =>
                                  applyFilter({ [row.key]: opt.value } as Partial<CatFilter>)
                                }
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
              <button
                type="button"
                className="btn btn-sm cat-shuffle"
                title="换一批：重新抽一屏，评分高的照样排在前面"
                disabled={busyShuffle}
                onClick={() => void reshuffle()}
              >
                {busyShuffle ? <span className="spin" /> : <Icon name="refresh" size={12} />} 换一批
              </button>
            </>
          )}
        </div>
      </div>
  )

  const showRankMosaic =
    !noSources && cat !== 'picks' && !isIp(cat) && !filterOn && hasRankBoards(cat)

  return (
    <div
      className={`page page-cat${isIp(cat) ? ' is-ip' : ''}`}
      data-cols={settings.homeCols ? String(settings.homeCols) : undefined}
    >
      {barHost ? createPortal(catBar, barHost) : null}

      {noSources && !isIp(cat) ? (
        <div className="cat-empty cat-empty-source">
          <Icon name="folder" size={28} />
          <p className="cat-empty-title">还没有可用的视频源</p>
          <p>新版不再预置采集源，添加自己的订阅地址或导入之前的备份就能继续看片。</p>
          <div className="cat-empty-actions">
            <button type="button" className="btn btn-primary" onClick={() => navigate('/settings')}>
              去添加订阅
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                if (!window.confirm('导入会覆盖当前的订阅、收藏、历史和设置，先导出一份再导入更稳。继续吗？')) return
                void window.api.backup
                  .import()
                  .then((r) => {
                    if (!r.canceled && !r.ok) toast(`导入失败：${r.error ?? '未知原因'}`)
                  })
                  .catch((err) => toast(`导入出错了：${(err as Error).message}`))
              }}
            >
              导入备份
            </button>
          </div>
        </div>
      ) : null}

      {ipOn ? (
        <div className="ip-panes">
          {(['marvel', 'dc'] as const).map((k) => (
            <div key={k} className={`ip-pane${cat === k ? '' : ' off'}`} aria-hidden={cat !== k}>
              <IpCategory owner={k} active={cat === k} barReady={!!barHost} />
            </div>
          ))}
        </div>
      ) : null}

      {!noSources && HERO_TABS.has(cat) && !filterOn ? (
        visibleHero?.items.length ? (
          <TodayHero
          picks={visibleHero}
          eyebrow={HERO_EYEBROW[cat]}
          cat={cat}
          onPicks={(res) => {
            if (res?.items.length) heroCache.current.set(cat, res)
            setHero(res && res.items.length ? res : null)
          }}
        />
        ) : heroLoading ? (
          <div className="today-hero-skeleton" aria-hidden>
            <span className="skeleton sk-hero" />
            <div className="today-hero-skeleton-copy">
              <span className="skeleton sk-line sm" />
              <span className="skeleton sk-line lg" />
              <span className="skeleton sk-line" />
            </div>
          </div>
        ) : null
      ) : null}

      {!noSources && cat === 'picks' ? (
        <section className="picks-page" aria-label="精选口碑好片">
          <HomeShowcase>
            {visibleMix.length ? (
              visibleMix.map((vod) => <VodCard key={`mix-${vod.siteId}-${vod.vodId}`} vod={vod} eager />)
            ) : mixLoading ? (
              Array.from({ length: 12 }, (_, i) => (
                <div className="vod-card" key={`mx${i}`}>
                  <span className="skeleton sk-poster" />
                  <div className="vod-card-body">
                    <span className="skeleton sk-line" />
                  </div>
                </div>
              ))
            ) : (
              <div className="cat-empty">
                <Icon name="star" size={24} />
                <p>
                  {mixErr ||
                    (hideWatched && mix.length
                      ? '这一批片单都已标为豆瓣「看过」，已按设置隐藏，点「换一批」换一批。'
                      : '没抽到能播的名作，点右上角「换一批」')}
                </p>
                <button type="button" className="btn btn-sm" onClick={() => setMixSalt((n) => n + 1)}>
                  <Icon name="refresh" size={13} /> 换一批
                </button>
              </div>
            )}
          </HomeShowcase>
        </section>
      ) : null}

      {showRankMosaic ? (
        <RankBoards cat={cat}>
          {shown.map((vod) => (
            <VodCard key={`${vod.siteId}-${vod.vodId}`} vod={vod} />
          ))}
        </RankBoards>
      ) : null}

      {!noSources && cat !== 'picks' && !isIp(cat) && !showRankMosaic && shown.length ? (
        <div className="home-grid cat-grid">
          {shown.map((vod) => (
            <VodCard key={`${vod.siteId}-${vod.vodId}`} vod={vod} />
          ))}
        </div>
      ) : null}

      {!noSources &&
      cat !== 'picks' &&
      !isIp(cat) &&
      !shown.length &&
      items.length > 0 &&
      !loading &&
      hideWatched ? (
        <div className="cat-empty">
          <Icon name="star" size={24} />
          <p>当前页的片子都已在豆瓣标记为「看过」，已按设置隐藏。可在「豆瓣」页关闭自动隐藏。</p>
        </div>
      ) : null}

      {!noSources &&
      cat !== 'picks' &&
      !isIp(cat) &&
      !shown.length &&
      !items.length &&
      !loading &&
      !err &&
      filterOn ? (
        <div className="cat-empty">
          <Icon name="filter" size={24} />
          <p>当前筛选条件下没找到片子，换个年份、地区或类型试试。</p>
          <button type="button" className="btn btn-sm" onClick={resetFilter}>
            <Icon name="refresh" size={13} /> 重置筛选
          </button>
        </div>
      ) : null}

      {!noSources && cat !== 'picks' && !isIp(cat) && !items.length && loading ? (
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
      ) : null}

      {!noSources && cat !== 'picks' && !isIp(cat) && err ? (
        <div className="cat-empty">
          <Icon name="folder" size={24} />
          <p>{err}</p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void load(cat as CatKey, 0, true)}
          >
            <Icon name="refresh" size={13} /> 重试
          </button>
        </div>
      ) : null}

      {noSources || isIp(cat) || cat === 'picks' ? null : (
        <>
          <div className="cat-foot">
            {loading && items.length ? <span className="spin" /> : null}
            {!loading && items.length && !hasMore ? <span>到底了</span> : null}
          </div>
          <div ref={sentinel} style={{ height: 1 }} />
        </>
      )}

      {ipMenu
        ? createPortal(
            <div
              className="ctx-menu ip-ctx-menu"
              style={{ left: ipMenu.x, top: ipMenu.y }}
              onPointerDown={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.preventDefault()}
            >
              <div className="ip-ctx-title">
                {ipMenu.kind === 'marvel' ? '漫威宇宙 · Marvel' : 'DC 宇宙 · DC'}
              </div>
              {ipMenu.kind === 'marvel' ? (
                <>
                  <button
                    type="button"
                    className="ctx-item ip-ctx-item"
                    onClick={() => {
                      setIpMenu(null)
                      setMcuTlOpen(true)
                    }}
                  >
                    <Icon name="globe" size={13} />
                    官方时间线（中英对照）
                  </button>
                  <button
                    type="button"
                    className="ctx-item ip-ctx-item"
                    onClick={() => {
                      setIpMenu(null)
                      void window.api.openExternal(MCU_TIMELINE_SOURCE_URL)
                    }}
                  >
                    <Icon name="link" size={13} />
                    打开官方原网页
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="ctx-item ip-ctx-item"
                    onClick={() => {
                      setIpMenu(null)
                      setDcTlOpen(true)
                    }}
                  >
                    <Icon name="globe" size={13} />
                    DCU 时间线（粉丝整理版）
                  </button>
                  <button
                    type="button"
                    className="ctx-item ip-ctx-item"
                    onClick={() => {
                      setIpMenu(null)
                      void window.api.openExternal(DC_TIMELINE_SOURCE_URL)
                    }}
                  >
                    <Icon name="link" size={13} />
                    查看来源报道
                  </button>
                </>
              )}
            </div>,
            document.body
          )
        : null}

      <McuTimelineDialog open={mcuTlOpen} onClose={() => setMcuTlOpen(false)} />
      <DcTimelineDialog open={dcTlOpen} onClose={() => setDcTlOpen(false)} />
    </div>
  )
}
