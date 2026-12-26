import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'
import { app, net, session } from 'electron'
import type {
  AllLineItem,
  AppInfo,
  AppSettings,
  CatKey,
  FavoriteItem,
  FollowCheckResult,
  FollowInput,
  FollowItem,
  HistoryGroup,
  HistoryItem,
  HomeSection,
  LiveGroup,
  LiveSpeedItem,
  PlayPayload,
  RankBoard,
  RankEntry,
  Site,
  Subscription,
  TodayPick,
  TodayPicks,
  Vod,
  VodBundle,
  VodDetail
} from '@shared/types'
import { detailSite, listClasses, listSite, searchSite, fetchText, normalizePicUrl } from './cms'
import { clearM3uCache, looksLikeM3u, m3uClasses, m3uDetail, m3uList, m3uSearch, validateM3uText } from './m3u'
import {
  catPawSites,
  prepareCatPawBundle,
  runtimeClasses,
  runtimeDetail,
  runtimeList,
  runtimePlay,
  runtimeSearch
} from './runtime'
import { biliClasses, biliDetail, biliList, biliSearch } from './bili'
import { isAdult } from '@shared/adult'
import { curatedOf, CURATED, curatedRank } from '@shared/curated'
import type { CuratedCat } from '@shared/curated'
import { builtinLive, loadLive, parseLiveJson, parseLiveText } from './live'
import { PRESET_LIVE, PRESET_SITES } from './preset'
import { JsonFile, dataDir } from './store'
import { followHasUpdate, parseEpisodeCount } from '@shared/follow'
import { metaBackdrop } from './meta'
import { cleanBackdropUrl, externalBackdrop } from './backdrop'
import {
  catFilterActive,
  genreTextMatches,
  isFilterCat,
  matchCatFilter,
  normalizeCatFilter,
  regionIdOf,
  regionServerValue
} from '@shared/catfilter'
import type { CatFilter, FilterCat } from '@shared/catfilter'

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
  bgColor: '#000000',
  bgSwatches: [],
  accentSwatches: [],
  bgImage: 'aurora',
  bgOn: true,
  bgBlur: 7,  bgStrength: 100,  bgBrightness: 26,
  bgContrast: 0,
  textBrightness: 50,
  upscale: 'off',
  videoZoom: 'default',
  decodeMode: 'hard',
  homeLimit: 18,
  autoNext: true,
  danmaku: true,
  danmakuOpacity: 0.85,
  danmakuArea: 0.2,
  danmakuShift: false,
  dockBar: false,
  danmakuFontSize: 25,
  danmakuLineGap: 1.6,
  danmakuSpeed: 150,
  danmakuNoOverlap: true,
  danmakuMerge: true,
  danmakuOnlyDandan: false,
  mediaSession: false,
  bufSec: 30,
  preverify: false,
  holdRate: 2,
  specBadges: true,
  syncDir: 'D:\\BaiduSyncdisk\\MovieSMX',
  syncOn: false,
  syncMins: 10,
  followNotify: true,
  followMins: 30,
  followSyncUrl: '',
  followSyncCode: '',
  followSyncOn: true,
  bangumiAccessToken: '',
  bangumiUsername: '',
  bangumiSyncEnable: false,
  bangumiSyncPriority: 0,
  bangumiSyncAt: 0,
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
const followStore = new JsonFile<FollowItem[]>('follows.json', [])
const followTombStore = new JsonFile<Record<string, number>>('follow-tombs.json', {})
const subTombStore = new JsonFile<Record<string, number>>('sub-tombs.json', {})

interface PrivacyStore {
  salt?: string
  pinHash?: string
  favorites: FavoriteItem[]
  history: HistoryItem[]
}
const privacyStore = new JsonFile<PrivacyStore>('privacy.json', { favorites: [], history: [] })
/** 隐私空间解锁状态只在本次运行有效，重启软件自动重新上锁 */
let privacyUnlocked = false

export function getSettings(): AppSettings {
  // 老存档里没有后加的字段：读的时候用默认值补齐，别让界面拿到 undefined
  const s = { ...DEFAULT_SETTINGS, ...settingsStore.get() }
  // 旧版 Anime4K 多档已下线，4K 超分只保留 FSR，老配置里开着的档位统一迁到 fsr
  if (s.upscale && s.upscale !== 'off' && s.upscale !== 'fsr') s.upscale = 'fsr'
  // 旧版「16:9 / 4:3 画框」已合并为拉伸铺满，老配置统一迁过去
  if ((s.videoZoom as string) === '16:9' || (s.videoZoom as string) === '4:3') s.videoZoom = 'fill'
  return s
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

/** 订阅源在同步里的唯一键：按 URL（去掉首尾空白、忽略大小写）去重 */
export function subUrlKey(url: string): string {
  return `s|${String(url ?? '').trim().toLowerCase()}`
}

export function getSubTombs(): Record<string, number> {
  return { ...subTombStore.get() }
}

/** 应用合并后的订阅源与墓碑；由同步模块调用，不触发循环同步 */
export function applySubSyncState(list: Subscription[], tombs: Record<string, number>): void {
  const now = Date.now()
  const ttl = 90 * 24 * 60 * 60 * 1000
  const nextTombs: Record<string, number> = {}
  for (const [k, v] of Object.entries(tombs || {})) {
    if (typeof v === 'number' && Number.isFinite(v) && v > now - ttl) nextTombs[k] = v
  }
  subTombStore.set(nextTombs)
  subStore.set((Array.isArray(list) ? list : []).filter((s) => s && s.id))
}

export function flushStores(): void {
  libStore.flush()
  followStore.flush()
  followTombStore.flush()
  subStore.flush()
  subTombStore.flush()
  settingsStore.flush()
  privacyStore.flush()
}

/* -------------------------------------------------------------- 订阅管理 */

interface TvBoxSite {
  key?: string
  name?: string
  api?: string
  type?: number | string
  kind?: string
  enabled?: boolean
  ext?: unknown
  jar?: string
}

interface TvBoxConfig {
  sites?: TvBoxSite[]
  lives?: { name?: string; url?: string }[]
  urls?: unknown
  repos?: unknown
}

function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function shortHash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

function cleanUrlText(s: string): string {
  return s.replace(/^\uFEFF/, '').trim()
}

/** TVBox 配置经常带 // 注释、尾逗号，宽松解析一下，别一上来就判死 */
function parseLooseJson(text: string): unknown {
  const clean = cleanUrlText(text)
  let out = ''
  let inStr = false
  let quote = ''
  let esc = false
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]
    if (inStr) {
      out += ch
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === quote) {
        inStr = false
        quote = ''
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      inStr = true
      quote = ch
      out += ch
      continue
    }
    if (ch === '/' && clean[i + 1] === '/') {
      while (i < clean.length && clean[i] !== '\n') i++
      out += '\n'
      continue
    }
    if (ch === '/' && clean[i + 1] === '*') {
      i += 2
      while (i < clean.length && !(clean[i] === '*' && clean[i + 1] === '/')) i++
      i++
      continue
    }
    out += ch
  }
  out = out.replace(/,\s*([}\]])/g, '$1')
  return JSON.parse(out)
}

function extOf(s: TvBoxSite): string | undefined {
  if (s.ext === undefined || s.ext === null || s.ext === '') return undefined
  return typeof s.ext === 'string' ? s.ext : JSON.stringify(s.ext)
}

