import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { Vod } from '@shared/types'
import { ipKeywords, ipTagOf } from '@shared/ipdb'
import { searchSite } from './cms'
import { activeSites } from './service'
import { dataDir } from './store'
import { prefetchCovers } from './covers'

/**
 * 漫威 / DC 分类的片池。
 *
 * 采集站没有「漫威」「DC」这种分类，只能拿系列名去各站搜索接口搜一遍，
 * 再用内置规则表核对片名，认准了才收。
 *
 * 两个分类的片单基本固定：安装包里带一份 build/ipcache.json 快照，
 * 首次启动直接落到数据目录，之后一直用这份缓存，不再按 TTL 自动重扫。
 * 只有点界面上的「重扫」才会联网补片，扫到的新片合并进现有池子。
 */

type Owner = 'marvel' | 'dc'
const OWNERS: Owner[] = ['marvel', 'dc']

interface Pool {
  at: number
  items: Vod[]
}

interface Store {
  [owner: string]: Pool
}

/**
 * 扫几个站：关键词请求量按站数线性涨，但只扫三个站会漏不少冷门片
 * （同一个词，A 站只有前 10 条，B 站有另一批），五个站刚好覆盖到能用的站。
 */
const SCAN_SITES = 4
/** 一次调用扫几个关键词（4 站 × 6 词 = 24 个并发请求，站点扛得住，单轮也不会太久） */
const BATCH = 6

let db: Store | null = null
let bundledDb: Store | null | undefined
let saveTimer: NodeJS.Timeout | undefined

function file(): string {
  return join(dataDir(), 'ip-cache.json')
}

function bundledFile(): string | null {
  const dirs: string[] = []
  if (process.resourcesPath) dirs.push(process.resourcesPath)
  try {
    dirs.push(join(app.getAppPath(), 'build'))
  } catch {
    /* ignore */
  }
  for (const dir of dirs) {
    const f = join(dir, 'ipcache.json')
    if (existsSync(f)) return f
  }
  return null
}

function loadBundled(): Store | null {
  if (bundledDb !== undefined) return bundledDb
  bundledDb = null
  const f = bundledFile()
  if (!f) return null
  try {
    const j = JSON.parse(readFileSync(f, 'utf8')) as Store
    if (j && typeof j === 'object') bundledDb = j
  } catch {
    /* 快照坏了就当没有，退回联网扫描 */
  }
  return bundledDb
}

function load(): Store {
  if (db) return db
  try {
    if (existsSync(file())) {
      const raw = JSON.parse(readFileSync(file(), 'utf8')) as Store
      db = normalizeStore(raw)
    }
  } catch {
    db = null
  }
  if (!db) db = {}
  // 快照兜底：随包片池始终并进本地缓存，保证新版本补的片能直接出现
  const baked = loadBundled()
  if (baked) {
    let changed = false
    const freshBaked = normalizeStore(baked)
    for (const owner of OWNERS) {
      const bp = freshBaked[owner]
      const bi = bp?.items ?? []
      if (!bp || !bi.length) continue
      const local = db[owner]
      const merged = dedupe([...bi, ...(local?.items ?? [])])
      if (
        !local ||
        merged.length !== local.items.length ||
        merged.some((v, i) => v.siteId !== local.items[i]?.siteId || v.vodId !== local.items[i]?.vodId)
      ) {
        db[owner] = { at: Math.max(local?.at || 0, bp.at || 0), items: merged }
        changed = true
      }
    }
    if (changed) persist()
  }
  return db
}

/**
 * 旧缓存里的 ip 标签只有 owner/kind/series/no/line；规则表升级后（新增宇宙、年份、新片）
 * 在读进来时重新打一遍标签，避免旧的 ip-cache.json 把新字段挡在门外。
 */
function refreshItem(v: Vod): Vod | null {
  if (!v?.ip) return null
  // 采集站偶尔把 vod_year 返回成数字；界面按字符串调 .trim()，这里统一兜成字符串
  const year = v.year == null ? v.year : String(v.year)
  const t = ipTagOf(v.name, year, v.typeName)
  // 规则收紧或旧缓存里是采集站错标条目时，重打标签认不出就丢弃，
  // 避免「假如爱有天意」「钢铁之心(电影版)」这类脏数据一直留在本地。
  if (!t || t.owner !== v.ip.owner) return null
  return { ...v, year, ip: { ...v.ip, ...t } }
}

function normalizeStore(s: Store): Store {
  const out: Store = {}
  if (!s || typeof s !== 'object') return out
  for (const [k, pool] of Object.entries(s)) {
    out[k] =
      pool && Array.isArray(pool.items)
        ? {
            ...pool,
            items: pool.items.map(refreshItem).filter((v): v is Vod => v !== null)
          }
        : pool
  }
  return out
}

function persist(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    try {
      mkdirSync(dataDir(), { recursive: true })
      writeFileSync(file(), JSON.stringify(load()))
    } catch {
      /* ignore */
    }
  }, 1200)
}

