import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { app } from 'electron'
import type {
  AllLineItem,
  AppInfo,
  AppSettings,
  CatKey,
  FavoriteItem,
  HistoryGroup,
  HistoryItem,
  HomeSection,
  LiveGroup,
  LiveSpeedItem,
  PlayPayload,
  Site,
  Subscription,
  Vod,
  VodBundle,
  VodDetail
} from '@shared/types'
import { detailSite, listClasses, listSite, searchSite, fetchText } from './cms'
import { isAdult } from '@shared/adult'
import { curatedOf, CURATED, curatedRank } from '@shared/curated'
import type { CuratedCat } from '@shared/curated'
import { builtinLive, loadLive, parseLiveJson, parseLiveText } from './live'
import { PRESET_LIVE, PRESET_SITES } from './preset'
import { JsonFile, dataDir } from './store'

/* ------------------------------------------------------------------ 存储 */

export interface Library {
  history: HistoryItem[]
  favorites: FavoriteItem[]
  migratedAt?: number
  /**
   * 删除墓碑：键是 `h|站点|片id|线路|集` 或 `f|站点|片id`，值是删除时间。
   * 多设备靠云同步合并时，没有墓碑的话「这台删掉的，会被那台的旧数据复活」。
   */
  tombstones?: Record<string, number>
}

const DEFAULT_SETTINGS: AppSettings = {
  accent: '#3b82f6',
  homeLimit: 18,
  autoNext: true,
  danmaku: true,
  danmakuOpacity: 0.85,
  danmakuArea: 0.5,
  danmakuShift: false,
  dockBar: false,
  danmakuFontSize: 25,
  danmakuLineGap: 1.6,
  danmakuSpeed: 150,
  danmakuNoOverlap: true,
  danmakuMerge: true,
  mediaSession: false,
  bufSec: 30,
  preverify: false,
  holdRate: 2,
  specBadges: true,
  syncDir: 'D:\\BaiduSyncdisk\\MovieSMX',
  syncOn: false,
  syncMins: 10,
  ambient: 1,
  glass: true,
  homeSub: '挑一部片，或者按口碑先看排在前面的那些',
  homeCols: 0,
  modPicks: true,
  modIp: true,
  trayMin: false,
  danmakuBases: ['http://127.0.0.1:9321']
}

const settingsStore = new JsonFile<AppSettings>('settings.json', DEFAULT_SETTINGS)
const subStore = new JsonFile<Subscription[]>('subs.json', [])
const libStore = new JsonFile<Library>('library.json', { history: [], favorites: [] })

export function getSettings(): AppSettings {
  // 老存档里没有后加的字段：读的时候用默认值补齐，别让界面拿到 undefined
  return { ...DEFAULT_SETTINGS, ...settingsStore.get() }
}

export function setSettings(patch: Partial<AppSettings>): AppSettings {
  // 基线用补过默认值的那份：不然改了任意一项，其他新字段会在界面上变回 undefined
  const next = { ...getSettings(), ...patch }
  settingsStore.set(next)
  return next
}

export function info(): AppInfo {
  return { version: app.getVersion(), userData: dataDir(), platform: process.platform }
}

/* ------------------------------------------------------- 给云同步用的读写口 */

/** 片库原始结构（历史 + 收藏 + 墓碑），同步模块要拿它做双向合并 */
export function getLibrary(): Library {
  return libStore.get()
}

export function applyLibrary(lib: Library): void {
  libStore.set(lib)
}

/** 订阅原始列表（同步合并用） */
export function getSubsRaw(): Subscription[] {
  return subStore.get()
}

export function applySubs(list: Subscription[]): void {
  subStore.set(list)
}

export function flushStores(): void {
  libStore.flush()
  subStore.flush()
  settingsStore.flush()
}

/* -------------------------------------------------------------- 订阅管理 */

interface TvBoxSite {
  key?: string
  name?: string
  api?: string
  type?: number
  enabled?: boolean
}

interface TvBoxConfig {
  sites?: TvBoxSite[]
  lives?: { name?: string; url?: string }[]
}