function resolveRefUrl(ref: string, base?: string): string {
  const t = ref.trim()
  if (/^https?:\/\//i.test(t) || !base) return t
  if (/^[a-z]:[\\/]/i.test(t) || t.startsWith('/')) return t
  try {
    if (/^https?:\/\//i.test(base)) return new URL(t, base).toString()
  } catch {
    /* ignore */
  }
  return t
}

/** 第三方 TVBox 配置里的站点类型映射到 MovieSMX 的站点类型 */
function siteKindOf(s: TvBoxSite, api: string): Site['kind'] {
  const raw = `${s.kind ?? ''} ${s.type ?? ''} ${api}`.toLowerCase()
  if (raw.includes('bili')) return 'bili'
  if (/bilibili\.com/i.test(api)) return 'bili'
  if (/\.m3u8?(?:[?#]|$)/i.test(api)) return 'm3u'
  if (/\.m?js(?:[?#]|$)/i.test(api)) return 'drpy'
  return undefined
}

function toSites(raw: TvBoxSite[] | undefined, stamp: number, baseUrl?: string): Site[] {
  const out: Site[] = []
  for (const s of raw ?? []) {
    const apiRaw = String(s.api ?? '').trim()
    const name = String(s.name ?? s.key ?? '').trim()
    if (!name && !apiRaw) continue
    const key = String(s.key ?? '').trim() || name || apiRaw
    const ext = extOf(s)
    const lower = `${s.kind ?? ''} ${s.type ?? ''} ${apiRaw} ${s.jar ?? ''}`.toLowerCase()
    const siteBase = {
      id: key || newId('s'),
      name: name || '未命名站点',
      enabled: s.enabled !== false,
      ...(ext ? { ext } : {}),
      syncedAt: stamp
    }
    // 1. HTTP(S) 直连：CMS / M3U / JS
    if (/^https?:\/\//i.test(apiRaw)) {
      const api = apiRaw
      const kind = siteKindOf(s, api)
      out.push({ ...siteBase, api, ...(kind ? { kind } : {}) })
      continue
    }
    // 2. csp_*：XBPQ 配置 / drpy JS / CatPaw 服务包
    if (/^(?:csp_|cat:|drpy|js:|xbpq)/i.test(apiRaw) || lower.includes('xbpq')) {
      const extStr = typeof s.ext === 'string' ? resolveRefUrl(s.ext, baseUrl) : ext
      if (lower.includes('xbpq') || lower.includes('xbiu')) {
        out.push({ ...siteBase, api: `xbpq://${encodeURIComponent(key)}`, kind: 'xbpq', ...(extStr ? { ext: extStr } : {}) })
        continue
      }
      if (lower.includes('catpaw') || /cat:node/i.test(apiRaw)) {
        if (extStr && /\.m?js(?:\.md5)?(?:[?#]|$)/i.test(extStr)) {
          out.push({ ...siteBase, api: extStr, kind: 'drpy' })
        }
        continue
      }
      if (lower.includes('drpy') || lower.includes('hipy') || /\.m?js(?:[?#]|$)/i.test(extStr ?? '')) {
        if (extStr && /^https?:\/\//i.test(extStr)) {
          out.push({ ...siteBase, api: extStr, kind: 'drpy' })
        }
        continue
      }
      // 其它 jar / 专用 csp_ 类爬虫没有对应 Java/Dex 运行时，跳过不硬塞
      continue
    }
    // 3. 相对脚本地址：按订阅所在地址补全
    if (baseUrl && /\.m?js(?:[?#]|$)/i.test(apiRaw) && !/^[a-z]:[\\/]/i.test(apiRaw)) {
      const api = resolveRefUrl(apiRaw, baseUrl)
      if (/^https?:\/\//i.test(api)) out.push({ ...siteBase, api, kind: 'drpy' })
      continue
    }
    // 4. M3U 虚拟站点（猫源生成的 catpaw:// 也可能从备份里恢复）
    if (/^catpaw:\/\//i.test(apiRaw)) {
      out.push({ ...siteBase, api: apiRaw, kind: 'catpaw' })
    }
  }
  return out
}

export function listSubs(): Subscription[] {
  return subStore.get()
}

/** 单接口地址生成稳定的站点 id：同一地址同步后 id 不变，历史记录不会丢 */
function singleApiSiteId(url: string): string {
  let host = 'api'
  try {
    host = new URL(url).hostname.replace(/[^a-zA-Z0-9]/g, '_')
  } catch {
    /* ignore */
  }
  let hash = 5381
  for (let i = 0; i < url.length; i++) hash = ((hash << 5) + hash + url.charCodeAt(i)) | 0
  return `api_${host}_${(hash >>> 0).toString(36)}`
}

function singleApiHost(url: string): string {
  try {
    return new URL(url).hostname || '单接口源'
  } catch {
    return '单接口源'
  }
}

/** 识别直接把苹果 CMS 点播接口当订阅地址时返回的 JSON（没有 sites，只有 code/list/page） */
function isSingleApiJson(json: unknown): boolean {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return false
  const j = json as { code?: unknown; msg?: unknown; list?: unknown; page?: unknown; total?: unknown }
  if (j.code === 1 && Array.isArray(j.list)) return true
  return j.code === 1 && 'msg' in j && (typeof j.page === 'number' || typeof j.total === 'number')
}

function repoEntries(json: TvBoxConfig): { url: string; name?: string }[] {
  const out: { url: string; name?: string }[] = []
  for (const key of ['urls', 'repos'] as const) {
    const val = json[key]
    const arr = Array.isArray(val) ? val : typeof val === 'string' ? [val] : []
    for (const item of arr) {
      if (typeof item === 'string' && item.trim()) out.push({ url: item.trim() })
      else if (item && typeof item === 'object') {
        const o = item as { url?: unknown; name?: unknown; title?: unknown }
        if (typeof o.url === 'string' && o.url.trim()) {
          out.push({ url: o.url.trim(), name: typeof o.name === 'string' ? o.name : typeof o.title === 'string' ? o.title : undefined })
        }
      }
    }
  }
  return out
}

function detectJsKind(code: string): 'drpy' | 'catvod' {
  if (/__jsEvalReturn|class\s+Spider\b|homeContent\s*[:(]/.test(code)) return 'catvod'
  return 'drpy'
}

/** 解析一份配置文本：M3U / 单仓 / 多仓 / 单接口 */
async function parseConfigBody(
  text: string,
  sourceUrl: string,
  stamp: number,
  depth: number,
  visited: Set<string>,
  repoName?: string
): Promise<{ sites: Site[]; live: { name: string; url: string }[]; singleApi: boolean }> {
  const body = cleanUrlText(text)
  if (!body) {
    throw new Error('这个地址返回的内容是空的，可能接口已经失效或需要验证，换一个接口地址试试')
  }
  if (looksLikeM3u(body)) {
    validateM3uText(body)
    return {
      sites: [
        {
          id: `m3u_${shortHash(sourceUrl)}`,
          name: repoName || 'M3U 点播源',
          api: sourceUrl,
          kind: 'm3u',
          enabled: true,
          syncedAt: stamp
        }
      ],
      live: [],
      singleApi: false
    }
  }
  if (body.startsWith('<')) {
    throw new Error('这个地址返回的是网页（HTML），不是订阅配置 JSON 或 M3U 播放列表；可能地址失效，或者把网站首页填进来了')
  }
  let json: TvBoxConfig
  try {
    json = parseLooseJson(body) as TvBoxConfig
  } catch {
    throw new Error('这个地址返回的内容不是有效的 JSON / M3U 配置，可能不是订阅接口，或者内容已经损坏')
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error('这个配置格式不对：最外层应该是一个 JSON 对象')
  }
  // 多仓：{ urls: [...] } / { repos: [...] }，递归展开所有子仓
  const repos = repoEntries(json)
  if (repos.length) {
    if (depth >= 6) throw new Error('多仓嵌套超过 6 层，可能配置写错了或者循环引用')
    const sites: Site[] = []
    const liveMap = new Map<string, { name: string; url: string }>()
    const failed: string[] = []
    for (const repo of repos) {
      const childUrl = resolveRefUrl(repo.url, sourceUrl)
      if (visited.has(childUrl)) continue
      visited.add(childUrl)
      try {
        const isFile = !/^https?:\/\//i.test(childUrl)
        const childText = await loadSubText(childUrl, isFile)
        const child = await parseConfigBody(childText, childUrl, stamp, depth + 1, visited, repo.name)
        const prefix = repo.name?.trim()
        for (const s of child.sites) {
          const site = prefix && !s.name.startsWith(prefix) ? { ...s, name: `${prefix} · ${s.name}` } : s
          if (!sites.some((x) => x.api === site.api)) sites.push(site)
        }
        for (const l of child.live) if (!liveMap.has(l.url)) liveMap.set(l.url, l)
      } catch (err) {
        failed.push(`${repo.name || repo.url}: ${(err as Error).message}`)
      }
    }
    if (!sites.length && !liveMap.size) {
      throw new Error(`多仓里的子仓都读取失败${failed[0] ? `：${failed[0]}` : ''}`)
    }
    return { sites, live: [...liveMap.values()], singleApi: false }
  }
  if (Array.isArray(json.sites) && json.sites.length > 0) {
    return {
      sites: toSites(json.sites, stamp, sourceUrl),
      live: (json.lives ?? [])
        .filter((l) => typeof l.url === 'string')
        .map((l) => ({ name: l.name ?? '直播源', url: l.url as string })),
      singleApi: false
    }
  }
  if (/^https?:\/\//i.test(sourceUrl) && isSingleApiJson(json)) {
    const name = repoName?.trim() || singleApiHost(sourceUrl)
    return {
      sites: [
        {
          id: singleApiSiteId(sourceUrl),
          name,
          api: sourceUrl,
          enabled: true,
          syncedAt: stamp
        }
      ],
      live: [],
      singleApi: true
    }
  }
  throw new Error('这个配置里没有可用的站点：支持 TVBox sites 配置、多仓 urls/repos、苹果CMS 单接口和 M3U 点播列表')
}

/** 把网络/文件读取的英文底层报错翻成人话 */
function friendlySubFetchError(err: unknown, isFile: boolean): string {
  const raw = String((err as Error)?.message || err || '').trim()
  if (/abort|timed?\s*out|timeout/i.test(raw)) return '连接超时，请检查网络或代理后重试'
  const http = raw.match(/HTTP\s+(\d{3})/i)
  if (http) {
    const code = http[1]
    if (code === '401') return '接口返回 401：需要登录或授权后才能访问'
    if (code === '403') return '接口返回 403：站点拒绝了访问，可能需要验证或防盗链'
    if (code === '404') return '接口返回 404：地址不存在，可能接口已经失效或地址填错了'
    if (code === '410') return '接口返回 410：这个地址已经永久失效，请更换新地址'
    if (/^5\d\d$/.test(code)) return `接口服务器出错（HTTP ${code}），暂时不可用，请稍后再试`
    return `接口返回 HTTP ${code}，无法获取配置`
  }
  if (/ENOENT|no such file/i.test(raw)) {
    return isFile ? '找不到这个本地文件，请检查路径是否正确' : '地址无法访问，请检查网址是否正确'
  }
  if (/EACCES|permission denied|EPERM/i.test(raw)) return '没有权限读取这个文件，请检查文件权限'
  if (/fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|socket|network|net::ERR|failed to fetch/i.test(raw)) {
    return isFile ? '读取本地文件失败，请检查路径和权限' : '连接不上这个地址，请检查网址是否正确、网络或代理是否正常'
  }
  return raw || '获取配置失败，请稍后重试'
}

async function loadSubText(clean: string, isFile: boolean): Promise<string> {
  try {
    return isFile ? readFileSync(clean, 'utf8') : await fetchText(clean)
  } catch (err) {
    throw new Error(friendlySubFetchError(err, isFile))
  }
}

interface LoadedSub {
  sites: Site[]
  live: { name: string; url: string }[]
  singleApi: boolean
  sourceType: 'config' | 'single' | 'm3u' | 'catpaw' | 'js'
}

async function loadSubscription(clean: string, customName: string | undefined, stamp: number): Promise<LoadedSub> {
  const isFile = !/^https?:\/\//i.test(clean)
  // 猫源标准入口 .js.md5，或者直接填打包好的猫源 index.js
  if (/\.js\.md5(?:[?#]|$)/i.test(clean)) {
    const installed = await prepareCatPawBundle(clean)
    if (!installed) throw new Error('猫源入口不是有效的 .js.md5 地址')
    const sites = await catPawSites(clean)
    return { sites, live: [], singleApi: false, sourceType: 'catpaw' }
  }
  if (/\.m?js(?:[?#]|$)/i.test(clean)) {
    let bundle = null
    try {
      bundle = await prepareCatPawBundle(clean)
    } catch (err) {
      if (!/\.js\.md5/i.test(clean)) throw err
    }
    if (bundle) {
      const sites = await catPawSites(clean)
      return { sites, live: [], singleApi: false, sourceType: 'catpaw' }
    }
    const code = await loadSubText(clean, isFile)
    if (!code.trim()) throw new Error('这个 JS 文件是空的')
    const name = customName?.trim() || clean.split(/[\\/]/).pop()?.replace(/\.m?js$/i, '') || 'JS 片源'
    return {
      sites: [
        {
          id: `js_${shortHash(clean)}`,
          name,
          api: clean,
          kind: detectJsKind(code),
          enabled: true,
          syncedAt: stamp
        }
      ],
      live: [],
      singleApi: false,
      sourceType: 'js'
    }
  }
  const text = await loadSubText(clean, isFile)
  const parsed = await parseConfigBody(text, clean, stamp, 0, new Set())
  const sourceType: LoadedSub['sourceType'] = parsed.singleApi
    ? 'single'
    : parsed.sites.length === 1 && parsed.sites[0].kind === 'm3u'
      ? 'm3u'
      : 'config'
  return { ...parsed, sourceType }
}

function subDefaultName(clean: string, customName: string | undefined, loaded: LoadedSub): string {
  if (customName?.trim()) return customName.trim()
  if (loaded.sourceType === 'single') return singleApiHost(clean)
  if (loaded.sourceType === 'catpaw') {
    try {
      return `猫源 · ${new URL(clean).hostname}`
    } catch {
      return '猫源'
    }
  }
  return clean.split(/[\\/]/).pop()?.replace(/\.(?:json|m3u8?|txt|m?js|js\.md5)$/i, '') || '订阅'
}

export async function addSub(url: string, name?: string): Promise<Subscription> {
  const clean = url.trim()
  if (!clean) throw new Error('订阅地址不能为空')
  const isFile = !/^https?:\/\//i.test(clean)
  if (isFile && /^[a-z0-9\u4e00-\u9fa5.-]+\.[a-z]{2,}(:\d+)?(\/|$)/i.test(clean)) {
    throw new Error('网址需要以 http:// 或 https:// 开头，填完整地址再试')
  }
  const stamp = Date.now()
  const loaded = await loadSubscription(clean, name, stamp)
  const sub: Subscription = {
    id: newId('sub'),
    name: subDefaultName(clean, name, loaded),
    url: clean,
    enabled: true,
    sites: loaded.sites,
    live: loaded.live,
    syncedAt: stamp,
    sourceType: loaded.sourceType
  }
  subStore.update((list) => [...list, sub])
  return sub
}

export function removeSub(id: string): Subscription[] {
  const target = subStore.get().find((s) => s.id === id)
  // 有远程 URL 的订阅删掉时留墓碑，避免别的设备下一次同步又把它加回来
  if (target?.url && /^https?:\/\//i.test(target.url)) {
    const k = subUrlKey(target.url)
    subTombStore.update((t) => ({ ...t, [k]: Date.now() }))
  }
  return subStore.update((list) => list.filter((s) => s.id !== id))
}

export function toggleSub(id: string, enabled: boolean): Subscription[] {
  return subStore.update((list) => list.map((s) => (s.id === id ? { ...s, enabled } : s)))
}

/** D37 隐私空间：把某个订阅设为隐藏（平时不参与搜索和首页，只在隐私空间解锁后可见） */
export function setSubHidden(id: string, hidden: boolean): Subscription[] {
  return subStore.update((list) => list.map((s) => (s.id === id ? { ...s, hidden: hidden || undefined } : s)))
}

export async function syncSub(id: string): Promise<Subscription> {
  const sub = subStore.get().find((s) => s.id === id)
  if (!sub) throw new Error('订阅不存在')
  try {
    const stamp = Date.now()
    let loaded: LoadedSub
    const isCatPaw =
      /\.js\.md5(?:[?#]|$)/i.test(sub.url) ||
      (sub.sites.length > 0 && sub.sites.every((s) => s.kind === 'catpaw'))
    if (isCatPaw) {
      // 每次同步都重新拉取并校验猫源包；本地路径没有 .md5 也直接重读 index.js
      await prepareCatPawBundle(sub.url)
      const sites = await catPawSites(sub.url)
      loaded = { sites, live: [], singleApi: false, sourceType: 'catpaw' }
    } else {
      loaded = await loadSubscription(sub.url, sub.name, stamp)
    }
    // 站点 id 按 api 复用，历史记录才不会对不上
    const old = new Map(sub.sites.map((s) => [s.api, s]))
    const sites = loaded.sites.map((s) => ({ ...s, id: old.get(s.api)?.id ?? s.id }))
    const next: Subscription = {
      ...sub,
      sites,
      live: loaded.live,
      syncedAt: stamp,
      error: undefined,
      sourceType: loaded.sourceType
    }
    subStore.update((list) => list.map((s) => (s.id === id ? next : s)))
    clearM3uCache()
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

/** 所有启用的站点（D37：隐藏订阅不参与日常搜索/首页） */
export function activeSites(): Site[] {
  return subStore
    .get()
    .filter((s) => s.enabled && !s.hidden)
    .flatMap((s) => s.sites)
    .filter((s) => s.enabled)
}

/** 只属于隐藏订阅的站点（隐私空间专用） */
function hiddenSites(): Site[] {
  return subStore
    .get()
    .filter((s) => s.enabled && s.hidden)
    .flatMap((s) => s.sites)
    .filter((s) => s.enabled)
}

/** 详情/播放找站点：正常站点随时可用；隐藏订阅只有隐私空间解锁后才能访问 */
function usableSite(siteId: string): Site | undefined {
  const normal = activeSites().find((s) => s.id === siteId)
  if (normal) return normal
  if (privacyUnlocked) return hiddenSites().find((s) => s.id === siteId)
  return undefined
}

/** 只存在于隐藏订阅里的站点：这些站点的旧收藏/历史不能出现在外面的片库 */
function hiddenOnlySiteIds(): Set<string> {
  const visible = new Set(activeSites().map((s) => s.id))
  return new Set(hiddenSites().filter((s) => !visible.has(s.id)).map((s) => s.id))
}

/* ------------------------------------------------------------------ 缓存 */

const cache = new Map<string, { at: number; data: unknown }>()
const inflight = new Map<string, Promise<unknown>>()
/** 同名片搜索的分批结果订阅：每有一个站点返回就推给等待中的播放浮层 */
const searchSubs = new Map<string, Set<(bundles: VodBundle[]) => void>>()
const searchLatest = new Map<string, VodBundle[]>()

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
        cached(`list:${site.id}:${pg}`, 10 * 60_000, () => listSiteAny(site, pg)).catch(() => [] as Vod[])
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
 * 站点分类名 → 我们的大类。顺序有意义：
 * 纪录片、动漫、综艺次之，剩下的按「剧」和「片」兜底（连续剧 / 动作片）。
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

/** 站点分流：B站 / M3U / JS 脚本 / 猫源走各自适配，其余走苹果 CMS JSON 接口 */
function isRuntimeKind(kind: Site['kind']): boolean {
  return kind === 'catvod' || kind === 'drpy' || kind === 'xbpq' || kind === 'catpaw'
}

async function listSiteAny(
  site: Site,
  pg: number,
  typeId?: string,
  timeout = 10000,
  extra?: { year?: string; area?: string }
): Promise<Vod[]> {
  if (site.kind === 'bili') return biliList(site, typeId ?? '', pg)
  if (site.kind === 'm3u') return m3uList(site, pg, typeId, timeout)
  if (isRuntimeKind(site.kind)) return runtimeList(site, pg, typeId, timeout)
  return listSite(site, pg, typeId, timeout, extra)
}

async function searchSiteAny(site: Site, keyword: string, timeout = 10000): Promise<Vod[]> {
  if (site.kind === 'bili') return biliSearch(site, keyword, 1)
  if (site.kind === 'm3u') return m3uSearch(site, keyword, timeout)
  if (isRuntimeKind(site.kind)) return runtimeSearch(site, keyword, timeout)
  return searchSite(site, keyword, timeout)
}

async function detailSiteAny(site: Site, vodId: string): Promise<VodDetail | null> {
  if (site.kind === 'bili') return biliDetail(site, vodId)
  if (site.kind === 'm3u') return m3uDetail(site, vodId)
  if (isRuntimeKind(site.kind)) return runtimeDetail(site, vodId)
  return detailSite(site, vodId)
}

const classCache = new Map<string, { at: number; types: SiteClass[] }>()

/** 站点分类表，半小时内不重复问（分类几乎不变） */
async function siteClasses(site: Site): Promise<SiteClass[]> {
  const hit = classCache.get(site.id)
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.types
  try {
    const types =
      site.kind === 'bili'
        ? (await biliClasses(site)).map((c) => ({ id: c.id, pid: '0', name: c.name }))
        : site.kind === 'm3u'
          ? await m3uClasses(site)
          : isRuntimeKind(site.kind)
            ? await runtimeClasses(site)
            : await listClasses(site)
    classCache.set(site.id, { at: Date.now(), types })
    return types
  } catch {
    classCache.set(site.id, { at: Date.now(), types: [] })
    return []
  }
}

/** 脚本/猫源源在播放页选择的线路和集 id 交给运行时解析成真实地址 */
export async function resolveRuntimePlay(siteId: string, flag: string, id: string): Promise<string> {
  const site = usableSite(siteId)
  if (!site) throw new Error('片源不存在或已停用')
  if (!isRuntimeKind(site.kind)) throw new Error('这个片源不需要运行时解析')
  return runtimePlay(site, flag, id)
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
async function categoryBaseFeed(
  bucket: CatKey,
  page = 0
): Promise<{ items: Vod[]; hasMore: boolean }> {
  const allActive = activeSites()
  const sites = allActive.slice(0, 6)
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
      listSiteAny(p.site, p.pg, p.typeId, 7000)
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

/* ------------------------------------------------- 分类筛选（年份 / 地区 / 类型） */

const FILTER_PAGE_SIZE = 36
const FILTER_POOL_TARGET = 72
const FILTER_POOL_PAGES = 2
const FILTER_FETCH_TIMEOUT = 6500

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<(R | null)[]> {
  const out: (R | null)[] = new Array(items.length).fill(null)
  let idx = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = idx++
      if (i >= items.length) return
      try {
        out[i] = await fn(items[i])
      } catch {
        out[i] = null
      }
    }
  })
  await Promise.all(workers)
  return out
}

function filterServerParams(filter: CatFilter): { year?: string; area?: string } {
  const out: { year?: string; area?: string } = {}
  if (/^\d{4}$/.test(filter.year)) out.year = filter.year
  const area = regionServerValue(filter.region)
  if (area) out.area = area
  return out
}

/** 先按站点分类名收窄请求范围：电影看类型，剧集/综艺/动漫看地区；收不到就退回全部 */
function pickFilterTypes(bucket: FilterCat, types: SiteClass[], filter: CatFilter): string[] {
  const ids: string[] = []
  for (const t of types) {
    if (catOf(t.name) !== bucket) continue
    const hasChild = types.some((c) => c.pid === t.id)
    if (!hasChild) ids.push(t.id)
  }
  if (!ids.length) {
    for (const t of types) if (catOf(t.name) === bucket) ids.push(t.id)
  }
  if (!ids.length) return []
  const nameById = new Map(types.map((t) => [t.id, t.name]))
  if (bucket === 'movie' && filter.genre !== 'all') {
    const narrowed = ids.filter((id) => genreTextMatches(nameById.get(id) ?? '', filter.genre))
    if (narrowed.length) return narrowed
  }
  if (filter.region !== 'all' && (bucket === 'tv' || bucket === 'show' || bucket === 'anime')) {
    const narrowed = ids.filter((id) => {
      const rid = regionIdOf(nameById.get(id) ?? '')
      return !rid || rid === 'other' || rid === filter.region
    })
    if (narrowed.length) return narrowed
  }
  return ids
}

async function buildFilteredPool(bucket: FilterCat, filter: CatFilter): Promise<Vod[]> {
  const sites = activeSites().slice(0, 6)
  if (!sites.length) return []
  const infos = await Promise.all(
    sites.map(async (site) => {
      const types = await siteClasses(site).catch(() => [] as SiteClass[])
      return { site, typeIds: pickFilterTypes(bucket, types, filter) }
    })
  )
  const combos: { site: Site; typeId: string }[] = []
  for (const info of infos) {
    for (const typeId of info.typeIds) combos.push({ site: info.site, typeId })
  }
  if (!combos.length) return []

  const extra = filterServerParams(filter)
  const seenItem = new Set<string>()
  const byName = new Map<string, Vod>()
  const collected: Vod[] = []
  const absorb = (vod: Vod): void => {
    if (!vod.pic) return
    if (isAdult(vod)) return
    const ik = `${vod.siteId}-${vod.vodId}`
    if (seenItem.has(ik)) return
    let nk = nameKey(vod.name)
    if (vod.year) nk += `#${vod.year}`
    if (!nk) return
    const kept = byName.get(nk)
    if (kept) {
      if (!kept.score && vod.score) kept.score = vod.score
      if (!kept.year && vod.year) kept.year = vod.year
      if (!kept.area && vod.area) kept.area = vod.area
      if (!kept.classes && vod.classes) kept.classes = vod.classes
      if (!kept.typeName && vod.typeName) kept.typeName = vod.typeName
      if (!kept.remarks && vod.remarks) kept.remarks = vod.remarks
      seenItem.add(ik)
      return
    }
    seenItem.add(ik)
    byName.set(nk, vod)
    collected.push(vod)
  }

  const maxPages = bucket === 'doc' ? 3 : FILTER_POOL_PAGES
  for (let pg = 1; pg <= maxPages; pg++) {
    const wave = await mapLimit(combos, 10, (c) => {
      const key = `catf:${c.site.id}:${c.typeId}:${pg}:${extra.year ?? ''}:${extra.area ?? ''}`
      return cached(key, 5 * 60_000, () =>
        listSiteAny(c.site, pg, c.typeId, FILTER_FETCH_TIMEOUT, extra)
      )
    })
    for (const list of wave) {
      if (!list) continue
      for (const vod of list) absorb(vod)
    }
    const matched = collected.filter((v) => matchCatFilter(v, filter)).length
    if (matched >= FILTER_POOL_TARGET) break
  }
  return collected.filter((v) => matchCatFilter(v, filter))
}

async function categoryFilteredFeed(
  bucket: FilterCat,
  page: number,
  filter: CatFilter
): Promise<{ items: Vod[]; hasMore: boolean }> {
  const sig = `${filter.year}|${filter.region}|${filter.genre}`
  const pool = await cached(`catfilter:${bucket}:${sig}`, 10 * 60_000, () =>
    buildFilteredPool(bucket, filter)
  )
  const ordered = shuffled(pool, feedSeed)
  const start = Math.max(0, page) * FILTER_PAGE_SIZE
  return {
    items: ordered.slice(start, start + FILTER_PAGE_SIZE),
    hasMore: ordered.length > start + FILTER_PAGE_SIZE
  }
}

export async function categoryFeed(
  bucket: CatKey,
  page = 0,
  rawFilter?: Partial<CatFilter>
): Promise<{ items: Vod[]; hasMore: boolean }> {
  const filter = normalizeCatFilter(rawFilter)
  if (isFilterCat(bucket) && catFilterActive(filter)) {
    return categoryFilteredFeed(bucket, Math.max(0, Math.floor(page)), filter)
  }
  return categoryBaseFeed(bucket, page)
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

/* ------------------------------------------------- 分类页热门榜单 */

const RANK_CATS = new Set(['anime', 'movie', 'tv', 'doc', 'show'])
const RANK_TTL = 30 * 60_000
const RANK_DISK = 'rankings-cache.v10.json'
const RANK_UA = 'MovieSMX/1.3.3 (https://github.com/sunmanxu/MovieSMX)'
const rankMem = new Map<string, { at: number; boards: RankBoard[] }>()
const rankInflight = new Map<string, Promise<RankBoard[]>>()

function rankDiskRead(): Record<string, { at: number; boards: RankBoard[] }> {
  try {
    const raw = readFileSync(join(dataDir(), RANK_DISK), 'utf8')
    const obj = JSON.parse(raw) as Record<string, { at: number; boards: RankBoard[] }>
    return obj && typeof obj === 'object' ? obj : {}
  } catch {
    return {}
  }
}

function rankDiskWrite(cat: string, value: { at: number; boards: RankBoard[] }): void {
  try {
    mkdirSync(dataDir(), { recursive: true })
    const all = rankDiskRead()
    all[cat] = value
    writeFileSync(join(dataDir(), RANK_DISK), JSON.stringify(all), 'utf8')
  } catch {
    /* 缓存写不进去不影响展示 */
  }
}

async function rankFetchJson(url: string, timeout = 9000, init?: RequestInit): Promise<any | null> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeout)
  try {
    const res = await session.defaultSession.fetch(url, {
      ...init,
      signal: ctl.signal,
      headers: {
        'User-Agent': RANK_UA,
        Accept: 'application/json',
        ...((init?.headers as Record<string, string> | undefined) ?? {})
      }
    })
    if (!res.ok) return null
    return (await res.json()) as unknown
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function rankDate(offsetDays = 0): string {
  return new Date(Date.now() + offsetDays * 86400_000).toISOString().slice(0, 10)
}

function bgmPlatform(platform?: string): string {
  const p = String(platform ?? '').trim()
  if (!p) return ''
  if (/^TV$/i.test(p)) return 'TV动画'
  if (/剧场|movie/i.test(p)) return '剧场版'
  if (/OVA/i.test(p)) return 'OVA'
  if (/WEB/i.test(p)) return 'WEB动画'
  return p
}

function bgmEntry(raw: any): RankEntry {
  const name = String(raw?.name_cn || raw?.name || '').trim()
  const pic = String(raw?.images?.large || raw?.images?.common || raw?.images?.grid || raw?.image || '').trim()
  const date = String(raw?.date || raw?.air_date || '').trim()
  const score = Number(raw?.rating?.score ?? 0)
  return {
    id: `bgm:${raw?.id ?? name}`,
    name,
    pic,
    year: date.slice(0, 4) || undefined,
    remarks: bgmPlatform(raw?.platform),
    score: Number.isFinite(score) && score > 0 ? score.toFixed(1) : undefined,
    vod: null
  }
}

async function bangumiRecent(): Promise<RankEntry[]> {
  const body = {
    sort: 'heat',
    filter: {
      type: [2],
      air_date: [`>=${rankDate(-365)}`, `<${rankDate(60)}`],
      nsfw: false
    }
  }
  const data = await rankFetchJson('https://api.bgm.tv/v0/search/subjects?limit=30&offset=0', 15000, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  return Array.isArray(data?.data) ? data.data.map(bgmEntry).filter((e: RankEntry) => e.name) : []
}

function currentSeasonStart(): Date {
  const now = new Date()
  const m = now.getMonth()
  const month = m < 3 ? 0 : m < 6 ? 3 : m < 9 ? 6 : 9
  return new Date(now.getFullYear(), month, 1)
}

async function bangumiSeasonSearch(): Promise<RankEntry[]> {
  const startDate = currentSeasonStart()
  const start = `${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, '0')}-01`
  const endDate = new Date(startDate.getFullYear(), startDate.getMonth() + 3, 1)
  const end = `${endDate.getFullYear()}-${String(endDate.getMonth() + 1).padStart(2, '0')}-01`
  const body = {
    sort: 'heat',
    filter: { type: [2], air_date: [`>=${start}`, `<${end}`], nsfw: false }
  }
  const data = await rankFetchJson('https://api.bgm.tv/v0/search/subjects?limit=30&offset=0', 15000, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  return Array.isArray(data?.data) ? data.data.map(bgmEntry).filter((e: RankEntry) => e.name) : []
}

async function bangumiSeason(): Promise<RankEntry[]> {
  const cal = await rankFetchJson('https://api.bgm.tv/calendar', 9000)
  if (Array.isArray(cal)) {
    const map = new Map<number, any>()
    for (const day of cal) {
      const items = Array.isArray(day?.items) ? day.items : []
      for (const it of items) {
        if (it?.id && !map.has(Number(it.id))) map.set(Number(it.id), it)
      }
    }
    const all = [...map.values()]
    const cutoff = currentSeasonStart().getTime() - 30 * 86400_000
    const fresh = all.filter((it) => {
      const t = Date.parse(String(it?.air_date || it?.date || ''))
      return Number.isFinite(t) && t >= cutoff
    })
    // 每日放送表里混着《航海王》《柯南》这种常驻老番，按开播日期筛掉，保持「当季新番」语义
    const source = fresh.length >= 4 ? fresh : all
    const list = source
      .sort(
        (a, b) =>
          Number(b?.rating?.total ?? 0) - Number(a?.rating?.total ?? 0) ||
          Number(b?.rating?.score ?? 0) - Number(a?.rating?.score ?? 0)
      )
      .slice(0, 30)
      .map(bgmEntry)
      .filter((e) => e.name)
    if (list.length) return list
  }
  return bangumiSeasonSearch()
}

async function bangumiCnTitle(keyword: string): Promise<string> {
  const key = String(keyword ?? '').trim()
  if (!key) return ''
  const data = await rankFetchJson('https://api.bgm.tv/v0/search/subjects?limit=3', 1600, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keyword: key, filter: { type: [2], nsfw: false } })
  })
  const list: any[] = Array.isArray(data?.data) ? data.data : []
  const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff]/g, '')
  const target = norm(key)
  if (!target) return ''
  for (const it of list) {
    const cn = String(it?.name_cn ?? '').trim()
    if (!cn) continue
    const jp = norm(String(it?.name ?? ''))
    const c = norm(cn)
    if (jp === target || c === target || (target.length >= 4 && jp && (jp.includes(target) || target.includes(jp)))) {
      return cn
    }
  }
  return ''
}

async function anilistTrending(): Promise<RankEntry[]> {
  const query = `query ($page: Int, $perPage: Int) {
    Page(page: $page, perPage: $perPage) {
      media(type: ANIME, sort: TRENDING_DESC, isAdult: false) {
        id
        title { romaji native english }
        synonyms
        coverImage { extraLarge large }
        averageScore
        startDate { year }
        seasonYear
        format
        episodes
        popularity
      }
    }
  }`
  const data = await rankFetchJson('https://graphql.anilist.co', 12000, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables: { page: 1, perPage: 50 } })
  })
  const list: any[] = Array.isArray(data?.data?.Page?.media) ? data.data.Page.media : []
  const fmtMap: Record<string, string> = {
    TV: 'TV',
    TV_SHORT: 'TV',
    MOVIE: '剧场版',
    OVA: 'OVA',
    ONA: '网络动画',
    SPECIAL: '特别篇',
    MUSIC: '音乐'
  }
  const hasCjk = (s: string): boolean => /[\u3040-\u30ff\u3400-\u9fff]/.test(s)
  const out: RankEntry[] = []
  for (const raw of list) {
    if (!raw?.id) continue
    const t = raw.title ?? {}
    const romaji = String(t.romaji ?? '').trim()
    const native = String(t.native ?? '').trim()
    const english = String(t.english ?? '').trim()
    const name = native && hasCjk(native) ? native : romaji || english || native
    if (!name) continue
    const aliases = Array.from(
      new Set([native, romaji, english, ...(Array.isArray(raw.synonyms) ? raw.synonyms : [])].map((x) => String(x ?? '').trim()).filter(Boolean))
    )
    const score = Number(raw.averageScore) || 0
    const year = Number(raw.seasonYear || raw.startDate?.year) || 0
    const fmt = fmtMap[String(raw.format ?? '').toUpperCase()] || String(raw.format ?? '')
    const eps = Number(raw.episodes) > 0 ? `${Number(raw.episodes)} 集` : ''
    const remarks = [fmt, eps].filter(Boolean).join(' · ')
    out.push({
      id: `anilist:${raw.id}`,
      name,
      aliases,
      pic: String(raw.coverImage?.extraLarge || raw.coverImage?.large || ''),
      year: year > 0 ? String(year) : undefined,
      remarks: remarks || undefined,
      score: score > 0 ? String(score) : undefined,
      vod: null
    })
  }
  // AniList 只有日文/罗马音标题，前 12 条先去 Bangumi 补中文名，卡片和搜索都更好用
  const targets = out.slice(0, 12)
  let cursor = 0
  await Promise.all(
    Array.from({ length: Math.min(6, targets.length) }, async () => {
      while (cursor < targets.length) {
        const i = cursor++
        const e = targets[i]
        const keyword = (e.aliases ?? []).find((x) => /[\u3040-\u30ff\u3400-\u9fff]/.test(x)) || e.name
        const cn = await bangumiCnTitle(keyword).catch(() => '')
        if (cn && cn !== e.name) {
          e.aliases = Array.from(new Set([cn, ...(e.aliases ?? [])]))
          e.name = cn
        }
      }
    })
  )
  return out
}

/* ------------------------------ 豆瓣移动端公开榜单（无需 TMDB Key） ------------------------------ */

type DoubanScope = 'all' | 'domestic' | 'overseas'
const DOUBAN_RANK_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'

function doubanPicUrl(raw: any): string {
  const pick = (v: any): string =>
    (typeof v === 'string' ? v : String(v?.url || v?.large || v?.normal || v?.small || '')).trim()
  const u = pick(raw?.pic) || pick(raw?.cover)
  return u.replace(/^http:\/\//i, 'https://').replace(/img9\.doubanio\.com/gi, 'img3.doubanio.com')
}

function doubanBackdrop(raw: any): string | undefined {
  const list = Array.isArray(raw?.photos) ? raw.photos : []
  for (const item of list) {
    const u = typeof item === 'string' ? item : String(item?.url || item?.large || '').trim()
    if (!u) continue
    return u
      .replace(/^http:\/\//i, 'https://')
      .replace(/\/view\/photo\/[^/]+\//, '/view/photo/l/')
      .replace(/img9\.doubanio\.com/gi, 'img3.doubanio.com')
  }
  return undefined
}

function doubanMeta(raw: any): { year?: string; area: string; genre: string } {
  const parts = String(raw?.card_subtitle ?? '')
    .split('/')
    .map((x) => x.trim())
  let year = String(raw?.year ?? '').trim()
  if (!year && /^(19|20)\d{2}$/.test(parts[0] || '')) year = parts[0]
  return { year: year || undefined, area: parts[1] || '', genre: parts[2] || '' }
}

function doubanScopeOf(area: string): DoubanScope {
  const a = String(area || '').trim()
  if (!a) return 'all'
  return /中国大陆|中国香港|中国台湾|中国澳门|香港|台湾|澳门|大陆|华语/.test(a) ? 'domestic' : 'overseas'
}

async function doubanRawItems(ids: string[]): Promise<any[]> {
  const count = ids.length === 1 ? 50 : 30
  const lists = await Promise.all(
    ids.map(async (id) => {
      const url = `https://m.douban.com/rexxar/api/v2/subject_collection/${encodeURIComponent(id)}/items?start=0&count=${count}`
      const data = await rankFetchJson(url, 9000, {
        headers: {
          'User-Agent': DOUBAN_RANK_UA,
          Referer: 'https://m.douban.com/',
          Accept: 'application/json, text/plain, */*'
        }
      })
      return Array.isArray(data?.subject_collection_items) ? data.subject_collection_items : []
    })
  )
  return lists.flat()
}

function doubanEntries(raws: any[], scope: DoubanScope = 'all', limit = 30, sort: 'hot' | 'score' = 'hot'): RankEntry[] {
  const seen = new Set<string>()
  const out: RankEntry[] = []
  for (const raw of raws) {
    const name = String(raw?.title ?? '').trim()
    if (!name) continue
    const { year, area, genre } = doubanMeta(raw)
    const sc = doubanScopeOf(area)
    if (scope !== 'all' && sc !== scope) continue
    const key = `${nameKey(name)}#${year ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    const score = Number(raw?.rating?.value ?? 0)
    const remarks = [area, genre].filter(Boolean).join(' · ')
    out.push({
      id: `douban:${String(raw?.id ?? name)}`,
      name,
      pic: doubanPicUrl(raw),
      backdrop: doubanBackdrop(raw),
      year,
      remarks: remarks || undefined,
      score: Number.isFinite(score) && score > 0 ? score.toFixed(1) : undefined,
      vod: null
    })
  }
  if (sort === 'score') out.sort((a, b) => Number(b.score || 0) - Number(a.score || 0))
  return out.slice(0, limit)
}

function doubanBoard(
  cat: string,
  pool: Vod[],
  id: string,
  title: string,
  sub: string,
  source: string,
  entries: RankEntry[]
): RankBoard | null {
  const matched = matchRankLocal(entries, pool)
  if (!matched.length) return null
  return { id: `${cat}-${id}`, title, sub, source, updatedAt: Date.now(), entries: matched }
}

/** 外部榜单接口失败时的地区兜底：站内片单里按 area 字段筛，筛不出来才退回热播避免空卡 */
function localAreaBoard(
  cat: string,
  pool: Vod[],
  title: string,
  sub: string,
  scope: DoubanScope,
  mode: 'recent' | 'rated' = 'recent'
): RankBoard | null {
  const picked =
    scope === 'all' ? pool : pool.filter((v) => doubanScopeOf(String(v.area ?? '')) === scope)
  const b = localRankBoard(cat, picked.length >= 3 ? picked : pool, title, `${sub} · 站内片单`, mode)
  return b.entries.length ? b : null
}

async function biliDomesticAnimeRank(): Promise<RankEntry[]> {
  const data = await rankFetchJson('https://api.bilibili.com/pgc/web/rank/list?day=3&season_type=4', 9000, {
    headers: {
      'User-Agent': DOUBAN_RANK_UA,
      Referer: 'https://www.bilibili.com/',
      Accept: 'application/json, text/plain, */*'
    }
  })
  const list = Array.isArray(data?.result?.list) ? data.result.list : []
  return list
    .slice(0, 30)
    .map((it: any) => {
      const name = String(it?.title ?? '').trim()
      const score = parseFloat(String(it?.rating ?? '').replace(/[^\d.]/g, ''))
      const eps = String(it?.new_ep?.index_show ?? '').trim()
      return {
        id: `bili:${String(it?.season_id ?? name)}`,
        name,
        pic: String(it?.cover ?? '').trim(),
        backdrop: String(it?.ss_horizontal_cover ?? '').trim() || undefined,
        remarks: eps ? `国产动画 · ${eps}` : '国产动画',
        score: Number.isFinite(score) && score > 0 ? score.toFixed(1) : undefined,
        vod: null
      } as RankEntry
    })
    .filter((e: RankEntry) => e.name)
}

function rankYear(v: Vod): number {
  const m = String(v.year ?? '').match(/(19|20)\d{2}/)
  return m ? Number(m[0]) : 0
}

function aliasKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff]/g, '')
}

function rankAliasHit(v: Vod, e: RankEntry): boolean {
  const wants = [e.name, ...(e.aliases ?? [])].map((x) => String(x ?? '').trim()).filter(Boolean)
  const have = [v.name, v.sub].map((x) => String(x ?? '').trim()).filter(Boolean)
  for (const w of wants) {
    const wk = nameKey(w)
    const wa = aliasKey(w)
    for (const h of have) {
      if (nameKey(h) === wk || nameHit(h, w)) return true
      const ha = aliasKey(h)
      if (wa.length >= 4 && ha && (ha === wa || ha.includes(wa) || wa.includes(ha))) return true
    }
  }
  return false
}

function matchRankLocal(entries: RankEntry[], pool: Vod[]): RankEntry[] {
  if (!pool.length) return entries
  return entries.map((e) => {
    const hit = pool.find((v) => rankAliasHit(v, e))
    if (!hit) return e
    return { ...e, pic: e.pic || hit.pic, vod: hit }
  })
}

function localRankBoard(
  cat: string,
  pool: Vod[],
  title: string,
  sub: string,
  mode: 'recent' | 'rated' = 'recent'
): RankBoard {
  const base = pool.filter((v) => !/预告|花絮|解说|片段|速看/i.test(v.name))
  const scored = base.filter((v) => Number(v.score) > 0)
  const items = (mode === 'rated' && scored.length >= 6 ? scored : base)
    .slice()
    .sort((a, b) =>
      mode === 'rated'
        ? Number(b.score || 0) - Number(a.score || 0) || rankYear(b) - rankYear(a)
        : rankYear(b) - rankYear(a) || Number(b.score || 0) - Number(a.score || 0)
    )
    .slice(0, 30)
  return {
    id: `${cat}-local-${title}`,
    title,
    sub,
    source: mode === 'rated' ? '站内评分' : '站内片单',
    updatedAt: Date.now(),
    entries: items.map((v) => ({
      id: `local:${v.siteId}:${v.vodId}`,
      name: v.name,
      pic: v.pic || '',
      year: v.year,
      remarks: v.remarks || v.typeName || '',
      score: Number(v.score) > 0 ? String(v.score) : undefined,
      vod: v
    }))
  }
}

async function buildRankBoards(cat: string): Promise<RankBoard[]> {
  const pool = (await categoryFeed(cat as CatKey, 0).catch(() => ({ items: [], hasMore: false }))).items
    .filter((v) => v && v.name && !isAdult(v))
  const now = Date.now()

  if (cat === 'anime') {
    const [recent, season, trending] = await Promise.all([
      bangumiRecent(),
      bangumiSeason(),
      anilistTrending().catch(() => [] as RankEntry[])
    ])
    const boards: RankBoard[] = []
    if (recent.length) {
      boards.push({
        id: 'anime-recent',
        title: 'Bangumi 热门排行',
        sub: '近一年热度 · 番剧榜',
        source: 'Bangumi 排行',
        updatedAt: now,
        entries: matchRankLocal(recent, pool)
      })
    } else {
      boards.push(localRankBoard('anime', pool, 'Bangumi 热门排行', '近一年热度 · 站内热播'))
    }
    if (trending.length) {
      boards.push({
        id: 'anime-anilist',
        title: 'AniList 当季热门',
        sub: 'AniList 当前趋势动画',
        source: 'AniList',
        updatedAt: now,
        entries: matchRankLocal(trending, pool)
      })
    }
    if (season.length) {
      boards.push({
        id: 'anime-season',
        title: '当季新番',
        sub: '本季放送 · Bangumi 每日放送',
        source: 'Bangumi 每日放送',
        updatedAt: now,
        entries: matchRankLocal(season, pool)
      })
    } else {
      boards.push(localRankBoard('anime', pool, '当季新番', '本季放送 · 站内热播'))
    }
    const domestic = await biliDomesticAnimeRank().catch(() => [] as RankEntry[])
    if (domestic.length) {
      boards.push({
        id: 'anime-domestic',
        title: '国内热门动漫',
        sub: '国创热门 · B站国创榜',
        source: 'B站国创',
        updatedAt: now,
        entries: matchRankLocal(domestic, pool)
      })
    } else {
      const fallback = localAreaBoard('anime', pool, '国内热门动漫', '国创热门', 'domestic')
      if (fallback) boards.push(fallback)
    }
    return boards
  }

  const boards: RankBoard[] = []
  const add = (b: RankBoard | null): void => {
    if (b && b.entries.length) boards.push(b)
  }

  if (cat === 'movie') {
    const raws = await doubanRawItems([
      'movie_hot_gaia',
      'movie_showing',
      'movie_real_time_hotest',
      'movie_weekly_best'
    ])
    add(
      doubanBoard('movie', pool, 'douban-hot', '近期热门电影', '豆瓣热门 · 近期热度', '豆瓣热门', doubanEntries(raws, 'all', 30)) ??
        localAreaBoard('movie', pool, '近期热门电影', '热门新片 · 近期热度', 'all')
    )
    add(
      doubanBoard('movie', pool, 'douban-cn', '国内热门电影', '华语热门 · 近期热度', '豆瓣热门', doubanEntries(raws, 'domestic', 30)) ??
        localAreaBoard('movie', pool, '国内热门电影', '华语热门 · 近期热度', 'domestic')
    )
    add(
      doubanBoard('movie', pool, 'douban-intl', '海外热门电影', '欧美日韩 · 近期热度', '豆瓣热门', doubanEntries(raws, 'overseas', 30)) ??
        localAreaBoard('movie', pool, '海外热门电影', '欧美日韩 · 近期热度', 'overseas')
    )
    const topRaw = await doubanRawItems(['movie_top250'])
    add(
      doubanBoard('movie', pool, 'douban-top250', '高分电影', '豆瓣 Top250 · 高分经典', '豆瓣 Top250', doubanEntries(topRaw, 'all', 30)) ??
        localRankBoard('movie', pool, '高分电影', '口碑佳作 · 站内评分', 'rated')
    )
    return boards
  }

  if (cat === 'tv') {
    const raws = await doubanRawItems([
      'tv_hot',
      'tv_domestic',
      'tv_american',
      'tv_korean',
      'tv_japanese',
      'tv_global_best_weekly'
    ])
    add(
      doubanBoard('tv', pool, 'douban-hot', '近期热门剧集', '豆瓣热剧 · 近期热度', '豆瓣热门', doubanEntries(raws, 'all', 30)) ??
        localAreaBoard('tv', pool, '近期热门剧集', '热门剧集 · 近期热度', 'all')
    )
    add(
      doubanBoard('tv', pool, 'douban-cn', '国内热门剧集', '华语热剧 · 近期热度', '豆瓣热门', doubanEntries(raws, 'domestic', 30)) ??
        localAreaBoard('tv', pool, '国内热门剧集', '华语热剧 · 近期热度', 'domestic')
    )
    add(
      doubanBoard('tv', pool, 'douban-intl', '海外热门剧集', '欧美日韩 · 近期热度', '豆瓣热门', doubanEntries(raws, 'overseas', 30)) ??
        localAreaBoard('tv', pool, '海外热门剧集', '欧美日韩 · 近期热度', 'overseas')
    )
    add(localRankBoard('tv', pool, '高分剧集', '高分好剧 · 站内评分', 'rated'))
    return boards
  }

  if (cat === 'show') {
    const raws = await doubanRawItems(['show_hot', 'show_domestic', 'show_foreign', 'show_global_best_weekly'])
    add(
      doubanBoard('show', pool, 'douban-hot', '近期热门综艺', '豆瓣热综 · 近期热度', '豆瓣热门', doubanEntries(raws, 'all', 30)) ??
        localAreaBoard('show', pool, '近期热门综艺', '热门综艺 · 近期热度', 'all')
    )
    add(
      doubanBoard('show', pool, 'douban-cn', '国内热播综艺', '内地综艺 · 近期热度', '豆瓣热门', doubanEntries(raws, 'domestic', 30)) ??
        localAreaBoard('show', pool, '国内热播综艺', '内地综艺 · 近期热度', 'domestic')
    )
    add(
      doubanBoard('show', pool, 'douban-intl', '海外热门综艺', '日韩欧美 · 近期热度', '豆瓣热门', doubanEntries(raws, 'overseas', 30)) ??
        localAreaBoard('show', pool, '海外热门综艺', '日韩欧美 · 近期热度', 'overseas')
    )
    add(localRankBoard('show', pool, '高分综艺', '口碑综艺 · 站内评分', 'rated'))
    return boards
  }

  if (cat === 'doc') {
    const raws = await doubanRawItems(['tv_documentary'])
    add(
      doubanBoard('doc', pool, 'douban-cn', '国产纪录片', '国产佳片 · 近期热度', '豆瓣热门', doubanEntries(raws, 'domestic', 30)) ??
        localAreaBoard('doc', pool, '国产纪录片', '国产佳片 · 近期热度', 'domestic')
    )
    add(
      doubanBoard('doc', pool, 'douban-intl', '海外纪录片', '海外佳片 · 近期热度', '豆瓣热门', doubanEntries(raws, 'overseas', 30)) ??
        localAreaBoard('doc', pool, '海外纪录片', '海外佳片 · 近期热度', 'overseas')
    )
    add(
      doubanBoard('doc', pool, 'douban-score', '高分纪录片', '豆瓣高分 · 口碑排序', '豆瓣评分', doubanEntries(raws, 'all', 30, 'score')) ??
        localRankBoard('doc', pool, '高分纪录片', '口碑纪录片 · 站内评分', 'rated')
    )
    return boards
  }

  return boards
}

export async function categoryRankings(cat: string): Promise<RankBoard[]> {
  const key = RANK_CATS.has(cat) ? cat : ''
  if (!key) return []
  const hit = rankMem.get(key)
  if (hit && Date.now() - hit.at < RANK_TTL) return hit.boards
  const disk = rankDiskRead()[key]
  if (disk && Date.now() - disk.at < RANK_TTL && Array.isArray(disk.boards) && disk.boards.length) {
    rankMem.set(key, disk)
    return disk.boards
  }
  const running = rankInflight.get(key)
  if (running) return running
  const task = buildRankBoards(key)
    .then((boards) => {
      if (boards.length && boards.some((b) => b.entries.length)) {
        const val = { at: Date.now(), boards }
        rankMem.set(key, val)
        rankDiskWrite(key, val)
        return boards
      }
      if (disk && Date.now() - disk.at < 24 * 3600_000 && disk.boards?.length) return disk.boards
      return boards
    })
    .catch(() => (disk && Date.now() - disk.at < 24 * 3600_000 ? disk.boards : []))
  rankInflight.set(key, task)
  try {
    return await task
  } finally {
    if (rankInflight.get(key) === task) rankInflight.delete(key)
  }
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
          const list = await searchSiteAny(site, name, 4000)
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
        const list = await searchSiteAny(site, name, 4000)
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

/* ------------------------------------------------------------ 首页今日精选 */

interface TodayTheme {
  title: string
  subtitle: string
  names: string[]
}

/**
 * 每日一个编辑主题，按日期轮换。
 * 每天固定抽 5 部，片源必须搜得到、有封面，同一天内不随「换一批」变化。
 */
const TODAY_THEMES: TodayTheme[] = [
  {
    title: '仰望星空',
    subtitle: '把今晚交给宇宙和远方，看一场关于时间、勇气与想象力的梦。',
    names: ['星际穿越', '盗梦空间', '流浪地球2', '火星救援', '降临', '月球', '流浪地球', '2001太空漫游']
  },
  {
    title: '温柔治愈',
    subtitle: '忙完一天，让这些故事慢慢把心情熨平，适合窝在椅子里安静看完。',
    names: ['千与千寻', '龙猫', '寻梦环游记', '怦然心动', '放牛班的春天', '海蒂和爷爷', '菊次郎的夏天', '小森林']
  },
  {
    title: '悬疑反转',
    subtitle: '别急着猜结局，这几部片子最擅长在最后一刻把棋盘整个翻过来。',
    names: ['肖申克的救赎', '控方证人', '看不见的客人', '致命魔术', '禁闭岛', '无间道', '消失的她', '盗梦空间']
  },
  {
    title: '影史经典',
    subtitle: '经过时间淘洗仍然发亮的名字，值得隔一段时间就重看一遍。',
    names: ['霸王别姬', '阿甘正传', '泰坦尼克号', '这个杀手不太冷', '美丽人生', '辛德勒的名单', '教父', '海上钢琴师']
  },
  {
    title: '华语佳片',
    subtitle: '熟悉的语言、熟悉的土地，讲出一点不输任何地方的好故事。',
    names: ['让子弹飞', '活着', '我不是药神', '无间道', '卧虎藏龙', '阳光灿烂的日子', '大话西游之大圣娶亲', '哪吒之魔童降世']
  },
  {
    title: '一口气刷完',
    subtitle: '适合连刷的高口碑剧集，人物立得住，越往后越舍不得停。',
    names: ['漫长的季节', '琅琊榜', '甄嬛传', '请回答1988', '权力的游戏', '绝命毒师', '老友记', '庆余年']
  },
  {
    title: '奇遇冒险',
    subtitle: '跟着主角穿过门、跳上船、飞向天空，去一个现实到不了的地方。',
    names: ['指环王', '哈利·波特与魔法石', '加勒比海盗', '疯狂动物城', '飞屋环游记', '机器人总动员', '少年派的奇幻漂流', '疯狂原始人']
  },
  {
    title: '真实世界',
    subtitle: '纪录片把镜头交给山河、城市和普通人，看完会重新认识日常。',
    names: ['地球脉动', '蓝色星球', '人生一串', '舌尖上的中国', '河西走廊', '我在故宫修文物', '但是还有书籍', '蔚蓝之境']
  }
]

interface TodayState {
  date: string
  themeIndex: number
  theme?: { title: string; subtitle: string }
  items: TodayPick[]
  at: number
}

const TODAY_DISK = 'today-picks.json'
let todayMemo: TodayState | null = null
let todayInflight: Promise<TodayState | null> | null = null
const todayStillRunning = new Set<string>()
const todayStillTries = new Map<string, number>()

/* ---------------- Hero 推荐反馈：不感兴趣 / 换一批 / 换一张剧照 ---------------- */

const HERO_FEEDBACK_DISK = 'hero-feedback.json'
/** 用户点过「不感兴趣」的片名 key → 时间戳（30 天内不再推） */
let heroDismissed: Record<string, number> | null = null
/** 本次运行内「换一批」临时排除的片名，避免刚换完又原样回来 */
const heroShifted = new Set<string>()
const heroSalt = new Map<string, number>()

function loadHeroDismissed(): Record<string, number> {
  if (heroDismissed) return heroDismissed
  try {
    const raw = readFileSync(join(dataDir(), HERO_FEEDBACK_DISK), 'utf8')
    const obj = JSON.parse(raw) as Record<string, number>
    heroDismissed = obj && typeof obj === 'object' ? obj : {}
  } catch {
    heroDismissed = {}
  }
  return heroDismissed
}

function saveHeroDismissed(): void {
  try {
    writeFileSync(join(dataDir(), HERO_FEEDBACK_DISK), JSON.stringify(loadHeroDismissed()), 'utf8')
  } catch {
    /* ignore */
  }
}

function isHeroBanned(name: string): boolean {
  const k = nameKey(name)
  if (!k) return false
  if (heroShifted.has(k)) return true
  const d = loadHeroDismissed()
  const t = d[k]
  if (!t) return false
  // 超过 30 天自动解禁，别让名单越积越长
  if (Date.now() - t > 30 * 86400_000) {
    delete d[k]
    saveHeroDismissed()
    return false
  }
  return true
}

/** 点「不感兴趣」：记住片名，并立刻从今日精选和分类 Hero 当前列表里拿掉 */
export function heroDismiss(name: string): boolean {
  const k = nameKey(name)
  if (!k) return false
  const d = loadHeroDismissed()
  d[k] = Date.now()
  saveHeroDismissed()
  const prune = (state: TodayState | null): TodayState | null => {
    if (!state) return state
    const items = state.items.filter((it) => nameKey(it.vod.name) !== k)
    if (items.length === state.items.length) return state
    state.items = items
    state.at = Date.now()
    return state
  }
  if (prune(todayMemo) && todayMemo) writeTodayDisk(todayMemo)
  for (const [ck, st] of catHeroMemo) {
    if (prune(st)) writeCatHeroDisk(ck, st)
  }
  return true
}

/** 换一批：把当前这批暂时排除，换一组种子重新挑，不等同于永久「不感兴趣」 */
export async function heroRefresh(cat?: string): Promise<TodayPicks | null> {
  const date = todayDateKey()
  if (cat && Object.prototype.hasOwnProperty.call(CATEGORY_THEMES, cat)) {
    const key = cat as HeroCat
    const ck = `${date}:${key}`
    const cur = catHeroMemo.get(ck) ?? readCatHeroDisk()[ck] ?? null
    cur?.items.forEach((it) => heroShifted.add(nameKey(it.vod.name)))
    heroSalt.set(`cat:${key}`, (heroSalt.get(`cat:${key}`) ?? 0) + 1)
    catHeroMemo.delete(ck)
    catHeroInflight.delete(ck)
    try {
      const all = readCatHeroDisk()
      delete all[ck]
      writeFileSync(join(dataDir(), CAT_HERO_DISK), JSON.stringify(all), 'utf8')
    } catch {
      /* ignore */
    }
    return categoryHero(key)
  }
  todayMemo?.items.forEach((it) => heroShifted.add(nameKey(it.vod.name)))
  heroSalt.set('today', (heroSalt.get('today') ?? 0) + 1)
  todayMemo = null
  todayInflight = null
  try {
    rmSync(join(dataDir(), TODAY_DISK), { force: true })
  } catch {
    /* ignore */
  }
  return todayPicks()
}

/** 首页榜单大卡背景：给列表里的第一部找横版剧照，返回地址和需要的 Referer */
export async function cardBackdrop(vod: Vod): Promise<{ url: string; referer?: string } | null> {
  const name = (vod?.name ?? '').trim()
  if (!name) return null
  const year = vod.year ?? ''
  // 1) 豆瓣横版剧照
  try {
    const got = await metaBackdrop(name, year)
    if (got?.still) return { url: got.still, referer: 'https://movie.douban.com/' }
  } catch {
    /* 豆瓣冷却时继续走下面的兜底 */
  }
  // 2) 采集站自己的横图
  const site = await siteBackdropFor(vod)
  if (site) return { url: site }
  // 3) TMDB / AniList / 网络图片兜底
  try {
    const isAnime = /动画|动漫|番剧|卡通/.test(vod.typeName ?? '')
    const ext = await externalBackdrop(vod, {
      tmdbKey: getSettings().tmdbApiKey,
      preferAnime: isAnime
    })
    if (ext?.still) return { url: ext.still }
  } catch {
    /* ignore */
  }
  return null
}

/** 给当前 Hero 主片重新找一次横版剧照（换一张图）；找到会写回缓存 */
export async function heroStillRetry(
  name: string,
  year = '',
  sub = ''
): Promise<{ ok: boolean; url?: string; source?: string }> {
  void sub
  const nk = nameKey(name)
  if (!nk) return { ok: false }
  const states: { state: TodayState; persist: () => void }[] = []
  if (todayMemo) states.push({ state: todayMemo, persist: () => writeTodayDisk(todayMemo as TodayState) })
  for (const [ck, st] of catHeroMemo) {
    states.push({ state: st, persist: () => writeCatHeroDisk(ck, st) })
  }
  // 还没进 memo 的也翻一下磁盘缓存，保证分类页刚打开时也能换
  for (const [ck, st] of Object.entries(readCatHeroDisk())) {
    if (!catHeroMemo.has(ck)) states.push({ state: st, persist: () => writeCatHeroDisk(ck, st) })
  }
  let target: TodayPick | undefined
  let persist: (() => void) | undefined
  for (const s of states) {
    const hit = s.state.items.find((it) => nameKey(it.vod.name) === nk)
    if (hit) {
      target = hit
      persist = s.persist
      break
    }
  }
  if (!target) return { ok: false }

  const vod = target.vod
  const y = year || vod.year || ''
  const prev = target.still
  // 1) 豆瓣横图里尽量避开当前这张
  try {
    const got = await metaBackdrop(vod.name, y)
    if (got?.still && got.still !== prev) {
      target.still = got.still
      target.stillReferer = 'https://movie.douban.com/'
      target.stillSource = 'douban'
      persist?.()
      return { ok: true, url: target.still, source: 'douban' }
    }
  } catch {
    /* 豆瓣冷却时继续走别的线路 */
  }
  // 2) 采集站横图
  const siteStill = await siteBackdropFor(vod)
  if (siteStill && siteStill !== prev) {
    target.still = siteStill
    target.stillReferer = undefined
    target.stillSource = 'site'
    persist?.()
    return { ok: true, url: target.still, source: 'site' }
  }
  // 3) TMDB / AniList
  try {
    const isAnime = /动画|动漫|番剧|卡通/.test(vod.typeName ?? '')
    const ext = await externalBackdrop(vod, { tmdbKey: getSettings().tmdbApiKey, preferAnime: isAnime })
    if (ext?.still) {
      target.still = ext.still
      target.stillReferer = undefined
      target.stillSource = ext.source
      persist?.()
      return { ok: true, url: ext.still, source: ext.source }
    }
  } catch {
    /* ignore */
  }
  return { ok: false }
}

function todayDateKey(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function todayDayNumber(date: string): number {
  const [y, m, d] = date.split('-').map(Number)
  return Math.floor(new Date(y, (m || 1) - 1, d || 1, 12).getTime() / 86400_000)
}

function todaySeed(date: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < date.length; i++) {
    h ^= date.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

function readTodayDisk(): TodayState | null {
  try {
    const raw = readFileSync(join(dataDir(), TODAY_DISK), 'utf8')
    const obj = JSON.parse(raw) as Partial<TodayState>
    if (obj && typeof obj.date === 'string' && Array.isArray(obj.items) && obj.items.length && Number(obj.at)) {
      const rawItems = obj.items.filter((it) => it?.vod?.siteId && it?.vod?.vodId && it.vod.pic)
      const items = rawItems.map((it) => (it.still ? { ...it, still: cleanBackdropUrl(it.still) } : it))
      const state: TodayState = {
        date: obj.date,
        themeIndex: Number(obj.themeIndex) || 0,
        ...(obj.theme?.title && obj.theme?.subtitle ? { theme: obj.theme } : {}),
        items,
        at: Number(obj.at)
      }
      if (items.some((it, i) => it.still !== rawItems[i]?.still)) writeTodayDisk(state)
      return state
    }
  } catch {
    /* 首次运行还没有缓存 */
  }
  return null
}

function writeTodayDisk(state: TodayState): void {
  try {
    writeFileSync(
      join(dataDir(), TODAY_DISK),
      JSON.stringify({
        date: state.date,
        themeIndex: state.themeIndex,
        ...(state.theme ? { theme: state.theme } : {}),
        items: state.items,
        at: state.at
      }),
      'utf8'
    )
  } catch {
    /* ignore */
  }
}

function todayResult(state: TodayState): TodayPicks {
  const theme =
    state.theme ?? TODAY_THEMES[state.themeIndex % TODAY_THEMES.length] ?? TODAY_THEMES[0]
  return {
    date: state.date,
    theme: { title: theme.title, subtitle: theme.subtitle },
    // 深拷贝一份：后台补齐剧照时不会改到本次 IPC 已经返回的对象
    items: (JSON.parse(JSON.stringify(state.items)) as TodayPick[]).map((it) =>
      it.still ? { ...it, still: cleanBackdropUrl(it.still) } : it
    )
  }
}

/** 采集站自己的横图：先看搜索/列表结果里带的，没带再补拉一次详情接口 */
function siteLandscapeOf(v: Partial<Vod> | null | undefined): string {
  return normalizePicUrl(v?.picSlide) || normalizePicUrl(v?.picThumb) || ''
}

async function siteBackdropFor(vod: Vod): Promise<string | null> {
  const direct = siteLandscapeOf(vod)
  if (direct) return direct
  try {
    const d = await detail(vod.siteId, vod.vodId)
    const got = siteLandscapeOf(d)
    if (!got) return null
    const slide = normalizePicUrl(d?.picSlide)
    const thumb = normalizePicUrl(d?.picThumb)
    if (slide) vod.picSlide = slide
    if (thumb) vod.picThumb = thumb
    return got
  } catch {
    return null
  }
}

/**
 * 后台补齐横版剧照，按稳定性分层兜底：
 * 豆瓣横图 → 采集站 vod_pic_slide / vod_pic_thumb → TMDB（填了 Key）→ AniList（动漫）→ 前端海报模糊
 */
function ensureStateStills(
  state: TodayState,
  jobKey: string,
  triesKey: string,
  onDone: () => void,
  preferAnime = false
): Promise<void> | null {
  if (state.date !== todayDateKey()) return null
  const itemTriesKey = (it: TodayPick): string => `${triesKey}|${it.vod.name}#${it.vod.year ?? ''}`
  // 豆瓣偶发风控/超时会让整批暂时拿不到剧照，允许多试几次，等冷却结束或用户稍后切回来时补上
  const STILL_MAX_TRIES = 5
  const pending = state.items.filter((it) => {
    if (it.still) return false
    return (todayStillTries.get(itemTriesKey(it)) ?? 0) < STILL_MAX_TRIES
  })
  if (!pending.length || todayStillRunning.has(jobKey)) return null
  todayStillRunning.add(jobKey)
  const tmdbKey = getSettings().tmdbApiKey
  const job = (async (): Promise<void> => {
    await Promise.all(
      pending.map(async (it) => {
        const k = itemTriesKey(it)
        todayStillTries.set(k, (todayStillTries.get(k) ?? 0) + 1)

        // 1) 豆瓣高清横版剧照
        try {
          const got = await metaBackdrop(it.vod.name, it.vod.year ?? '')
          if (got) {
            it.doubanId = got.id
            if (got.rating > 0) it.rating = got.rating
            if (got.genres?.length) it.genres = got.genres
            if (got.still) {
              it.still = got.still
              it.stillReferer = 'https://movie.douban.com/'
              it.stillSource = 'douban'
              return
            }
          }
        } catch {
          /* 豆瓣不可用时继续走下面的兜底 */
        }

        // 2) 采集站自带的横图字段：同源直取，不额外触发豆瓣风控
        const siteStill = await siteBackdropFor(it.vod)
        if (siteStill) {
          it.still = siteStill
          it.stillReferer = undefined
          it.stillSource = 'site'
          return
        }

        // 3) TMDB / AniList 外部兜底（动漫分类优先 AniList，无需 Key）
        try {
          const isAnime = preferAnime || /动画|动漫|番剧|卡通/.test(it.vod.typeName ?? '')
          const ext = await externalBackdrop(it.vod, { tmdbKey, preferAnime: isAnime })
          if (ext) {
            it.still = ext.still
            it.stillReferer = undefined
            it.stillSource = ext.source
          }
        } catch {
          /* 外部源失败就留给海报模糊兜底 */
        }
      })
    )
    onDone()
  })().finally(() => {
    todayStillRunning.delete(jobKey)
  })
  return job
}

function ensureTodayStills(state: TodayState): Promise<void> | null {
  return ensureStateStills(state, `today:${state.date}`, state.date, () => {
    if (todayMemo?.date === state.date) {
      todayMemo.at = Date.now()
      writeTodayDisk(todayMemo)
    }
  })
}

async function buildTodayPicks(date: string): Promise<TodayState | null> {
  const sites = activeSites().slice(0, 2)
  if (!sites.length) return null
  const themeIndex = ((todayDayNumber(date) % TODAY_THEMES.length) + TODAY_THEMES.length) % TODAY_THEMES.length
  const theme = TODAY_THEMES[themeIndex]
  const seed = todaySeed(date) + (heroSalt.get('today') ?? 0) * 7919
  const picked: TodayPick[] = []
  const taken = new Set<string>()
  const dead = new Set<string>()
  const tried = new Set<string>()

  const pickOne = async (name: string): Promise<void> => {
    const nkWant = nameKey(name)
    if (!nkWant || taken.has(nkWant) || tried.has(nkWant) || isHeroBanned(name)) return
    tried.add(nkWant)
    for (const site of sites) {
      if (dead.has(site.id)) continue
      try {
        const list = await searchSiteAny(site, name, 3500)
        const ok = list.filter((v) => v.pic && !isAdult(v))
        const got = ok.find((v) => nameKey(v.name) === nkWant) ?? ok.find((v) => nameHit(v.name, name))
        if (!got) continue
        const nk = nameKey(got.name)
        if (taken.has(nk)) return
        taken.add(nk)
        picked.push({ vod: got })
        return
      } catch {
        dead.add(site.id)
      }
    }
  }

  const runBatch = async (names: string[], size: number): Promise<void> => {
    for (let i = 0; i < names.length && picked.length < 5; i += size) {
      await Promise.all(names.slice(i, i + size).map(pickOne))
    }
  }

  // 主题名单随机序取前 8 个，分两批并行搜，命中 5 部就收手
  await runBatch(shuffled(theme.names, seed).slice(0, 8), 8)
  if (picked.length < 5) {
    await new Promise((r) => setTimeout(r, 600))
    dead.clear()
    const fallback = shuffled(CURATED, seed * 13 + 7)
      .map((it) => it.name)
      .filter((n) => !taken.has(nameKey(n)) && !tried.has(nameKey(n)) && !isHeroBanned(n))
      .slice(0, 28)
    await runBatch(fallback, 8)
  }
  if (!picked.length) return null

  // 名气靠前的放第一个，Hero 首屏更稳
  picked.sort((a, b) => {
    const ra = curatedRank(a.vod.name)
    const rb = curatedRank(b.vod.name)
    return (ra < 0 ? 9999 : ra) - (rb < 0 ? 9999 : rb)
  })
  const state: TodayState = {
    date,
    themeIndex,
    items: picked.slice(0, 5),
    at: Date.now()
  }
  todayMemo = state
  writeTodayDisk(state)
  return state
}

export async function todayPicks(): Promise<TodayPicks | null> {
  const date = todayDateKey()
  if (todayMemo?.date === date && todayMemo.items.length) {
    void ensureTodayStills(todayMemo)
    return todayResult(todayMemo)
  }
  const disk = readTodayDisk()
  if (disk && disk.date === date && disk.items.length >= 3) {
    todayMemo = disk
    void ensureTodayStills(disk)
    return todayResult(disk)
  }
  if (!todayInflight) {
    todayInflight = buildTodayPicks(date).finally(() => {
      todayInflight = null
    })
  }
  const built = await todayInflight
  if (!built) return null
  // 首次生成不用为了剧照干等太久：最多等 2.6 秒，剩下的后台继续补齐，前端稍后再取一次
  const stillJob = ensureTodayStills(built)
  if (stillJob) {
    await Promise.race([stillJob, new Promise<void>((r) => setTimeout(r, 2600))])
  }
  return todayResult(built)
}

/* ------------------------------------------------- 五个分类页的每日精选 Hero */

type HeroCat = 'movie' | 'tv' | 'show' | 'anime' | 'doc'

const CATEGORY_THEMES: Record<HeroCat, { title: string; subtitle: string }> = {
  movie: {
    title: '光影佳片',
    subtitle: '从影史经典到近年口碑之作，今天挑五部值得坐下来慢慢看的电影。'
  },
  tv: {
    title: '好剧连刷',
    subtitle: '人物立得住、故事有后劲，这几部高口碑剧集适合一集接一集看下去。'
  },
  show: {
    title: '快乐下饭',
    subtitle: '轻松、有趣、不费脑，吃饭或放空的时候打开刚刚好。'
  },
  anime: {
    title: '热血与治愈',
    subtitle: '从热血冒险到温柔日常，挑几部画风和故事都在线的动画。'
  },
  doc: {
    title: '真实世界',
    subtitle: '把镜头交给山河、城市和普通人，看完会重新认识身边的世界。'
  }
}

const CAT_HERO_DISK = 'category-heroes.json'
const catHeroMemo = new Map<string, TodayState>()
const catHeroInflight = new Map<string, Promise<TodayState | null>>()

function readCatHeroDisk(): Record<string, TodayState> {
  try {
    const raw = readFileSync(join(dataDir(), CAT_HERO_DISK), 'utf8')
    const obj = JSON.parse(raw) as Record<string, Partial<TodayState>>
    const out: Record<string, TodayState> = {}
    if (!obj || typeof obj !== 'object') return out
    for (const [k, v] of Object.entries(obj)) {
      if (!v || typeof v.date !== 'string' || !Array.isArray(v.items) || !v.items.length) continue
      const rawItems = v.items.filter((it) => it?.vod?.siteId && it?.vod?.vodId && it.vod.pic)
      const items = rawItems.map((it) => (it.still ? { ...it, still: cleanBackdropUrl(it.still) } : it))
      if (!items.length) continue
      out[k] = {
        date: v.date,
        themeIndex: 0,
        ...(v.theme?.title && v.theme?.subtitle ? { theme: v.theme } : {}),
        items,
        at: Number(v.at) || Date.now()
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeCatHeroDisk(key: string, state: TodayState): void {
  try {
    const all = readCatHeroDisk()
    all[key] = state
    const keys = Object.keys(all)
    if (keys.length > 18) {
      keys
        .sort((a, b) => all[a].at - all[b].at)
        .slice(0, keys.length - 18)
        .forEach((k) => delete all[k])
    }
    writeFileSync(join(dataDir(), CAT_HERO_DISK), JSON.stringify(all), 'utf8')
  } catch {
    /* ignore */
  }
}

function ensureCatHeroStills(cat: HeroCat, state: TodayState): Promise<void> | null {
  const cacheKey = `${state.date}:${cat}`
  return ensureStateStills(
    state,
    `cat:${cacheKey}`,
    cacheKey,
    () => {
      const cur = catHeroMemo.get(cacheKey)
      if (cur) {
        cur.at = Date.now()
        writeCatHeroDisk(cacheKey, cur)
      }
    },
    cat === 'anime'
  )
}

async function buildCategoryHero(cat: HeroCat, date: string): Promise<TodayState | null> {
  const sites = activeSites().slice(0, 2)
  if (!sites.length) return null
  const source = curatedOf(cat).map((it) => it.name)
  if (!source.length) return null
  const seed = todaySeed(`${date}:${cat}`) + (heroSalt.get(`cat:${cat}`) ?? 0) * 7919
  const names = shuffled(source, seed).filter((n) => !isHeroBanned(n))
  if (!names.length) return null
  const picked: TodayPick[] = []
  const taken = new Set<string>()
  const dead = new Set<string>()
  const tried = new Set<string>()

  const pickOne = async (name: string): Promise<void> => {
    const nkWant = nameKey(name)
    if (!nkWant || taken.has(nkWant) || tried.has(nkWant) || isHeroBanned(name)) return
    tried.add(nkWant)
    for (const site of sites) {
      if (dead.has(site.id)) continue
      try {
        const list = await searchSiteAny(site, name, 3500)
        const ok = list.filter((v) => v.pic && !isAdult(v))
        const got = ok.find((v) => nameKey(v.name) === nkWant) ?? ok.find((v) => nameHit(v.name, name))
        if (!got) continue
        const nk = nameKey(got.name)
        if (taken.has(nk)) return
        taken.add(nk)
        picked.push({ vod: got })
        return
      } catch {
        dead.add(site.id)
      }
    }
  }

  const runBatch = async (list: string[], size: number): Promise<void> => {
    for (let i = 0; i < list.length && picked.length < 5; i += size) {
      await Promise.all(list.slice(i, i + size).map(pickOne))
    }
  }

  await runBatch(names.slice(0, 18), 8)
  if (picked.length < 5) {
    await new Promise((r) => setTimeout(r, 600))
    dead.clear()
    await runBatch(names.slice(18, 40), 8)
  }
  if (!picked.length) return null

  picked.sort((a, b) => {
    const ra = curatedRank(a.vod.name)
    const rb = curatedRank(b.vod.name)
    return (ra < 0 ? 9999 : ra) - (rb < 0 ? 9999 : rb)
  })
  const state: TodayState = {
    date,
    themeIndex: 0,
    theme: CATEGORY_THEMES[cat],
    items: picked.slice(0, 5),
    at: Date.now()
  }
  const cacheKey = `${date}:${cat}`
  catHeroMemo.set(cacheKey, state)
  writeCatHeroDisk(cacheKey, state)
  return state
}

export async function categoryHero(cat: string): Promise<TodayPicks | null> {
  if (!Object.prototype.hasOwnProperty.call(CATEGORY_THEMES, cat)) return null
  const key = cat as HeroCat
  const date = todayDateKey()
  const cacheKey = `${date}:${key}`
  const memo = catHeroMemo.get(cacheKey)
  if (memo?.items.length) {
    void ensureCatHeroStills(key, memo)
    return todayResult(memo)
  }
  const disk = readCatHeroDisk()[cacheKey]
  if (disk && disk.items.length >= 2) {
    catHeroMemo.set(cacheKey, disk)
    void ensureCatHeroStills(key, disk)
    return todayResult(disk)
  }
  let job = catHeroInflight.get(cacheKey)
  if (!job) {
    job = buildCategoryHero(key, date).finally(() => {
      catHeroInflight.delete(cacheKey)
    })
    catHeroInflight.set(cacheKey, job)
  }
  const built = await job
  if (!built) return null
  const stillJob = ensureCatHeroStills(key, built)
  if (stillJob) {
    await Promise.race([stillJob, new Promise<void>((r) => setTimeout(r, 2600))])
  }
  return todayResult(built)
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
  const subKey = nameKey(keyword)
  const emit = (bundles: VodBundle[]): void => {
    searchLatest.set(subKey, bundles)
    try {
      onChunk?.(bundles)
    } catch {
      /* 回调异常不影响搜索 */
    }
    const subs = searchSubs.get(subKey)
    if (subs) {
      for (const fn of subs) {
        try {
          fn(bundles)
        } catch {
          /* ignore */
        }
      }
    }
  }
  const sites = activeSites()
  const all: Vod[] = []
  try {
    await Promise.all(
      sites.map(async (site) => {
        try {
          const list = await searchSiteAny(site, keyword)
          if (list.length) {
            all.push(...list)
            emit(bundleOf(all))
          }
        } catch {
          /* 单个站点挂了不影响其他 */
        }
      })
    )
    return bundleOf(all)
  } finally {
    searchLatest.delete(subKey)
  }
}

/* ------------------------------------------------------------ 搜索联想 */
const suggestCache = new Map<string, { at: number; names: string[] }>()

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}

/** 输入框联想：并发问各站点，短超时收口，只回片名列表并做缓存 */
export async function suggest(wd: string, limit = 12): Promise<string[]> {
  const keyword = wd.trim()
  if (!keyword) return []
  const cacheKey = keyword.toLowerCase()
  const hit = suggestCache.get(cacheKey)
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.names
  const names = new Map<string, { name: string; count: number }>()
  const collect = (list: Vod[]): void => {
    for (const v of list) {
      const name = String(v?.name ?? '').trim()
      if (!name) continue
      const k = nameKey(name)
      const hit = names.get(k)
      if (hit) hit.count++
      else names.set(k, { name, count: 1 })
    }
  }
  const sites = activeSites()
  const work = Promise.allSettled(
    sites.map(async (site) => {
      try {
        const list = await withTimeout(searchSiteAny(site, keyword, 2200), 2300)
        collect(list)
      } catch {
        /* 单个站点超时/失败不影响联想 */
      }
    })
  )
  await Promise.race([work, new Promise<void>((r) => setTimeout(r, 2200))])
  const low = keyword.toLowerCase()
  const out = [...names.values()]
    .sort((a, b) => {
      const al = a.name.toLowerCase()
      const bl = b.name.toLowerCase()
      const ap = al.startsWith(low) ? 0 : 1
      const bp = bl.startsWith(low) ? 0 : 1
      return (
        ap - bp ||
        b.count - a.count ||
        a.name.length - b.name.length ||
        a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
      )
    })
    .slice(0, Math.max(1, limit))
    .map((x) => x.name)
  if (suggestCache.size > 80) suggestCache.delete(suggestCache.keys().next().value as string)
  suggestCache.set(cacheKey, { at: Date.now(), names: out })
  return out
}

/* ------------------------------------------------------------ 详情 / 播放 */

export async function detail(siteId: string, vodId: string): Promise<VodDetail | null> {
  const site = usableSite(siteId)
  if (!site) throw new Error('站点不存在或已被禁用')
  const key = `detail:${siteId}:${vodId}`
  const hit = cache.get(key)
  const cachedDetail = hit && Date.now() - hit.at < 5 * 60_000 ? (hit.data as VodDetail | null) : null
  // 有过线路的详情才走 5 分钟缓存；空选集的响应不落缓存，避免偶然一次抽风让选集空白 5 分钟
  if (cachedDetail && cachedDetail.lines.length) return cachedDetail
  const running = inflight.get(key)
  if (running) return running as Promise<VodDetail | null>
  const p = (async (): Promise<VodDetail | null> => {
    let d = await detailSiteAny(site, vodId)
    if (!d || !d.lines.length) {
      // 采集站偶发返回缺少 vod_play_url 的详情，隔几百毫秒补拉一次
      await new Promise((r) => setTimeout(r, 450))
      const again = await detailSiteAny(site, vodId).catch(() => null)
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
  const site = usableSite(siteId)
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

/**
 * 同名影片在别的站点上的版本（播放中换片源用）。
 * 传入 onChunk 时不等所有站点到齐：每有一个站点返回就先推一批，浮层不用干等最慢的站。
 */
export async function otherSources(
  siteId: string,
  vodId: string,
  name: string,
  onChunk?: (list: Vod[]) => void
): Promise<Vod[]> {
  const clean = name.trim()
  if (!clean) return []
  const key = nameKey(clean)
  const pick = (bundles: VodBundle[]): Vod[] => {
    const bundle = bundles.find((b) => nameKey(b.name) === key)
    return (bundle?.items ?? []).filter((v) => !(v.siteId === siteId && v.vodId === vodId))
  }
  let sub: ((bundles: VodBundle[]) => void) | null = null
  if (onChunk) {
    const push = (bundles: VodBundle[]): void => {
      try {
        onChunk(pick(bundles))
      } catch {
        /* ignore */
      }
    }
    sub = push
    let set = searchSubs.get(key)
    if (!set) {
      set = new Set()
      searchSubs.set(key, set)
    }
    set.add(push)
    const latest = searchLatest.get(key)
    if (latest) push(latest)
  }
  try {
    const bundles = await cached(`search:${key}`, 5 * 60_000, () => search(clean))
    const list = pick(bundles)
    if (onChunk) sub?.(bundles)
    return list
  } catch {
    return []
  } finally {
    if (sub) {
      const set = searchSubs.get(key)
      set?.delete(sub)
      if (set && !set.size) searchSubs.delete(key)
    }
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

/* ------------------------------------------------------------ 线路可播性探测 */

const PROBE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** 探一个媒体地址：m3u8 看播放列表是否有效并顺手探第一个分片，mp4/flv 取一小段看能否出数据 */
async function probeMediaUrl(
  url: string,
  referer: string | undefined,
  deadline: number,
  depth = 0
): Promise<{ ok: boolean; reason?: string }> {
  const left = deadline - Date.now()
  if (left <= 200) return { ok: false, reason: '探测超时' }
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), left)
  const isPlaylist = /\.m3u8(?:$|\?)/i.test(url) || /mpegurl/i.test(url)
  try {
    const res = await net.fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: ctl.signal,
      headers: {
        'User-Agent': PROBE_UA,
        ...(referer ? { Referer: referer } : {}),
        ...(isPlaylist ? {} : { Range: 'bytes=0-2047' })
      }
    })
    if (!res.ok && res.status !== 206) {
      try {
        await res.body?.cancel()
      } catch {
        /* ignore */
      }
      if (res.status === 403) return { ok: false, reason: 'HTTP 403（CDN 拒绝访问）' }
      if (res.status === 404 || res.status === 410) return { ok: false, reason: `HTTP ${res.status}（播放地址已失效）` }
      return { ok: false, reason: `HTTP ${res.status}` }
    }
    const ct = res.headers.get('content-type') || ''
    if (isPlaylist || /mpegurl|m3u/i.test(ct)) {
      const text = await res.text()
      if (!/#EXTM3U|#EXTINF/i.test(text)) return { ok: false, reason: '播放列表内容无效' }
      const first = text
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((l) => l && !l.startsWith('#'))
      if (first && depth < 2) {
        let seg = first
        try {
          seg = new URL(first, url).toString()
        } catch {
          /* 保持原样 */
        }
        const sub = await probeMediaUrl(seg, referer, deadline, depth + 1)
        if (!sub.ok) return { ok: false, reason: `分片不可播（${sub.reason || '未知原因'}）` }
      }
      return { ok: true }
    }
    // 非播放列表：状态码过了就说明能拿到媒体数据，主动断开别拉整部片
    try {
      await res.body?.cancel()
    } catch {
      /* ignore */
    }
    return { ok: true }
  } catch (err) {
    const name = (err as Error)?.name ?? ''
    if (/abort/i.test(name)) return { ok: false, reason: '连接超时' }
    return { ok: false, reason: '网络不可达' }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 详情页线路可播性探测：拿这条线路首集地址，解析成直链后实际探一下能不能打开。
 * 和真正播放走同一套 resolvePlayUrl，所以「探测可播」基本等价于点进去能起播。
 */
export async function probeLine(
  siteId: string,
  vodId: string,
  lineIndex: number
): Promise<{ ok: boolean; reason?: string }> {
  const site = usableSite(siteId)
  if (!site) return { ok: false, reason: '站点不存在或已被禁用' }
  let referer: string | undefined
  try {
    referer = site.api ? `${new URL(site.api).origin}/` : undefined
  } catch {
    referer = undefined
  }
  let d: VodDetail | null = null
  try {
    d = await Promise.race([
      detail(siteId, vodId),
      new Promise<null>((r) => setTimeout(() => r(null), 6500))
    ])
  } catch {
    d = null
  }
  if (!d) return { ok: false, reason: '片源详情没响应' }
  const ep = d.lines[lineIndex]?.episodes?.find((x) => x && x.url)
  if (!ep) return { ok: false, reason: '这条线路没有播放地址' }
  const deadline = Date.now() + 9000
  let r: Awaited<ReturnType<typeof import('./resolve').resolvePlayUrl>>
  try {
    const { resolvePlayUrl } = await import('./resolve')
    r = await Promise.race([
      resolvePlayUrl(ep.url, referer),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('解析超时')), 7000))
    ])
  } catch (err) {
    return { ok: false, reason: (err as Error)?.message || '解析失败' }
  }
  if (!r.ok || !r.url) return { ok: false, reason: r.error || '解析不出播放地址' }
  return probeMediaUrl(r.url, referer, deadline)
}

/* ------------------------------------------------------------------ 片库 */

export function historyGroups(): HistoryGroup[] {
  const groups = new Map<string, HistoryGroup>()
  const hiddenIds = hiddenOnlySiteIds()
  for (const item of libStore.get().history) {
    if (hiddenIds.has(item.siteId)) continue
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
  // 追剧：看到最新一集后自动追平（内部只在该改的时候推给界面）
  syncFollowProgress(item)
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
  const hiddenIds = hiddenOnlySiteIds()
  return [...libStore.get().favorites].filter((f) => !hiddenIds.has(f.siteId)).sort((a, b) => b.addedAt - a.addedAt)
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

/* ------------------------------------------------------------ 追剧 */

const followKey = (siteId: string, vodId: string): string => `${siteId}|${vodId}`

let followPush: (() => void) | null = null
export function setFollowPush(fn: () => void): void {
  followPush = fn
}
function pushFollows(): void {
  try {
    followPush?.()
  } catch {
    /* 界面没起来也不影响写盘 */
  }
}

function historySeen(siteId: string, vodId: string): number {
  let seen = 0
  for (const h of libStore.get().history) {
    if (h.siteId === siteId && h.vodId === vodId) seen = Math.max(seen, Number(h.epIndex) + 1)
  }
  return seen
}

/** 追剧记录在同步里的唯一键：站点 + 影片 ID */
export function followKeyOf(siteId: string, vodId: string): string {
  return `${siteId}|${vodId}`
}

/** 给同步模块用的原始列表（不做隐藏订阅过滤）和删除墓碑 */
export function getFollowsRaw(): FollowItem[] {
  return followStore.get().map((f) => ({ ...f }))
}

export function getFollowTombs(): Record<string, number> {
  return { ...followTombStore.get() }
}

/** 应用合并后的追剧记录与墓碑；由同步模块调用，不触发循环同步 */
export function applyFollowSyncState(items: FollowItem[], tombs: Record<string, number>): void {
  const now = Date.now()
  const ttl = 90 * 24 * 60 * 60 * 1000
  const nextTombs: Record<string, number> = {}
  for (const [k, v] of Object.entries(tombs || {})) {
    if (typeof v === 'number' && Number.isFinite(v) && v > now - ttl) nextTombs[k] = v
  }
  const nextItems = (Array.isArray(items) ? items : []).filter((f) => f && f.siteId && f.vodId && f.name)
  followTombStore.set(nextTombs)
  followStore.set(nextItems)
  pushFollows()
}

export function listFollows(): FollowItem[] {
  const hiddenIds = hiddenOnlySiteIds()
  return followStore
    .get()
    .filter((f) => f && f.siteId && f.vodId && !hiddenIds.has(f.siteId))
    .map((f) => {
      // 历史记录里已经看过的集数优先，避免旧数据没同步到 follows.json 时显示落后
      const seen = Math.max(Number(f.seenEpisodes) || 0, historySeen(f.siteId, f.vodId))
      return seen === f.seenEpisodes ? { ...f } : { ...f, seenEpisodes: seen }
    })
}

export function addFollow(input: FollowInput): FollowItem[] {
  const siteId = String(input?.siteId ?? '').trim()
  const vodId = String(input?.vodId ?? '').trim()
  const name = String(input?.name ?? '').trim()
  if (!siteId || !vodId || !name) throw new Error('影片信息不完整，稍后再试')
  const now = Date.now()
  const lineEpisodes = Math.max(0, Number(input.latestEpisodes) || 0)
  const latest = Math.max(lineEpisodes, parseEpisodeCount(input.remarks))
  const seen = historySeen(siteId, vodId)
  const fk = followKeyOf(siteId, vodId)
  followTombStore.update((t) => {
    if (!(fk in t)) return t
    const next = { ...t }
    delete next[fk]
    return next
  })
  followStore.update((list) => {
    const old = list.find((f) => f.siteId === siteId && f.vodId === vodId)
    if (old) {
      // 已经追过：只更新封面 / 片名 / 备注，不重置基线和暂停状态
      return list.map((f) =>
        f.siteId === siteId && f.vodId === vodId
          ? {
              ...f,
              siteName: input.siteName || f.siteName,
              name,
              pic: input.pic || f.pic,
              typeName: input.typeName || f.typeName,
              area: input.area || f.area,
              year: input.year || f.year,
              remarks: input.remarks || f.remarks,
              lineIndex: Number.isFinite(Number(input.lineIndex)) ? Number(input.lineIndex) : f.lineIndex,
              lineEpisodes: lineEpisodes || f.lineEpisodes,
              latestEpisodes: Math.max(f.latestEpisodes || 0, latest),
              updatedAt: now
            }
          : f
      )
    }
    const item: FollowItem = {
      siteId,
      siteName: String(input.siteName ?? '').trim(),
      vodId,
      name,
      pic: String(input.pic ?? '').trim(),
      typeName: String(input.typeName ?? '').trim(),
      area: String(input.area ?? '').trim(),
      year: String(input.year ?? '').trim(),
      remarks: String(input.remarks ?? '').trim(),
      lineIndex: Math.max(0, Number(input.lineIndex) || 0),
      lineEpisodes: lineEpisodes || latest,
      latestEpisodes: latest,
      baselineEpisodes: latest,
      seenEpisodes: seen,
      lastNotifiedEpisodes: latest,
      paused: false,
      addedAt: now,
      updatedAt: now,
      checkedAt: now
    }
    return [item, ...list]
  })
  pushFollows()
  return listFollows()
}

export function removeFollow(siteId: string, vodId: string): FollowItem[] {
  const now = Date.now()
  const fk = followKeyOf(siteId, vodId)
  followTombStore.update((t) => ({ ...t, [fk]: now }))
  followStore.update((list) => list.filter((f) => !(f.siteId === siteId && f.vodId === vodId)))
  pushFollows()
  return listFollows()
}

export function setFollowPaused(siteId: string, vodId: string, paused: boolean): FollowItem[] {
  followStore.update((list) =>
    list.map((f) =>
      f.siteId === siteId && f.vodId === vodId ? { ...f, paused: Boolean(paused), updatedAt: Date.now() } : f
    )
  )
  pushFollows()
  return listFollows()
}

/** 播放历史更新时同步追剧进度：看到最新一集就自动清掉更新标记 */
export function syncFollowProgress(item: HistoryItem): void {
  let changed = false
  followStore.update((list) =>
    list.map((f) => {
      if (f.siteId !== item.siteId || f.vodId !== item.vodId) return f
      const seen = Math.max(Number(f.seenEpisodes) || 0, Number(item.epIndex) + 1, historySeen(item.siteId, item.vodId))
      const caught =
        (f.latestEpisodes > 0 && seen >= f.latestEpisodes) ||
        (f.lineEpisodes > 0 && Number(item.epIndex) + 1 >= f.lineEpisodes)
      const baseline = caught ? Math.max(f.baselineEpisodes, f.latestEpisodes) : f.baselineEpisodes
      const notified = caught ? Math.max(f.lastNotifiedEpisodes, f.latestEpisodes) : f.lastNotifiedEpisodes
      if (seen === f.seenEpisodes && baseline === f.baselineEpisodes && notified === f.lastNotifiedEpisodes) {
        return f
      }
      changed = true
      return {
        ...f,
        seenEpisodes: seen,
        baselineEpisodes: baseline,
        lastNotifiedEpisodes: notified,
        updatedAt: Date.now()
      }
    })
  )
  if (changed) pushFollows()
}

function raceTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}

export async function checkFollows(sendNotify = false): Promise<FollowCheckResult> {
  const hiddenIds = hiddenOnlySiteIds()
  const snapshot = followStore.get().filter((f) => f && f.siteId && f.vodId && !hiddenIds.has(f.siteId))
  const checkedAt = Date.now()
  if (!snapshot.length) {
    return { ok: true, items: [], updated: 0, errors: 0, checkedAt, notifyItems: [] }
  }
  const results: { item: FollowItem; notify: boolean }[] = new Array(snapshot.length)
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < snapshot.length) {
      const i = cursor++
      const item = snapshot[i] as FollowItem
      let notify = false
      let next: FollowItem
      try {
        const site = usableSite(item.siteId)
        if (!site) throw new Error('站点不存在或已停用')
        const d = await raceTimeout(detailSiteAny(site, item.vodId), 10000, '片源 10 秒没响应')
        if (!d || !d.lines?.length) throw new Error('片源没返回选集')
        let bestIdx = 0
        let maxEp = 0
        d.lines.forEach((l, idx) => {
          const n = l.episodes.length
          if (n > maxEp) {
            maxEp = n
            bestIdx = idx
          }
        })
        const remarkEp = parseEpisodeCount(d.remarks)
        const latestNow = Math.max(maxEp, remarkEp)
        if (latestNow <= 0 && !item.latestEpisodes) throw new Error('片源没有返回集数')
        const latest = Math.max(Number(item.latestEpisodes) || 0, latestNow)
        const now = Date.now()
        let lastNotified = Number(item.lastNotifiedEpisodes) || 0
        if (latest > lastNotified) {
          if (sendNotify && !item.paused) {
            notify = true
            lastNotified = latest
          } else if (!sendNotify) {
            // 手动检查 / 暂停中看到更新：不弹通知，但记下已通知过的集数，避免以后重复弹旧更新
            lastNotified = latest
          }
        }
        next = {
          ...item,
          siteName: d.siteName || item.siteName,
          name: d.name || item.name,
          pic: d.pic || item.pic,
          typeName: d.typeName || item.typeName,
          area: d.area || item.area,
          year: d.year || item.year,
          remarks: d.remarks || item.remarks,
          lineIndex: maxEp > 0 ? bestIdx : item.lineIndex,
          lineEpisodes: maxEp > 0 ? maxEp : item.lineEpisodes,
          latestEpisodes: latest,
          lastNotifiedEpisodes: lastNotified,
          lastError: undefined,
          checkedAt: now,
          updatedAt: latest !== item.latestEpisodes ? now : item.updatedAt
        }
      } catch (err) {
        next = {
          ...item,
          lastError: String((err as Error)?.message || '片源请求失败'),
          checkedAt: Date.now()
        }
      }
      results[i] = { item: next, notify }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, snapshot.length) }, () => worker()))
  const byKey = new Map(results.map((r) => [followKey(r.item.siteId, r.item.vodId), r]))
  const notifyItems: FollowItem[] = []
  let updated = 0
  let errors = 0
  followStore.update((list) =>
    list.map((cur) => {
      const r = byKey.get(followKey(cur.siteId, cur.vodId))
      if (!r) return cur
      if (r.item.lastError) errors += 1
      if (followHasUpdate(r.item)) updated += 1
      if (r.notify) notifyItems.push(r.item)
      return r.item
    })
  )
  pushFollows()
  return {
    ok: true,
    items: listFollows(),
    updated,
    errors,
    checkedAt,
    notifyItems
  }
}

/* ---------------------------------------------------------- D37 隐私空间 */

function hashPin(pin: string, salt: string): string {
  return createHash('sha256').update(`${salt}:${pin}`).digest('hex')
}

export function privacyStatus(): {
  hasPin: boolean
  unlocked: boolean
  favorites: number
  history: number
  hiddenSubs: number
} {
  const st = privacyStore.get()
  return {
    hasPin: !!st.pinHash,
    unlocked: privacyUnlocked,
    favorites: st.favorites.length,
    history: st.history.length,
    hiddenSubs: subStore.get().filter((s) => s.hidden).length
  }
}

export function privacySetPin(pin: string, currentPin?: string): { ok: boolean; error?: string } {
  const clean = String(pin ?? '').trim()
  if (!/^\d{4,8}$/.test(clean)) return { ok: false, error: '密码需要是 4–8 位数字' }
  const st = privacyStore.get()
  if (st.pinHash) {
    if (!currentPin || hashPin(String(currentPin), st.salt ?? '') !== st.pinHash) {
      return { ok: false, error: '原密码不对' }
    }
  }
  const salt = randomBytes(12).toString('hex')
  privacyStore.update((cur) => ({ ...cur, salt, pinHash: hashPin(clean, salt) }))
  privacyUnlocked = true
  return { ok: true }
}

export function privacyUnlock(pin: string): { ok: boolean; error?: string } {
  const st = privacyStore.get()
  if (!st.pinHash) return { ok: false, error: '还没设置隐私空间密码' }
  const clean = String(pin ?? '').trim()
  if (hashPin(clean, st.salt ?? '') !== st.pinHash) return { ok: false, error: '密码不对' }
  privacyUnlocked = true
  return { ok: true }
}

export function privacyLock(): void {
  privacyUnlocked = false
}

function requirePrivacy(): void {
  if (!privacyUnlocked) throw new Error('隐私空间还没解锁')
}

export function privacyFavorites(): FavoriteItem[] {
  if (!privacyUnlocked) return []
  return [...privacyStore.get().favorites].sort((a, b) => b.addedAt - a.addedAt)
}

export function privacyAddFavorite(item: FavoriteItem): FavoriteItem[] {
  requirePrivacy()
  privacyStore.update((st) => ({
    ...st,
    favorites: [
      { ...item, addedAt: Date.now() },
      ...st.favorites.filter((f) => !(f.siteId === item.siteId && f.vodId === item.vodId))
    ]
  }))
  return privacyFavorites()
}

export function privacyRemoveFavorite(siteId: string, vodId: string): FavoriteItem[] {
  requirePrivacy()
  privacyStore.update((st) => ({
    ...st,
    favorites: st.favorites.filter((f) => !(f.siteId === siteId && f.vodId === vodId))
  }))
  return privacyFavorites()
}

export function privacyHistory(): HistoryItem[] {
  if (!privacyUnlocked) return []
  return [...privacyStore.get().history].sort((a, b) => b.updatedAt - a.updatedAt)
}

export function privacyRecordHistory(item: HistoryItem): HistoryItem[] {
  if (!privacyUnlocked) return []
  privacyStore.update((st) => ({
    ...st,
    history: [
      { ...item, updatedAt: Date.now() },
      ...st.history.filter(
        (h) =>
          !(h.siteId === item.siteId && h.vodId === item.vodId && h.lineIndex === item.lineIndex && h.epIndex === item.epIndex)
      )
    ].slice(0, 200)
  }))
  return privacyHistory()
}

/** 隐私空间搜索：只在隐藏订阅里找片 */
export async function privacySearch(wd: string): Promise<VodBundle[]> {
  requirePrivacy()
  const keyword = wd.trim()
  if (!keyword) return []
  const sites = hiddenSites()
  const all: Vod[] = []
  await Promise.all(
    sites.map(async (site) => {
      try {
        const list = await searchSiteAny(site, keyword)
        if (list.length) all.push(...list)
      } catch {
        /* 单个站点失败忽略 */
      }
    })
  )
  return bundleOf(all)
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

/** 本机内置源预设文件（data\presets\public-cms.json）也按 PRESET_SITES 校准测试源，避免旧版文件把已删测试源带回来 */
function reconcileLocalPresetFile(extras: typeof PRESET_SITES): void {
  const file = join(dataDir(), 'presets', 'public-cms.json')
  if (!existsSync(file)) return
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown
    const isArray = Array.isArray(raw)
    const obj = raw && typeof raw === 'object' && !isArray ? (raw as Record<string, unknown>) : null
    const arr = isArray ? (raw as unknown[]) : Array.isArray(obj?.sites) ? (obj!.sites as unknown[]) : null
    if (!arr) return
    const byApi = new Map(extras.map((s) => [s.api, s]))
    const seen = new Set<string>()
    const next: unknown[] = []
    let changed = false
    for (const item of arr) {
      if (!item || typeof item !== 'object') {
        next.push(item)
        continue
      }
      const it = item as Record<string, unknown>
      if (it.kind !== 'bili' && it.type !== 'bili') {
        next.push(item)
        continue
      }
      const ex = byApi.get(String(it.api ?? ''))
      if (!ex || seen.has(ex.api)) {
        changed = true
        continue
      }
      seen.add(ex.api)
      if (it.key !== ex.key || it.name !== ex.name) {
        changed = true
        next.push({ ...it, key: ex.key, name: ex.name, type: 'bili', kind: 'bili' })
      } else {
        next.push(item)
      }
    }
    // PRESET_SITES 里新加的测试源，本地旧预设文件没有就补上
    for (const ex of extras) {
      if (seen.has(ex.api)) continue
      seen.add(ex.api)
      changed = true
      next.push({
        key: ex.key,
        name: ex.name,
        type: 'bili',
        kind: 'bili',
        api: ex.api,
        searchable: 1
      })
    }
    if (!changed) return
    // 原来的预设文件是 { format, name, note, sites, ... } 包一层，只替换 sites，别把外壳弄丢
    const out = obj ? { ...obj, sites: next } : next
    writeFileSync(file, JSON.stringify(out, null, 2), 'utf8')
  } catch {
    /* 预设文件损坏时不影响启动 */
  }
}

function isPresetSubscription(sub: Subscription, ownPreset: string): boolean {
  let isPreset = sub.name.includes('内置源')
  try {
    if (sub.url && !/^https?:\/\//i.test(sub.url) && resolve(sub.url).toLowerCase() === ownPreset) {
      isPreset = true
    }
  } catch {
    /* ignore */
  }
  return isPreset
}

/**
 * 按 PRESET_SITES 同步内置源订阅里的测试源：
 * - 现行测试源（如 B站戏曲）缺失就补、改名、修正 kind；
 * - 已经从 PRESET_SITES 撤掉的测试源，从老用户的内置源订阅 / 本地预设文件里清掉；
 * - 用户自己添加的订阅、自己添加的普通 CMS 站点一律不碰。
 */
export function ensurePresetTestSites(): void {
  const extras = PRESET_SITES.filter((s) => s.kind === 'bili')
  reconcileLocalPresetFile(extras)
  const list = subStore.get()
  if (!list.length) return
  const ownPreset = join(dataDir(), 'presets', 'public-cms.json').toLowerCase()
  const byApi = new Map(extras.map((s) => [s.api, s]))
  let changed = false
  const next = list.map((sub) => {
    if (!isPresetSubscription(sub, ownPreset)) return sub
    let touched = false
    const seenBili = new Set<string>()
    const sites: Site[] = []
    for (const s of sub.sites) {
      if (s.kind === 'bili') {
        const ex = byApi.get(s.api)
        // 不在当前 PRESET_SITES 里的测试源，或同一接口的重复测试源：清掉
        if (!ex || seenBili.has(s.api)) {
          touched = true
          continue
        }
        seenBili.add(s.api)
        if (s.name !== ex.name) {
          touched = true
          sites.push({ ...s, name: ex.name })
        } else {
          sites.push(s)
        }
        continue
      }
      sites.push(s)
    }
    const add = extras.filter((s) => !seenBili.has(s.api))
    if (!touched && !add.length) return sub
    changed = true
    const stamp = Date.now()
    const merged: Site[] = [
      ...sites,
      ...add.map((s) => ({
        id: s.key,
        name: s.name,
        api: s.api,
        ...(s.kind ? { kind: s.kind } : {}),
        enabled: true,
        syncedAt: stamp
      }))
    ]
    return { ...sub, sites: merged }
  })
  // 当前没有内置站点时，之前误建的空内置订阅也别留着
  const cleaned = next.filter((sub) => {
    if (PRESET_SITES.length > 0) return true
    if (!isPresetSubscription(sub, ownPreset)) return true
    const empty = sub.sites.length === 0 && (!sub.live || sub.live.length === 0)
    if (empty) changed = true
    return !empty
  })
  if (changed) subStore.set(cleaned)
}

/** 没有任何订阅时，落一条内置源；如果新版已没有内置站点，就不要创建空订阅 */
export function seedPreset(): void {
  if (subStore.get().length > 0) return
  if (PRESET_SITES.length === 0) return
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
        ...(s.kind ? { kind: s.kind } : {}),
        enabled: true,
        syncedAt: stamp
      })),
      live: PRESET_LIVE,
      syncedAt: stamp
    }
  ])
}

/**
 * 工程版专属内置猫源：只有构建期通过 .internal-sources.json 注入了地址才生效。
 * 公共发布构建里 __INTERNAL_CATPAW_URL__ 恒为空字符串，不会创建这个订阅。
 */
export async function ensureInternalCatPaw(): Promise<void> {
  const url = __INTERNAL_CATPAW_URL__
  if (!url) return
  const existing = subStore.get().find((s) => s.url === url)
  if (existing) {
    if (existing.enabled && existing.sites.length === 0) {
      try {
        await syncSub(existing.id)
      } catch {
        /* 错误已写入订阅，后续手动同步或下次启动会重试 */
      }
    }
    return
  }
  const stamp = Date.now()
  const sub: Subscription = {
    id: newId('sub'),
    name: '内置猫源 · 工程版',
    url,
    enabled: true,
    sites: [],
    live: [],
    syncedAt: stamp,
    sourceType: 'catpaw'
  }
  subStore.update((list) => (list.some((s) => s.url === url) ? list : [...list, sub]))
  try {
    await syncSub(sub.id)
  } catch {
    /* syncSub 已把错误写进订阅，下次启动或手动同步会重试 */
  }
}