/** 同一部片在多个站都有：优先留有封面的；不同年份的同名续集不能互相吞 */
function dedupe(list: Vod[]): Vod[] {
  const merged = new Map<string, Vod>()
  for (const v of list) {
    const k = `${v.ip?.owner}|${v.ip?.series}|${v.ip?.kind}|${v.ip?.no}|${v.ip?.year ?? v.year ?? ''}`
    const had = merged.get(k)
    if (!had || (!had.pic && v.pic)) merged.set(k, v)
  }
  return [...merged.values()]
}

/** 单次请求硬超时：慢站挂住也不能拖住整批。返回 null 表示这个站这次没响应 */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([
    p.catch(() => null),
    new Promise<T | null>((r) => setTimeout(() => r(null), ms))
  ])
}

/** 这一轮没响应的站：后面几轮就别再浪费并发在它身上 */
const deadSites = new Set<string>()

function pickSites(): { id: string; name: string; api: string }[] {
  // B站 / M3U / 脚本 / 猫源这类片源字段差异大，漫威/DC 扫描只走 CMS 直连站
  const all = activeSites().filter((s) => !s.kind || s.kind === 'cms')
  const alive = all.filter((s) => !deadSites.has(s.id))
  // 活着的站排前面，不够再用没响应的补齐；不能因为活站不到 2 个就退回前 4 个死站
  const ordered = [...alive, ...all.filter((s) => deadSites.has(s.id))]
  return ordered.slice(0, SCAN_SITES)
}

interface ScanState {
  owner: Owner
  cursor: number
  keywords: string[]
  items: Vod[]
  seen: Set<string>
  busy: boolean
}

const scans = new Map<Owner, ScanState>()

function stateOf(owner: Owner): ScanState {
  const had = scans.get(owner)
  const keywords = ipKeywords(owner)
  if (had && had.cursor < had.keywords.length && had.keywords.length === keywords.length) return had
  const st: ScanState = {
    owner,
    cursor: 0,
    keywords,
    items: [],
    seen: new Set(),
    busy: false
  }
  scans.set(owner, st)
  return st
}

/** 扫一小批关键词（每个关键词并行问几个站），扫完把新认出来的片塞进 state */
async function bite(st: ScanState): Promise<void> {
  if (st.busy) return
  st.busy = true
  const slice = st.keywords.slice(st.cursor, st.cursor + BATCH)
  st.cursor += slice.length
  const sites = pickSites()
  try {
    await Promise.all(
      slice.flatMap((kw) =>
        sites.map(async (site) => {
          const got = await withTimeout(searchSite(site, kw, 5000), 7000)
          // 整站没响应（null）记一笔，下一轮不再占并发
          if (got === null) deadSites.add(site.id)
          for (const v of got ?? []) {
            if (v.ip) continue
            const tag = ipTagOf(v.name, v.year, v.typeName)
            if (!tag || tag.owner !== st.owner) continue
            const key = `${v.siteId}-${v.vodId}`
            if (st.seen.has(key)) continue
            st.seen.add(key)
            st.items.push({ ...v, ip: tag })
          }
        })
      )
    )
  } catch {
    /* 单站单关键词失败不影响整批 */
  } finally {
    st.busy = false
  }

  if (st.cursor >= st.keywords.length) {
    const all = load()
    const prev = all[st.owner]?.items ?? []
    // 新扫到的优先，旧的（含内置快照）保留，只加不丢
    all[st.owner] = { at: Date.now(), items: dedupe([...st.items, ...prev]) }
    persist()
    scans.delete(st.owner)
  }
}

export interface IpFeedResult {
  items: Vod[]
  running: boolean
  done: number
  total: number
  /** 缓存时间戳，0 表示还没扫过 */
  at: number
}

function warmCovers(items: Vod[]): void {
  prefetchCovers(items.map((v) => v.pic).filter((u) => /^https?:\/\//i.test(u || '')))
}

/**
 * 开机预热：把随包 / 本地片池读进内存并催一遍封面缓存，界面一点漫威 / DC 就能直接出卡。
 */
export function warmIpFeeds(): void {
  const all = load()
  for (const owner of OWNERS) {
    const items = all[owner]?.items ?? []
    if (items.length) {
      warmCovers(items)
    } else {
      // 没快照的旧环境才需要联网慢慢扫
      void ipFeed(owner).catch(() => {})
    }
  }
}

/**
 * 前端入口：有缓存就直接给（不再按 TTL 过期重扫）；
 * 缓存为空或手动「重扫」时才联网，每次推进一批关键词。
 */
export async function ipFeed(owner: Owner, force = false): Promise<IpFeedResult> {
  const pool = load()[owner]
  if (!force && !scans.has(owner) && pool && pool.items.length) {
    warmCovers(pool.items)
    return { items: pool.items, running: false, done: 0, total: 0, at: pool.at }
  }

  if (force) {
    scans.delete(owner)
    deadSites.clear()
  }

  const st = stateOf(owner)
  await bite(st)

  const fresh = load()[owner]
  if (!scans.has(owner) && fresh) {
    warmCovers(fresh.items)
    return { items: fresh.items, running: false, done: st.keywords.length, total: st.keywords.length, at: fresh.at }
  }
  return {
    items: pool?.items ?? dedupe(st.items),
    running: true,
    done: Math.min(st.cursor, st.keywords.length),
    total: st.keywords.length,
    at: pool?.at ?? 0
  }
}