function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function toSites(raw: TvBoxSite[] | undefined, stamp: number): Site[] {
  return (raw ?? [])
    .filter((s) => typeof s.api === 'string' && /^https?:\/\//i.test(s.api.trim()))
    .map((s) => ({
      id: s.key?.trim() || newId('s'),
      name: (s.name ?? '未命名站点').trim(),
      api: (s.api ?? '').trim(),
      enabled: s.enabled !== false,
      syncedAt: stamp
    }))
}

export function listSubs(): Subscription[] {
  return subStore.get()
}

export async function addSub(url: string, name?: string): Promise<Subscription> {
  const clean = url.trim()
  if (!clean) throw new Error('订阅地址不能为空')
  const isFile = !/^https?:\/\//i.test(clean)
  const text = isFile ? readFileSync(clean, 'utf8') : await fetchText(clean)
  const json = JSON.parse(text) as TvBoxConfig
  if (!Array.isArray(json.sites) || json.sites.length === 0) {
    throw new Error('这个配置里没有可用的站点（需要 sites 数组）')
  }
  const stamp = Date.now()
  const sub: Subscription = {
    id: newId('sub'),
    name: name?.trim() || clean.split(/[\\/]/).pop()?.replace(/\.json$/i, '') || '订阅',
    url: clean,
    enabled: true,
    sites: toSites(json.sites, stamp),
    live: (json.lives ?? [])
      .filter((l) => typeof l.url === 'string')
      .map((l) => ({ name: l.name ?? '直播源', url: l.url as string })),
    syncedAt: stamp
  }
  subStore.update((list) => [...list, sub])
  return sub
}

export function removeSub(id: string): Subscription[] {
  return subStore.update((list) => list.filter((s) => s.id !== id))
}

export function toggleSub(id: string, enabled: boolean): Subscription[] {
  return subStore.update((list) => list.map((s) => (s.id === id ? { ...s, enabled } : s)))
}

export async function syncSub(id: string): Promise<Subscription> {
  const sub = subStore.get().find((s) => s.id === id)
  if (!sub) throw new Error('订阅不存在')
  try {
    const text = /^https?:\/\//i.test(sub.url) ? await fetchText(sub.url) : readFileSync(sub.url, 'utf8')
    const json = JSON.parse(text) as TvBoxConfig
    const stamp = Date.now()
    // 站点 id 按 api 复用，历史记录才不会对不上
    const old = new Map(sub.sites.map((s) => [s.api, s]))
    const sites = toSites(json.sites, stamp).map((s) => ({ ...s, id: old.get(s.api)?.id ?? s.id }))
    const next: Subscription = {
      ...sub,
      sites,
      live: (json.lives ?? [])
        .filter((l) => typeof l.url === 'string')
        .map((l) => ({ name: l.name ?? '直播源', url: l.url as string })),
      syncedAt: stamp,
      error: undefined
    }
    subStore.update((list) => list.map((s) => (s.id === id ? next : s)))
    return next
  } catch (err) {
    const msg = (err as Error).message
    subStore.update((list) => list.map((s) => (s.id === id ? { ...s, error: msg } : s)))
    throw err
  }
}

export async function syncAll(): Promise<Subscription[]> {
  const subs = subStore.get()
  await Promise.allSettled(subs.map((s) => syncSub(s.id)))
  return subStore.get()
}

/** 所有启用的站点 */
export function activeSites(): Site[] {
  return subStore
    .get()
    .filter((s) => s.enabled)
    .flatMap((s) => s.sites)
    .filter((s) => s.enabled)
}

/* ------------------------------------------------------------------ 缓存 */

const cache = new Map<string, { at: number; data: unknown }>()
const inflight = new Map<string, Promise<unknown>>()

function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.data as T)
  // 预热和用户请求撞在一起时共用同一次网络，别打两遍
  const running = inflight.get(key)
  if (running) return running as Promise<T>
  const p = load()
    .then((data) => {
      cache.set(key, { at: Date.now(), data })
      return data
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

/* ------------------------------------------------------------------ 首页 */

/** 把各站五花八门的分类名，归成首页那几排（顺序有意义，先具体的后笼统的） */
const HOME_BUCKETS: { title: string; match: RegExp }[] = [
  { title: '动漫', match: /(动漫|动画|番剧|国漫|日漫)/ },
  { title: '综艺', match: /(综艺|真人秀|脱口秀)/ },
  { title: '纪录片', match: /(纪录)/ },
  { title: '电影', match: /(电影|片$)/ },
  { title: '电视剧', match: /(剧|连续)/ }
]

function bucketOf(typeName: string): string | null {
  const name = typeName.trim()
  if (!name) return null
  for (const b of HOME_BUCKETS) if (b.match.test(name)) return b.title
  return null
}

/**
 * 首页推荐：从 3 个能用的站点各抓两页最新，先按「电影 / 电视剧 / 动漫 / 综艺」归堆，
 * 归不进大类的再按站点自己的分类名补几排；最上面永远是「最新上线」。
 */
export async function home(): Promise<HomeSection[]> {
  const sites = activeSites().slice(0, 3)
  const limit = getSettings().homeLimit

  const pages = await Promise.all(
    sites.flatMap((site) =>
      [1, 2].map((pg) =>
        cached(`list:${site.id}:${pg}`, 10 * 60_000, () => listSite(site, pg)).catch(() => [] as Vod[])
      )
    )
  )

  const seen = new Set<string>()
  const all: Vod[] = []
  for (const list of pages) {
    for (const vod of list) {
      const key = `${vod.siteId}-${vod.vodId}`
      if (seen.has(key) || !vod.pic) continue
      // 首页是推荐位：成人和擦边片一律不进
      if (isAdult(vod)) continue
      seen.add(key)
      all.push(vod)
    }
  }
  if (!all.length) return []

  const buckets = new Map<string, Vod[]>()
  const byType = new Map<string, Vod[]>()
  for (const vod of all) {
    const b = bucketOf(vod.typeName)
    if (b) {
      const arr = buckets.get(b) ?? []
      if (arr.length < limit) arr.push(vod)
      buckets.set(b, arr)
    }
    if (vod.typeName) {
      const arr = byType.get(vod.typeName) ?? []
      arr.push(vod)
      byType.set(vod.typeName, arr)
    }
  }

  const sections: HomeSection[] = [{ key: 'latest', title: '最新上线', items: all.slice(0, limit) }]

  for (const b of HOME_BUCKETS) {
    if (sections.length >= 4) break
    const items = buckets.get(b.title)
    if (items && items.length >= 4) sections.push({ key: `b-${b.title}`, title: b.title, items })
  }

  // 大类凑不满四排时，用站点自己的分类补（挑片子最多的那几个）
  if (sections.length < 4) {
    const extra = [...byType.entries()]
      .filter(([name]) => !HOME_BUCKETS.some((b) => b.title === name))
      .sort((a, b) => b[1].length - a[1].length)
    for (const [name, items] of extra) {
      if (sections.length >= 4) break
      if (items.length < 8) continue
      sections.push({ key: `t-${name}`, title: name, items: items.slice(0, limit) })
    }
  }

  // 存一份到盘上，下次启动先拿旧的把首页铺满，再在后台静默刷新
  if (sections.length) writeHomeCache(sections)

  return sections
}

const HOME_CACHE = 'home-cache.json'

function writeHomeCache(sections: HomeSection[]): void {
  try {
    writeFileSync(join(dataDir(), HOME_CACHE), JSON.stringify({ at: Date.now(), sections }), 'utf8')
  } catch {
    /* 写不进去只是少了预填，不影响功能 */
  }
}

/** 上次的首页片单，超过三天就不要了（片源换得勤） */
export function homeCached(): HomeSection[] {
  try {
    const raw = readFileSync(join(dataDir(), HOME_CACHE), 'utf8')
    const data = JSON.parse(raw) as { at?: number; sections?: HomeSection[] }
    if (!data.at || Date.now() - data.at > 3 * 86400_000) return []
    return Array.isArray(data.sections) ? data.sections.filter((s) => s.items?.length) : []
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ 分类 */

export const CATS: { key: CatKey; title: string }[] = [
  { key: 'movie', title: '电影' },
  { key: 'tv', title: '剧集' },
  { key: 'show', title: '综艺' },
  { key: 'anime', title: '动漫' },
  { key: 'doc', title: '纪录片' }
]

/**
 * 站点分类名 → 我们这五个大类。顺序有意义：
 * 纪录片、动漫、综艺先认，剩下的按「剧」和「片」兜底（连续剧 / 动作片）。
 */
const CAT_RULES: { key: CatKey; test: RegExp }[] = [
  { key: 'ethics', test: /(伦理|倫理)/ },
  { key: 'doc', test: /(纪录|记录|紀録|紀錄)/ },
  { key: 'anime', test: /(动漫|动画|番剧|国漫|漫畫|漫画)/ },
  { key: 'show', test: /(综艺|真人秀|脱口秀|訪談|访谈)/ },
  { key: 'tv', test: /(剧|劇)/ },
  { key: 'movie', test: /(电影|片)/ }
]

function catOf(name: string): CatKey | null {
  for (const rule of CAT_RULES) if (rule.test.test(name)) return rule.key
  return null
}

interface SiteClass {
  id: string
  pid: string
  name: string
}

const classCache = new Map<string, { at: number; types: SiteClass[] }>()

/** 站点分类表，半小时内不重复问（分类几乎不变） */
async function siteClasses(site: Site): Promise<SiteClass[]> {
  const hit = classCache.get(site.id)
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.types
  try {
    const types = await listClasses(site)
    classCache.set(site.id, { at: Date.now(), types })
    return types
  } catch {
    classCache.set(site.id, { at: Date.now(), types: [] })
    return []
  }
}

/** 某站点里属于这个大类、且有片的分类 id（优先叶子分类，父分类通常取不到片） */
async function bucketTypes(site: Site, bucket: CatKey): Promise<string[]> {
  const types = await siteClasses(site)
  const picked = new Set<string>()
  for (const t of types) {
    if (catOf(t.name) !== bucket) continue
    const hasChild = types.some((c) => c.pid === t.id)
    if (!hasChild) picked.add(t.id)
  }
  if (!picked.size) {
    for (const t of types) if (catOf(t.name) === bucket) picked.add(t.id)
  }
  return [...picked]
}

const STREAMS_PER_PAGE = 8
/** 分类流首屏最多等这么久，慢站靠后补 */
const SOFT_WAIT = 4200

/**
 * 片单洗牌用的种子。
 * 以前队列顺序写死，第一次打开软件是这 8 个站点分类，一年后还是这 8 个，
 * 首页电影那排卡片因此一成不变。现在每次启动换一个种子，
 * 首屏就从队列的不同位置取，用户看到的是另一批片。
 */
let feedSeed = Math.floor(Math.random() * 2 ** 31)

/** 换一批：种子里再滚一次，下次取片从别处开始 */
export function reseedFeeds(): number {
  feedSeed = Math.floor(Math.random() * 2 ** 31)
  return feedSeed
}

/** 极简可复现随机，够用来打散顺序 */
function rand32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffled<T>(arr: T[], seed: number): T[] {
  const rnd = rand32(seed)
  const out = arr.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    const t = out[i]
    out[i] = out[j]
    out[j] = t
  }
  return out
}

/**
 * 分类流：把所有站点的（分类）组合排成一条长队，每页取 8 个组合并发拉。
 * 队列走完一轮后所有组合一起往后翻一页，所以能一直往下滚。
 */
export async function categoryFeed(
  bucket: CatKey,
  page = 0
): Promise<{ items: Vod[]; hasMore: boolean }> {
  const sites = activeSites().slice(0, 6)
  if (!sites.length) return { items: [], hasMore: false }

  const lists = await Promise.all(sites.map((s) => bucketTypes(s, bucket).catch(() => [] as string[])))
  const all: { site: Site; typeId: string }[] = []
  sites.forEach((site, i) => {
    for (const typeId of lists[i]) all.push({ site, typeId })
  })
  if (!all.length) return { items: [], hasMore: false }

  /* 队列本身打散：每次启动取到的组合不一样，首屏片单才会跟着变 */
  const queue = shuffled(all, feedSeed)
  const k = Math.min(STREAMS_PER_PAGE, queue.length)
  const start = (page * k) % queue.length
  const round = Math.floor((page * k) / queue.length)
  const picks: { site: Site; typeId: string; pg: number }[] = []
  for (let i = 0; i < k; i++) {
    picks.push({ ...queue[(start + i) % queue.length], pg: 1 + round })
  }

  // 到点先出片：慢站不拖首屏，它的结果继续跑完并进缓存，下一页直接命中
  const got: Vod[][] = picks.map(() => [])
  let filled = 0
  const settled = picks.map((p, i) =>
    cached(`cat:${p.site.id}:${p.typeId}:${p.pg}`, 5 * 60_000, () =>
      listSite(p.site, p.pg, p.typeId, 7000)
    )
      .then((v) => {
        got[i] = v
        filled++
      })
      .catch(() => {
        filled++
      })
  )
  const allDone = Promise.all(settled)
  await Promise.race([allDone, new Promise((r) => setTimeout(r, SOFT_WAIT))])
  void allDone
  if (!filled && SOFT_WAIT > 0) await allDone
  const results = got.map((v) => ({ status: 'fulfilled' as const, value: v }))

  const seenItem = new Set<string>()
  const byName = new Map<string, Vod>()
  const items: Vod[] = []
  // 有站点还没回来时也算「还有更多」，避免提前到底
  let full = filled < picks.length
  for (const r of results) {
    if (r.status !== 'fulfilled') continue
    if (r.value.length >= 15) full = true
    for (const vod of r.value) {
      if (!vod.pic) continue
      // 分类页是"逛"的场景，不展示成人和擦边片；隐藏的伦理片分类是用户主动触发进入的，按分类本身放行
      if (bucket !== 'ethics' && isAdult(vod)) continue
      const ik = `${vod.siteId}-${vod.vodId}`
      if (seenItem.has(ik)) continue
      let nk = nameKey(vod.name)
      if (vod.year) nk += `#${vod.year}`
      if (!nk) continue
      const kept = byName.get(nk)
      if (kept) {
        // 同一部片在别的站带着分数/年份/简介过来，就补到留下的那条上，别浪费
        if (!kept.score && vod.score) kept.score = vod.score
        if (!kept.year && vod.year) kept.year = vod.year
        if (!kept.remarks && vod.remarks) kept.remarks = vod.remarks
        seenItem.add(ik)
        continue
      }
      seenItem.add(ik)
      byName.set(nk, vod)
      items.push(vod)
    }
  }
  return { items, hasMore: full && page < 60 }
}

/* ------------------------------------------------- 精选：豆瓣高分/公认好片 */

const CURATED_CAT: Partial<Record<CatKey, CuratedCat>> = {
  movie: 'movie',
  tv: 'tv',
  doc: 'doc',
  anime: 'anime',
  show: 'show'
}

/** 搜到的片名得对得上片单那一条：只认同名或续集/副标题，别让「燃烧」搜出「燃烧吧！爸爸」 */
function nameHit(found: string, want: string): boolean {
  const a = nameKey(found)
  const b = nameKey(want)
  if (!a || !b) return false
  if (a === b) return true
  const raw = String(found).trim()
  const target = String(want).trim()
  // 必须从第一个字就对得上
  if (!target || !raw.startsWith(target)) return false
  const rest = raw.slice(target.length).trim()
  if (!rest) return true
  // 剩下那截只能是数字（沙丘2）、第X季/部/集，或者标点带出来的副标题（阿凡达：水之道）
  return /^([0-9]{1,2}|第[0-9一二三四五六七八九十百]{1,3}[季部集篇]|[：:\-—·（(【\[])/.test(rest)
}

/**
 * 精选片单：按下发的名单（豆瓣 Top250 之类）去各站现搜一遍。
 * 每 10 分钟换一批，结果缓存 30 分钟，所以翻分类页不会一直打采集站。
 */
export async function curatedPicks(bucket: CatKey, n = 12, salt = 0): Promise<Vod[]> {
  const cat = CURATED_CAT[bucket]
  if (!cat) return []
  const sites = activeSites().slice(0, 6)
  if (!sites.length) return []
  const pool = curatedOf(cat)
  if (!pool.length) return []

  const slot = Math.floor(Date.now() / (10 * 60_000))
  const seed = slot * 31 + bucket.length + salt * 977
  const want = shuffled(pool, seed).slice(0, Math.max(n + 6, 14))

  return cached(`curated:${bucket}:${n}:${seed}`, 30 * 60_000, async () => {
    const out: Vod[] = []
    const taken = new Set<string>()
    const dead = new Set<string>()
    // 纪录片在头两个站覆盖不全，多给两个站；其余分类两站基本够
    const sites4 = sites.slice(0, bucket === 'doc' ? 4 : 2)

    const pick = async (name: string): Promise<void> => {
      for (const site of sites4) {
        if (dead.has(site.id)) continue
        try {
          const list = await searchSite(site, name, 4000)
          const ok = list.filter((v) => v.pic && !isAdult(v))
          // 同名优先，其次才是续集/副标题
          const hit = ok.find((v) => nameKey(v.name) === nameKey(name)) ?? ok.find((v) => nameHit(v.name, name))
          if (!hit) continue
          const nk = nameKey(hit.name)
          if (taken.has(nk)) return
          taken.add(nk)
          out.push(hit)
          return
        } catch {
          dead.add(site.id)
        }
      }
    }

    // 十个一批并发，两站一档：够快，也不至于一瞬间几十个请求压到采集站
    for (let i = 0; i < want.length && out.length < n; i += 10) {
      await Promise.all(want.slice(i, i + 10).map((it) => pick(it.name)))
    }
    return out.slice(0, n)
  })
}

/**
 * 「精选口碑好片」整页：五个榜单的片名混在一起抽一批，跨类混排。
 * 分类页顶上那条精选是按分类抽的，这里要的是一屏「名作墙」，
 * 所以候选池更大（电影/剧集/纪录片/综艺/动画一起抽），出来按片单名气排序。
 *
 * 注意：空结果不缓存。软件刚起来那阵采集站最忙，一次没搜到就锁 30 分钟的话，
 * 用户点进来只会看到「没抽到」，得让它点「换一批」就能重试。
 */
const MIX_TTL = 30 * 60_000
const mixCache = new Map<string, { at: number; data: Vod[] }>()

const MIX_DISK = 'mix-last.json'

function readMixDisk(): { at: number; data: Vod[] } | null {
  try {
    const raw = readFileSync(join(dataDir(), MIX_DISK), 'utf8')
    const obj = JSON.parse(raw) as { at?: number; data?: Vod[] }
    if (obj && Array.isArray(obj.data) && obj.data.length && Number(obj.at)) {
      return { at: Number(obj.at), data: obj.data }
    }
  } catch {
    /* no cache yet */
  }
  return null
}

function writeMixDisk(data: Vod[]): void {
  try {
    writeFileSync(join(dataDir(), MIX_DISK), JSON.stringify({ at: Date.now(), data }), 'utf8')
  } catch {
    /* ignore */
  }
}

let mixRefreshing = false
/** 同一批片单只允许一个构建在跑：开机预热和首页同时请求时共用同一个 Promise，别把采集站打两遍 */
const mixInflight = new Map<string, Promise<Vod[]>>()

export async function curatedMixPicks(n = 24, salt = 0): Promise<Vod[]> {
  const slot = Math.floor(Date.now() / (10 * 60_000))
  const seed = slot * 37 + salt * 911
  const key = `mix:${n}:${seed}`
  const hit = mixCache.get(key)
  if (hit && Date.now() - hit.at < MIX_TTL) return hit.data
  const running = mixInflight.get(key)
  if (running) return running

  const task = (async (): Promise<Vod[]> => {
    // 上次开机算好的同一批片单：先秒开显示（海报也都还在本地缓存里），后台再慢慢换新的
    if (!mixRefreshing && salt === 0) {
      const disk = readMixDisk()
      const age = disk ? Date.now() - disk.at : Infinity
      if (disk && age < 12 * 3600_000 && disk.data.length >= Math.min(n, 12)) {
        mixCache.set(key, { at: disk.at, data: disk.data })
        if (age > 20 * 60_000) {
          mixRefreshing = true
          setTimeout(() => {
            void buildMix(n, salt, key)
              .catch(() => undefined)
              .finally(() => {
                mixRefreshing = false
              })
          }, 400)
        }
        return disk.data.slice(0, n)
      }
    }
    return buildMix(n, salt, key)
  })()
  mixInflight.set(key, task)
  try {
    return await task
  } finally {
    if (mixInflight.get(key) === task) mixInflight.delete(key)
  }
}

async function buildMix(n: number, salt: number, key: string): Promise<Vod[]> {
  const sites = activeSites().slice(0, 6)
  if (!sites.length) return []
  const slot = Math.floor(Date.now() / (10 * 60_000))
  const seed = slot * 37 + salt * 911

  const want = shuffled(CURATED, seed).slice(0, Math.min(CURATED.length, Math.max(Math.ceil(n * 1.6), 36)))
  const out: Vod[] = []
  const taken = new Set<string>()
  const dead = new Set<string>()

  const pick = async (name: string, useSites: typeof sites): Promise<void> => {
    for (const site of useSites) {
      if (dead.has(site.id)) continue
      try {
        const list = await searchSite(site, name, 4000)
        const ok = list.filter((v) => v.pic && !isAdult(v))
        const got =
          ok.find((v) => nameKey(v.name) === nameKey(name)) ?? ok.find((v) => nameHit(v.name, name))
        if (!got) continue
        const nk = nameKey(got.name)
        if (taken.has(nk)) return
        taken.add(nk)
        out.push(got)
        return
      } catch {
        dead.add(site.id)
      }
    }
  }

  // 第一轮：两个站、十六个一批，三批就能把一屏名作墙凑齐，不用干等十来秒
  for (let i = 0; i < want.length && out.length < n; i += 16) {
    await Promise.all(want.slice(i, i + 16).map((it) => pick(it.name, sites.slice(0, 2))))
  }
  // 一轮下来太少（多半是被限流了）：歇一下，用前两个站再补一轮
  if (out.length < Math.ceil(n * 0.5)) {
    await new Promise((r) => setTimeout(r, 900))
    dead.clear()
    const rest = want.filter((it) => !taken.has(nameKey(it.name)))
    for (let i = 0; i < rest.length && out.length < n; i += 4) {
      await Promise.all(rest.slice(i, i + 4).map((it) => pick(it.name, sites.slice(0, 2))))
    }
  }

  // 名气优先：片单里排得越靠前，页面上越靠前
  out.sort((a, b) => curatedRank(a.name) - curatedRank(b.name))
  const result = out.slice(0, n)
  if (result.length) {
    mixCache.set(key, { at: Date.now(), data: result })
    if (salt === 0) writeMixDisk(result)
  }
  return result
}

/** 五个榜单：预热就按这个顺序来 */
const WARM_CATS: CatKey[] = ['movie', 'tv', 'show', 'anime', 'doc']

/**
 * 提前把五个榜单的第一页全拉进缓存。
 * 启动后后台跑一遍，用户切到哪个分类都是秒出，顺便把这一页的评分排进预热队列。
 */
export async function warmFeeds(onItems?: (list: Vod[]) => void): Promise<void> {
  if (!activeSites().length) return
  // 五个分类同时开跑，但各错开 350ms，既不串行等二十秒，也不会一瞬间打满采集站
  await Promise.all(
    WARM_CATS.map(async (cat, i) => {
      if (i > 0) await new Promise((r) => setTimeout(r, i * 350))
      try {
        const res = await categoryFeed(cat, 0)
        if (res.items.length && onItems) onItems(res.items)
      } catch {
        /* 某个分类抽风不影响其它四个 */
      }
    })
  )
}

/* ------------------------------------------------------------------ 搜索 */

function nameKey(name: string): string {
  return name
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’()（）[\]【】]/g, '')
    .toLowerCase()
}

function bundleOf(all: Vod[]): VodBundle[] {
  const map = new Map<string, VodBundle>()
  for (const vod of all) {
    const key = nameKey(vod.name)
    if (!key) continue
    const bundle = map.get(key)
    if (!bundle) {
      map.set(key, {
        name: vod.name,
        pic: vod.pic,
        remarks: vod.remarks,
        year: vod.year,
        items: [vod]
      })
    } else {
      if (!bundle.pic) bundle.pic = vod.pic
      bundle.items.push(vod)
    }
  }
  return [...map.values()].sort((a, b) => {
    if (a.items.length !== b.items.length) return b.items.length - a.items.length
    return a.name.localeCompare(b.name, 'zh-CN')
  })
}

/** 搜索所有站点，每有一个站点回来就回调一次，先把结果铺出来 */
export async function search(wd: string, onChunk?: (bundles: VodBundle[]) => void): Promise<VodBundle[]> {
  const keyword = wd.trim()
  if (!keyword) return []
  const sites = activeSites()
  const all: Vod[] = []
  await Promise.all(
    sites.map(async (site) => {
      try {
        const list = await searchSite(site, keyword)
        if (list.length) {
          all.push(...list)
          onChunk?.(bundleOf(all))
        }
      } catch {
        /* 单个站点挂了不影响其他 */
      }
    })
  )
  return bundleOf(all)
}

/* ------------------------------------------------------------ 详情 / 播放 */

export async function detail(siteId: string, vodId: string): Promise<VodDetail | null> {
  const site = activeSites().find((s) => s.id === siteId)
  if (!site) throw new Error('站点不存在或已被禁用')
  const key = `detail:${siteId}:${vodId}`
  const hit = cache.get(key)
  const cachedDetail = hit && Date.now() - hit.at < 5 * 60_000 ? (hit.data as VodDetail | null) : null
  // 有过线路的详情才走 5 分钟缓存；空选集的响应不落缓存，避免偶然一次抽风让选集空白 5 分钟
  if (cachedDetail && cachedDetail.lines.length) return cachedDetail
  const running = inflight.get(key)
  if (running) return running as Promise<VodDetail | null>
  const p = (async (): Promise<VodDetail | null> => {
    let d = await detailSite(site, vodId)
    if (!d || !d.lines.length) {
      // 采集站偶发返回缺少 vod_play_url 的详情，隔几百毫秒补拉一次
      await new Promise((r) => setTimeout(r, 450))
      const again = await detailSite(site, vodId).catch(() => null)
      if (again && again.lines.length) d = again
    }
    if (d && d.lines.length) cache.set(key, { at: Date.now(), data: d })
    else cache.delete(key)
    return d
  })().finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

export async function playPayload(siteId: string, vodId: string): Promise<PlayPayload> {
  const site = activeSites().find((s) => s.id === siteId)
  if (!site) return { detail: null, others: [], error: '站点不存在或已被禁用' }
  // 这里不往外抛：抛出去会被 Electron 包一层 "Error invoking remote method"，页面上很难看
  let vod: VodDetail | null = null
  try {
    vod = await detail(siteId, vodId)
  } catch (e) {
    return { detail: null, others: [], error: String((e as Error)?.message || '片源没响应') }
  }
  if (!vod) return { detail: null, others: [], error: '站点没返回这部影片' }
  return { detail: vod, others: [], siteApi: site.api }
}

/** 同名影片在别的站点上的版本（播放中换片源用，慢一点没关系，单独请求） */
export async function otherSources(siteId: string, vodId: string, name: string): Promise<Vod[]> {
  const clean = name.trim()
  if (!clean) return []
  try {
    const bundles = await cached(`search:${nameKey(clean)}`, 5 * 60_000, () => search(clean))
    const bundle = bundles.find((b) => nameKey(b.name) === nameKey(clean))
    return (bundle?.items ?? []).filter((v) => !(v.siteId === siteId && v.vodId === vodId))
  } catch {
    return []
  }
}

/**
 * 线路聚合：把这部片在本站和别的站的每一条播放线路都摊平，
 * 详情页一个下拉就能看全所有来源、直接挑一条播。
 * 别的站的线路要各自拉一次详情，限前 6 个站、单个最多等 6 秒，慢的站不拖累整个下拉。
 */
export async function allLines(siteId: string, vodId: string, name: string): Promise<AllLineItem[]> {
  const out: AllLineItem[] = []
  let cur: VodDetail | null = null
  try {
    cur = await detail(siteId, vodId)
  } catch {
    cur = null
  }
  if (cur) {
    cur.lines.forEach((l, i) => {
      out.push({
        siteId,
        siteName: cur!.siteName || siteId,
        vodId,
        lineIndex: i,
        lineName: l.name || `线路${i + 1}`,
        episodes: l.episodes.length,
        current: true
      })
    })
  }
  const others = (await otherSources(siteId, vodId, name)).slice(0, 6)
  const loaded = await Promise.all(
    others.map((o) =>
      Promise.race([
        detail(o.siteId, o.vodId).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000))
      ])
    )
  )
  for (let k = 0; k < others.length; k++) {
    const o = others[k] as Vod
    const d = loaded[k]
    if (!d || !d.lines.length) {
      // 详情没拉回来也给它留一项：点进去播放页还会再试一次
      out.push({
        siteId: o.siteId,
        siteName: o.siteName || o.siteId,
        vodId: o.vodId,
        lineIndex: 0,
        lineName: '默认线路',
        episodes: 0,
        current: false
      })
      continue
    }
    d.lines.forEach((l, i) => {
      out.push({
        siteId: o.siteId,
        siteName: o.siteName || o.siteId,
        vodId: o.vodId,
        lineIndex: i,
        lineName: l.name || `线路${i + 1}`,
        episodes: l.episodes.length,
        current: false
      })
    })
  }
  return out
}

/* ------------------------------------------------------------------ 片库 */

export function historyGroups(): HistoryGroup[] {
  const groups = new Map<string, HistoryGroup>()
  for (const item of libStore.get().history) {
    const key = nameKey(item.name)
    const g = groups.get(key)
    if (!g) {
      groups.set(key, { key, name: item.name, pic: item.pic, items: [item] })
    } else if (!g.pic) {
      g.pic = item.pic
      g.items.push(item)
    } else {
      g.items.push(item)
    }
  }
  const list = [...groups.values()]
  for (const g of list) g.items.sort((a, b) => b.updatedAt - a.updatedAt)
  return list.sort((a, b) => (b.items[0]?.updatedAt ?? 0) - (a.items[0]?.updatedAt ?? 0))
}

export function recordHistory(item: HistoryItem): HistoryItem[] {
  const history = libStore.update((lib) => {
    const rest = lib.history.filter(
      (h) => !(h.siteId === item.siteId && h.vodId === item.vodId && h.lineIndex === item.lineIndex && h.epIndex === item.epIndex)
    )
    return { ...lib, history: [{ ...item, updatedAt: Date.now() }, ...rest].slice(0, 300) }
  }).history
  return history
}

export function removeHistory(siteId: string, vodId: string): HistoryItem[] {
  return libStore.update((lib) => {
    const now = Date.now()
    const tombs = { ...(lib.tombstones ?? {}) }
    for (const h of lib.history) {
      if (h.siteId === siteId && h.vodId === vodId) {
        // 墓碑一定要比被删那条「更新」：别的设备时钟快一点也不会把它复活
        tombs[`h|${h.siteId}|${h.vodId}|${h.lineIndex}|${h.epIndex}`] =
          Math.max(now, h.updatedAt ?? 0) + 1
      }
    }
    return {
      ...lib,
      tombstones: tombs,
      history: lib.history.filter((h) => !(h.siteId === siteId && h.vodId === vodId))
    }
  }).history
}

export function clearHistory(): void {
  libStore.update((lib) => {
    const now = Date.now()
    const tombs = { ...(lib.tombstones ?? {}) }
    for (const h of lib.history) {
      tombs[`h|${h.siteId}|${h.vodId}|${h.lineIndex}|${h.epIndex}`] =
        Math.max(now, h.updatedAt ?? 0) + 1
    }
    return { ...lib, tombstones: tombs, history: [] }
  })
}

export function favorites(): FavoriteItem[] {
  return [...libStore.get().favorites].sort((a, b) => b.addedAt - a.addedAt)
}

export function addFavorite(item: FavoriteItem): FavoriteItem[] {
  libStore.update((lib) => ({
    ...lib,
    favorites: [
      { ...item, addedAt: Date.now() },
      ...lib.favorites.filter((f) => !(f.siteId === item.siteId && f.vodId === item.vodId))
    ]
  }))
  return favorites()
}

export function removeFavorite(siteId: string, vodId: string): FavoriteItem[] {
  libStore.update((lib) => {
    const hit = lib.favorites.find((f) => f.siteId === siteId && f.vodId === vodId)
    // 同历史：墓碑要比被删那条更新，才能压住别的设备上时钟偏快的那份
    const at = Math.max(Date.now(), hit?.addedAt ?? 0) + 1
    return {
      ...lib,
      tombstones: { ...(lib.tombstones ?? {}), [`f|${siteId}|${vodId}`]: at },
      favorites: lib.favorites.filter((f) => !(f.siteId === siteId && f.vodId === vodId))
    }
  })
  return favorites()
}

/* ------------------------------------------------------------------ 直播 */

export async function live(refresh = false): Promise<LiveGroup[]> {
  const key = 'live:all'
  if (refresh) cache.delete(key)
  return cached(key, 30 * 60_000, async () => {
    // 内置频道库：只含国内频道（央视/卫视/地方/影视/少儿/纪录/音乐），永远排在最前面
    const groups: LiveGroup[] = builtinLive(true).map((g) => ({ name: g.name, channels: g.channels }))
    const baseOf = (name: string): string => {
      const i = name.lastIndexOf('·')
      return i >= 0 ? name.slice(i + 1) : name
    }
    // 订阅源里跟内置库重复的分组并进内置组，顺便清掉源的更新时间/纯剧集之类杂项
    const alias: Record<string, string> = {
      电影频道: '影视剧场',
      儿童频道: '少儿动漫',
      纪录频道: '纪录科教',
      数字频道: '纪录科教',
      音乐频道: '音乐戏曲'
    }
    const dropGroups = new Set(['更新时间', '解说频道', '春晚频道'])
    // CCTV5 / CCTV-5 / CCTV-5 体育 这几种写法归到同一个频道名下，合成多条线路
    const cctvKey = (nm: string): string => {
      const m = /^CCTV-?(\d+)(\+|K)?/i.exec(String(nm || '').trim())
      if (!m) return ''
      return `cctv${m[1]}${(m[2] || '').toUpperCase()}`
    }
    const junk = /^(支持作者|更新时间|www\.|https?:)|^\d{4}[-/年]\d{1,2}[-/月]\d{1,2}/
    const sources = subStore
      .get()
      .filter((s) => s.enabled)
      .flatMap((s) => s.live)
    for (const src of sources) {
      try {
        const parsed = await loadLive(src.url)
        for (const g of parsed) {
          let base = baseOf(g.name).trim()
          base = alias[base] ?? base
          if (dropGroups.has(base)) continue
          const channels = g.channels.filter((c) => c.name && !junk.test(c.name))
          if (!channels.length) continue
          const mine = groups.find((x) => x.name === `内置频道库·${base}`)
          if (mine) {
            const seen = new Set(mine.channels.map((c) => c.url))
            const nameByKey = new Map<string, string>()
            for (const c of mine.channels) {
              const k = cctvKey(c.name)
              if (k && !nameByKey.has(k)) nameByKey.set(k, c.name)
            }
            for (const c of channels) {
              if (seen.has(c.url)) continue
              seen.add(c.url)
              const k = cctvKey(c.name)
              const fixedName = k
                ? nameByKey.get(k) ?? `CCTV-${/^CCTV-?(\d+)(\+|K)?/i.exec(c.name.trim())?.[1] ?? ''}${/^CCTV-?\d+(\+|K)/i.exec(c.name.trim())?.[1] ?? ''}`
                : c.name
              mine.channels.push({ ...c, name: fixedName })
            }
          } else {
            groups.push({ name: `${src.name}·${base}`, channels })
          }
        }
      } catch {
        /* 单个直播源挂掉不影响别的 */
      }
    }
    return groups
  })
}

/**
 * 48 独立导入：把一段 M3U / TXT / JSON 直播内容存成一个本地源，
 * 在 subs.json 里挂成一条只有 live、没有站点点播的订阅，之后每次拉直播都算它一份。
 */
export function addLiveFromText(content: string, name?: string): { groups: number; channels: number; sub: Subscription } {
  const text = String(content ?? '').replace(/^\uFEFF/, '')
  const parsed = parseLiveText(text)
  const remote = /^\s*[[{]/.test(text) ? parseLiveJson(text).remoteLives : []
  if (!parsed.length && !remote.length) {
    throw new Error('没认出有效的直播内容：支持 M3U（#EXTM3U）、TXT（频道名,地址）或 JSON（groups/channels/lives）')
  }
  const stamp = Date.now()
  const baseName = (name ?? '').trim() || '本地直播源'
  const dir = join(dataDir(), 'live-imports')
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    /* ignore */
  }
  const file = join(dir, `${stamp.toString(36)}-${Math.random().toString(36).slice(2, 6)}.${
    /^\s*[[{]/.test(text) ? 'json' : /#EXTM3U|#EXTINF/i.test(text) ? 'm3u' : 'txt'
  }`)
  writeFileSync(file, text, 'utf8')
  let live = parsed.length
    ? [{ name: baseName, url: file }]
    : remote.map((r) => ({ name: r.name || baseName, url: r.url }))
  // 解析出 0 分组但只有远程地址：也把原文件留一份，方便用户看
  const sub: Subscription = {
    id: newId('sub'),
    name: baseName,
    url: file,
    enabled: true,
    sites: [],
    live,
    syncedAt: stamp
  }
  subStore.update((list) => [...list, sub])
  const channels = parsed.reduce((n, g) => n + g.channels.length, 0)
  return { groups: parsed.length, channels, sub }
}

/**
 * 47 频道测速归类：对所有地址并发探一次，按首字节耗时分成
 * fast(<800ms) / ok(<2500ms) / slow(能通但慢) / dead(不通或超时)。
 */
export async function liveSpeed(urls: string[]): Promise<LiveSpeedItem[]> {
  const uniq = [...new Set((urls ?? []).filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u)))]
  const out: LiveSpeedItem[] = []
  let cursor = 0
  const CONC = 12
  async function one(u: string): Promise<LiveSpeedItem> {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 6000)
    const t0 = Date.now()
    try {
      const res = await fetch(u, {
        signal: ctl.signal,
        redirect: 'follow',
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36',
          accept: '*/*'
        }
      })
      if (!res.ok) return { url: u, ms: -1, grade: 'dead' }
      // 只要收到第一块字节就算通，立刻取消，别把整路直播流拉下来
      try {
        const reader = res.body?.getReader()
        if (reader) {
          await reader.read().catch(() => undefined)
          void reader.cancel().catch(() => undefined)
        }
      } catch {
        /* 拿不到 body 但响应头 OK 也算通 */
      }
      const ms = Date.now() - t0
      const grade = ms < 800 ? 'fast' : ms < 2500 ? 'ok' : 'slow'
      return { url: u, ms, grade }
    } catch {
      return { url: u, ms: -1, grade: 'dead' }
    } finally {
      clearTimeout(timer)
    }
  }
  async function worker(): Promise<void> {
    while (cursor < uniq.length) {
      const u = uniq[cursor++] as string
      out.push(await one(u))
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONC, Math.max(1, uniq.length)) }, () => worker()))
  // 存一份最近结果到设置里，重开软件也能看到上次的归类
  try {
    const map: Record<string, number> = { ...(getSettings().liveSpeed ?? {}) }
    for (const it of out) map[it.url] = it.ms
    // 别让设置文件无限膨胀：超过 4000 条只留这次的
    const keys = Object.keys(map)
    if (keys.length > 4000) {
      setSettings({ liveSpeed: Object.fromEntries(out.map((it) => [it.url, it.ms])) })
    } else {
      setSettings({ liveSpeed: map })
    }
  } catch {
    /* ignore */
  }
  return out
}

/* -------------------------------------------------------------- 旧数据迁移 */

interface OldSite {
  key?: string
  name?: string
  api?: string
  type?: number | string
  enabled?: boolean
}

interface OldLive {
  name?: string
  url?: string
}

interface OldSource {
  name?: string
  url?: string
  enabled?: boolean
  sites?: OldSite[]
  live?: OldLive[]
  lives?: OldLive[]
  raw?: { name?: string; sites?: OldSite[]; live?: OldLive[]; lives?: OldLive[] }
}

function toOldSites(list: OldSite[] | undefined, stamp: number): Site[] {
  return (list ?? [])
    .filter((s) => typeof s.api === 'string' && /^https?:\/\//i.test(s.api.trim()))
    .map((s) => ({
      id: s.key?.trim() || newId('s'),
      name: (s.name ?? '站点').trim(),
      api: (s.api ?? '').trim(),
      enabled: s.enabled !== false,
      syncedAt: stamp
    }))
}

function toOldLive(list: OldLive[] | undefined): { name: string; url: string }[] {
  return (list ?? [])
    .filter((l) => typeof l.url === 'string' && l.url.trim())
    .map((l) => ({ name: l.name?.trim() || '直播源', url: (l.url as string).trim() }))
}

/** 旧版 sources.json 里站点藏在 raw 里，也可能只是一个本地配置文件路径 */
function readOldSubscription(o: OldSource, stamp: number): { sites: Site[]; live: { name: string; url: string }[] } {
  let sites = toOldSites(o.sites ?? o.raw?.sites, stamp)
  let live = toOldLive(o.live ?? o.lives ?? o.raw?.live ?? o.raw?.lives)
  const localUrl = typeof o.url === 'string' ? o.url : ''
  if ((!sites.length || !live.length) && localUrl && !/^https?:\/\//i.test(localUrl) && existsSync(localUrl)) {
    try {
      const conf = JSON.parse(readFileSync(localUrl, 'utf8')) as {
        sites?: OldSite[]
        lives?: OldLive[]
        live?: OldLive[]
      }
      if (!sites.length) sites = toOldSites(conf.sites, stamp)
      if (!live.length) live = toOldLive(conf.lives ?? conf.live)
    } catch {
      /* 本地配置文件坏了就算了 */
    }
  }
  return { sites, live }
}

/**
 * 第一次启动时，从旧版数据目录把订阅、收藏、观看进度接过来。
 * 找不到或已经迁过就跳过。
 */
export function migrateOnce(): void {
  const lib = libStore.get()
  if (lib.migratedAt) return
  const candidates = [
    join(dataDir(), '..', 'MovieSMX', 'data'),
    join(dataDir(), '..', 'SMX 影厅 v2', 'data'),
    join(dataDir(), '..', 'SMX 影厅', 'data'),
    'E:\\Program Files\\MovieSMX\\data',
    'E:\\Program Files\\SMX 影厅 v2\\data',
    'E:\\Program Files\\SMX 影厅\\data',
    'E:\\Program Files\\tvbox\\data'
  ]
  let imported = 0
  for (const dir of candidates) {
    try {
      if (!existsSync(dir)) continue
      if (subStore.get().length === 0) {
        const raw = readFileSync(join(dir, 'sources.json'), 'utf8')
        const old = JSON.parse(raw) as OldSource[]
        const stamp = Date.now()
        const subs: Subscription[] = (Array.isArray(old) ? old : []).map((o, i) => {
          const { sites, live } = readOldSubscription(o, stamp)
          // 旧订阅如果指向一个本地配置文件，把它复制到我们自己的数据目录，免得旧版一卸载就废了
          let url = typeof o.url === 'string' ? o.url : ''
          if (url && !/^https?:\/\//i.test(url) && existsSync(url)) {
            try {
              const dir2 = join(dataDir(), 'presets')
              mkdirSync(dir2, { recursive: true })
              const target = join(dir2, url.split(/[\\/]/).pop() as string)
              copyFileSync(url, target)
              url = target
            } catch {
              /* 复制失败就留着原路径 */
            }
          }
          return {
            id: newId('sub'),
            name: o.name ?? o.raw?.name ?? `旧订阅${i + 1}`,
            url,
            enabled: o.enabled !== false,
            sites,
            live,
            syncedAt: stamp
          } as Subscription
        })
        if (subs.some((s) => s.sites.length > 0)) {
          subStore.set(subs)
          imported++
        }
      }
      if (libStore.get().history.length === 0) {
        const raw = readFileSync(join(dir, 'history.json'), 'utf8')
        const old = JSON.parse(raw) as {
          siteKey?: string
          siteName?: string
          vodId?: string
          name?: string
          pic?: string
          lineIndex?: number
          epIndex?: number
          epName?: string
          position?: number
          duration?: number
          updatedAt?: number
        }[]
        if (Array.isArray(old) && old.length) {
          const mapped: HistoryItem[] = old
            .filter((h) => h.siteKey && h.vodId && h.name)
            .map((h) => ({
              siteId: h.siteKey as string,
              siteName: h.siteName ?? '',
              vodId: String(h.vodId),
              name: h.name as string,
              pic: h.pic ?? '',
              lineIndex: h.lineIndex ?? 0,
              epIndex: h.epIndex ?? 0,
              epName: h.epName ?? '',
              position: h.position ?? 0,
              duration: h.duration ?? 0,
              updatedAt: h.updatedAt ?? Date.now()
            }))
          libStore.update((cur) => ({ ...cur, history: mapped }))
          imported++
        }
      }
      if (libStore.get().favorites.length === 0) {
        const raw = readFileSync(join(dir, 'favorites.json'), 'utf8')
        const old = JSON.parse(raw) as {
          siteKey?: string
          siteName?: string
          vodId?: string
          name?: string
          pic?: string
          remarks?: string
          score?: string
          addedAt?: number
        }[]
        if (Array.isArray(old) && old.length) {
          const mapped: FavoriteItem[] = old
            .filter((f) => f.siteKey && f.vodId && f.name)
            .map((f) => ({
              siteId: f.siteKey as string,
              siteName: f.siteName ?? '',
              vodId: String(f.vodId),
              name: f.name as string,
              pic: f.pic ?? '',
              remarks: f.remarks ?? '',
              score: f.score ?? '',
              addedAt: f.addedAt ?? Date.now()
            }))
          libStore.update((cur) => ({ ...cur, favorites: mapped }))
          imported++
        }
      }
      break
    } catch {
      /* 换下一个候选目录 */
    }
  }
  libStore.update((cur) => ({ ...cur, migratedAt: imported > 0 ? Date.now() : cur.migratedAt }))
}

/** 订阅如果指向别处（比如旧版本的安装目录）里的本地 json，复制到自己的 data\presets 并改路径 */
export function repairLocalSubs(): void {
  const list = subStore.get()
  if (!list.length) return
  let changed = false
  const next = list.map((sub) => {
    const url = sub.url
    if (!url || /^https?:\/\//i.test(url)) return sub
    const own = join(dataDir(), 'presets')
    if (url.toLowerCase().startsWith(own.toLowerCase())) return sub
    try {
      if (!existsSync(url)) return sub
      mkdirSync(own, { recursive: true })
      const target = join(own, url.split(/[\\/]/).pop() as string)
      if (resolve(url).toLowerCase() !== resolve(target).toLowerCase()) copyFileSync(url, target)
      changed = true
      return { ...sub, url: target }
    } catch {
      return sub
    }
  })
  if (changed) subStore.set(next)
}

/** 没有任何订阅时，落一条内置源，保证第一次打开就有东西可看 */
export function seedPreset(): void {
  if (subStore.get().length > 0) return
  const stamp = Date.now()
  subStore.set([
    {
      id: newId('sub'),
      name: '内置源 · 公开采集站',
      url: '',
      enabled: true,
      sites: PRESET_SITES.map((s) => ({
        id: s.key,
        name: s.name,
        api: s.api,
        enabled: true,
        syncedAt: stamp
      })),
      live: PRESET_LIVE,
      syncedAt: stamp
    }
  ])
}

