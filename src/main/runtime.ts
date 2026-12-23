import { fork, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { Episode, PlayLine, Site, Vod, VodDetail } from '@shared/types'
import { fetchText, normalizePicUrl, parsePlayUrl, toVod, type RawVod } from './cms'
import { dataDir } from './store'

/**
 * 脚本片源运行时：
 * - JS / CatVod / XBPQ / DRPY 跑在独立子进程里，避免用户脚本卡死主进程
 * - CatPaw 服务包同样起独立进程，通过本地 HTTP 调它的站点 API
 */

const runtimeRoot = () => join(dataDir(), 'runtime')
const catPawRoot = () => join(runtimeRoot(), 'catpaw')
const jsCacheRoot = () => join(runtimeRoot(), 'js')

function hashText(s: string): string {
  return createHash('sha1').update(s).digest('hex').slice(0, 16)
}

export function catPawEntryId(entryUrl: string): string {
  return hashText(entryUrl.trim())
}

function hostScript(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'runtime-host.cjs')
    : join(app.getAppPath(), 'build', 'runtime-host.cjs')
}

/* --------------------------------------------------------------- 子进程管理 */

interface PendingCall {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer: NodeJS.Timeout
}

class JsHost {
  private proc: ChildProcess | null = null
  private seq = 0
  private pending = new Map<number, PendingCall>()
  private booting: Promise<void> | null = null

  private start(): Promise<void> {
    if (this.proc && this.proc.connected) return Promise.resolve()
    if (this.booting) return this.booting
    this.booting = new Promise<void>((resolve, reject) => {
      const proc = fork(hostScript(), ['js'], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc']
      })
      this.proc = proc
      const timer = setTimeout(() => {
        if (this.proc === proc) this.stop()
        reject(new Error('JS 运行时启动超时'))
      }, 15000)
      proc.on('message', (msg: { type?: string; id?: number; ok?: boolean; data?: unknown; error?: string }) => {
        if (msg.type === 'boot') {
          clearTimeout(timer)
          resolve()
          return
        }
        if (msg.type === 'fatal') {
          clearTimeout(timer)
          reject(new Error(msg.error || 'JS 运行时启动失败'))
          return
        }
        if (typeof msg.id === 'number') {
          const p = this.pending.get(msg.id)
          if (!p) return
          clearTimeout(p.timer)
          this.pending.delete(msg.id)
          if (msg.ok) p.resolve(msg.data)
          else p.reject(new Error(msg.error || '脚本执行失败'))
        }
      })
      proc.on('exit', () => {
        clearTimeout(timer)
        if (this.proc === proc) this.proc = null
        this.booting = null
        for (const p of this.pending.values()) {
          clearTimeout(p.timer)
          p.reject(new Error('JS 运行时已退出'))
        }
        this.pending.clear()
        reject(new Error('JS 运行时启动失败'))
      })
      proc.on('error', (e) => {
        clearTimeout(timer)
        reject(new Error(`JS 运行时启动失败：${e.message}`))
      })
    }).finally(() => {
      this.booting = null
    })
    return this.booting
  }

  async call(
    scriptPath: string,
    sourceUrl: string,
    ext: string | undefined,
    action: string,
    params: Record<string, unknown>
  ): Promise<unknown> {
    await this.start()
    const proc = this.proc
    if (!proc || !proc.connected) throw new Error('JS 运行时未启动')
    const id = ++this.seq
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('脚本执行超时（30 秒）'))
      }, 34000)
      this.pending.set(id, { resolve, reject, timer })
      proc.send({ id, scriptPath, sourceUrl, ext: ext ?? '', action, params }, (err) => {
        if (err) {
          clearTimeout(timer)
          this.pending.delete(id)
          reject(new Error('发送到 JS 运行时失败'))
        }
      })
    })
  }

  stop(): void {
    if (this.proc) {
      try {
        this.proc.kill()
      } catch {
        /* ignore */
      }
      this.proc = null
    }
  }
}

interface CatPawService {
  proc: ChildProcess
  port: number
  ready: Promise<number>
}

const jsHost = new JsHost()
const catPawServices = new Map<string, CatPawService>()

function stopCatPaw(key: string): void {
  const s = catPawServices.get(key)
  if (!s) return
  catPawServices.delete(key)
  try {
    s.proc.kill()
  } catch {
    /* ignore */
  }
}

export function stopRuntimes(): void {
  jsHost.stop()
  for (const key of [...catPawServices.keys()]) stopCatPaw(key)
}

process.on('exit', () => {
  try {
    stopRuntimes()
  } catch {
    /* ignore */
  }
})

/* ----------------------------------------------------------- CatPaw 服务包 */

function catPawDirOf(id: string): string {
  return join(catPawRoot(), id)
}

/**
 * 安装猫源服务包：支持 xxx.js.md5 标准入口和直接填打包后的 index.js。
 * 返回 null 表示这个 JS 不是猫源服务包，应该按普通 JS 脚本源处理。
 */
export async function prepareCatPawBundle(entryUrl: string): Promise<{ id: string; dir: string; created: boolean } | null> {
  const clean = entryUrl.trim()
  const id = catPawEntryId(clean)
  const dir = catPawDirOf(id)
  const isLocal = !/^https?:\/\//i.test(clean)
  const readMaybe = async (target: string, timeout = 20000): Promise<string | null> => {
    try {
      if (/^https?:\/\//i.test(target)) return await fetchText(target, undefined, timeout)
      return existsSync(target) ? readFileSync(target, 'utf8') : null
    } catch {
      return null
    }
  }
  const isMd5Entry = /\.js\.md5(?:[?#]|$)/i.test(clean)
  if (isMd5Entry) {
    const baseUrl = clean.replace(/\.md5(?=[?#]|$)/i, '')
    const md5Raw = await readMaybe(clean, 20000)
    const md5Text = (md5Raw || '').trim().split(/\s+/)[0]?.toLowerCase() || ''
    if (!/^[a-f0-9]{32}$/.test(md5Text)) throw new Error('猫源入口校验文件不是有效的 MD5')
    const code = await readMaybe(baseUrl, 30000)
    if (code == null) throw new Error('猫源主文件下载失败')
    const actual = createHash('md5').update(code, 'utf8').digest('hex')
    if (actual !== md5Text) throw new Error('猫源入口校验失败：index.js 与 .md5 不一致')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'index.js'), code, 'utf8')
    const md5Base = clean.replace(/\.md5(?=[?#]|$)/i, '')
    const cfgMd5Path = md5Base.replace(/index\.js(?=[?#]|$)/i, 'index.config.js.md5')
    const cfgUrl = baseUrl.replace(/index\.js(?=[?#]|$)/i, 'index.config.js')
    const cfgMd5Text = ((await readMaybe(cfgMd5Path, 15000)) || '').trim().split(/\s+/)[0] || ''
    if (/^[a-f0-9]{32}$/i.test(cfgMd5Text)) {
      const cfg = await readMaybe(cfgUrl, 15000)
      if (cfg != null) {
        const got = createHash('md5').update(cfg, 'utf8').digest('hex')
        if (got !== cfgMd5Text.toLowerCase()) throw new Error('猫源配置校验失败：index.config.js 与 .md5 不一致')
        writeFileSync(join(dir, 'index.config.js'), cfg, 'utf8')
      }
    } else {
      const cfg = await readMaybe(cfgUrl, 15000)
      if (cfg != null) writeFileSync(join(dir, 'index.config.js'), cfg, 'utf8')
    }
    return { id, dir, created: true }
  }
  if (!/\.m?js(?:[?#]|$)/i.test(clean)) return null
  const text = await readMaybe(clean, 30000)
  if (text == null) return null
  if (!text.includes('catServerFactory') && !text.includes('websiteBundle')) return null
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.js'), text, 'utf8')
  const siblingCfg = clean.replace(/[\\/]index\.m?js(?=[?#]|$)/i, isLocal ? '\\index.config.js' : '/index.config.js')
  if (siblingCfg !== clean) {
    const cfg = await readMaybe(siblingCfg, 15000)
    if (cfg != null) writeFileSync(join(dir, 'index.config.js'), cfg, 'utf8')
  }
  return { id, dir, created: true }
}

async function ensureCatPawService(id: string): Promise<number> {
  const cached = catPawServices.get(id)
  if (cached) return cached.ready
  const dir = catPawDirOf(id)
  if (!existsSync(join(dir, 'index.js'))) throw new Error('猫源服务包还没下载，先同步一次订阅')
  const stateDir = join(dir, 'state')
  mkdirSync(stateDir, { recursive: true })
  let resolveReady!: (port: number) => void
  let rejectReady!: (e: Error) => void
  const ready = new Promise<number>((res, rej) => {
    resolveReady = res
    rejectReady = rej
  })
  const proc = fork(hostScript(), ['catpaw', join(dir, 'index.js'), stateDir], {
    cwd: dir,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  })
  const entry: CatPawService = { proc, port: 0, ready }
  catPawServices.set(id, entry)
  const timer = setTimeout(() => {
    if (catPawServices.get(id) === entry) stopCatPaw(id)
    rejectReady(new Error('猫源服务启动超时（20 秒）'))
  }, 22000)
  proc.on('message', (msg: { type?: string; port?: number; error?: string }) => {
    if (msg.type === 'ready' && typeof msg.port === 'number') {
      clearTimeout(timer)
      entry.port = msg.port
      resolveReady(msg.port)
    } else if (msg.type === 'fatal') {
      clearTimeout(timer)
      if (catPawServices.get(id) === entry) stopCatPaw(id)
      rejectReady(new Error(msg.error || '猫源服务启动失败'))
    }
  })
  proc.on('exit', () => {
    clearTimeout(timer)
    if (catPawServices.get(id) === entry) catPawServices.delete(id)
    rejectReady(new Error('猫源服务已退出'))
  })
  proc.on('error', (e) => {
    clearTimeout(timer)
    rejectReady(new Error(`猫源服务启动失败：${e.message}`))
  })
  return ready
}

async function localJson(url: string, body?: unknown, timeout = 20000): Promise<unknown> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeout)
  try {
    const res = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      signal: ctl.signal,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const text = await res.text()
    if (!res.ok) {
      let msg = text.slice(0, 200)
      try {
        const j = JSON.parse(text) as { message?: string; error?: string }
        msg = j.message || j.error || msg
      } catch {
        /* keep raw */
      }
      throw new Error(`猫源返回 HTTP ${res.status}${msg ? `：${msg}` : ''}`)
    }
    return JSON.parse(text) as unknown
  } finally {
    clearTimeout(timer)
  }
}

function catPawBaseUrl(id: string): Promise<string> {
  return ensureCatPawService(id).then((port) => `http://127.0.0.1:${port}`)
}

/** 读取猫源 /config 里的视频站点清单，展开成 MovieSMX 的站点 */
export async function catPawSites(entryUrl: string): Promise<Site[]> {
  const id = catPawEntryId(entryUrl)
  const dir = catPawDirOf(id)
  if (!existsSync(join(dir, 'index.js'))) {
    const installed = await prepareCatPawBundle(entryUrl)
    if (!installed) throw new Error('不是有效的猫源服务包')
  }
  // 重新读配置前先停掉旧进程，确保刚在猫源配置页改过的站点能立刻生效
  stopCatPaw(id)
  const base = await catPawBaseUrl(id)
  const cfg = (await localJson(`${base}/config`, undefined, 15000)) as {
    video?: { sites?: { key?: string; name?: string; type?: number | string; api?: string; ext?: unknown }[] }
  }
  const rawSites = cfg?.video?.sites ?? []
  const stamp = Date.now()
  const out: Site[] = []
  for (const s of rawSites) {
    const apiPath = String(s.api ?? '').trim()
    const key = String(s.key ?? '').trim()
    if (!apiPath) continue
    if (key === 'nodejs_baseset' || String(s.name ?? '').trim() === '配置') continue
    // /emby /alist-video 这类需要外部账号的站点跳过
    if (/^\/(?:emby|alist-video)\//i.test(apiPath)) continue
    if (!/^https?:\/\//i.test(apiPath) && !apiPath.startsWith('/')) continue
    const path = apiPath.startsWith('/') ? apiPath : `/${apiPath}`
    const idPart = key || path
    out.push({
      id: `cat_${id}_${hashText(idPart)}`,
      name: (s.name || key || '猫源站点').trim(),
      api: `catpaw://${id}${path}`,
      kind: 'catpaw',
      enabled: true,
      syncedAt: stamp
    })
  }
  return out
}

/** 打开猫源自带配置网页（用于在猫源里添加/管理源） */
export async function catPawWebsiteUrl(entryUrl: string): Promise<string> {
  const id = catPawEntryId(entryUrl)
  const base = await catPawBaseUrl(id)
  return `${base}/website`
}

function parseCatPawApi(api: string): { id: string; path: string } {
  // catpaw://<id>/spider/baseset/3
  const m = /^catpaw:\/\/([a-z0-9]+)(\/.*)?$/i.exec(api.trim())
  if (!m) throw new Error('猫源站点地址无效')
  return { id: m[1], path: m[2] || '/' }
}

/* ------------------------------------------------------------- JS 脚本源 */

function jsScriptPath(api: string): string | null {
  if (/^https?:\/\//i.test(api)) return null
  if (existsSync(api)) return api
  return null
}

async function ensureJsScript(site: Site): Promise<{ path: string; sourceUrl: string }> {
  const api = site.api.trim()
  const local = jsScriptPath(api)
  if (local) return { path: local, sourceUrl: api }
  if (!/^https?:\/\//i.test(api)) throw new Error('JS 片源地址不是有效的网址或本地文件')
  mkdirSync(jsCacheRoot(), { recursive: true })
  const path = join(jsCacheRoot(), `${hashText(api)}.js`)
  if (existsSync(path)) return { path, sourceUrl: api }
  const code = await fetchText(api, undefined, 20000)
  writeFileSync(path, code, 'utf8')
  return { path, sourceUrl: api }
}

async function callJs(site: Site, action: string, params: Record<string, unknown>): Promise<unknown> {
  let scriptPath = ''
  let sourceUrl = site.api
  let ext = site.ext
  if (site.kind === 'xbpq' && ext && /^https?:\/\//i.test(ext)) {
    // XBPQ 的 ext 有时是指向规则 JSON 的网址
    const text = await fetchText(ext, undefined, 15000)
    try {
      ext = JSON.stringify(JSON.parse(text))
    } catch {
      throw new Error('XBPQ 规则地址返回的不是有效 JSON')
    }
  }
  if (site.kind !== 'xbpq') {
    const got = await ensureJsScript(site)
    scriptPath = got.path
    sourceUrl = got.sourceUrl
  }
  return jsHost.call(scriptPath, sourceUrl, ext, action, params)
}

/* --------------------------------------------------------------- 结果归一 */

const DIRECT_URL = /^(?:https?:)?\/\//i

function rawItemToRawVod(it: Record<string, unknown>): RawVod {
  const pick = (...keys: string[]): unknown => {
    for (const k of keys) if (it[k] !== undefined && it[k] !== null && it[k] !== '') return it[k]
    return undefined
  }
  return {
    vod_id: String(pick('vod_id', 'id', 'vodId') ?? ''),
    vod_name: String(pick('vod_name', 'name', 'title', 'vodName') ?? ''),
    vod_pic: String(pick('vod_pic', 'pic', 'cover', 'img', 'vodPic') ?? ''),
    vod_pic_slide: String(pick('vod_pic_slide', 'picSlide') ?? ''),
    vod_pic_thumb: String(pick('vod_pic_thumb', 'picThumb') ?? ''),
    vod_remarks: String(pick('vod_remarks', 'remarks', 'note', 'remark') ?? ''),
    vod_year: String(pick('vod_year', 'year') ?? ''),
    vod_area: String(pick('vod_area', 'area') ?? ''),
    vod_lang: String(pick('vod_lang', 'lang') ?? ''),
    vod_actor: String(pick('vod_actor', 'actor') ?? ''),
    vod_director: String(pick('vod_director', 'director') ?? ''),
    vod_content: String(pick('vod_content', 'content', 'desc') ?? ''),
    vod_score: String(pick('vod_score', 'score') ?? ''),
    type_name: String(pick('type_name', 'typeName') ?? ''),
    vod_class: String(pick('vod_class', 'classes', 'class') ?? ''),
    vod_play_from: String(pick('vod_play_from', 'playFrom') ?? ''),
    vod_play_url: String(pick('vod_play_url', 'playUrl') ?? '')
  }
}

function normalizeList(data: unknown, site: Site): Vod[] {
  const d = data as { list?: unknown; data?: unknown } | unknown[] | null
  const arr = Array.isArray(d) ? d : Array.isArray(d?.list) ? d.list : Array.isArray(d?.data) ? d.data : []
  const out: Vod[] = []
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue
    const raw = rawItemToRawVod(item as Record<string, unknown>)
    if (!raw.vod_name || !raw.vod_id) continue
    const v = toVod(raw, site.id, site.name)
    if (v.pic) v.pic = normalizePicUrl(v.pic) || v.pic
    out.push(v)
  }
  return out
}

function normalizeClasses(data: unknown): { id: string; pid: string; name: string }[] {
  const d = data as { class?: unknown; classes?: unknown } | null
  const arr = Array.isArray(d) ? d : Array.isArray(d?.class) ? d.class : Array.isArray(d?.classes) ? d.classes : []
  const out: { id: string; pid: string; name: string }[] = []
  for (const c of arr) {
    if (!c || typeof c !== 'object') continue
    const o = c as Record<string, unknown>
    const id = String(o.type_id ?? o.id ?? '').trim()
    const name = String(o.type_name ?? o.name ?? '').trim()
    if (id && name) out.push({ id, pid: String(o.type_pid ?? '0'), name })
  }
  return out
}

function looksPlayableUrl(u: string): boolean {
  return DIRECT_URL.test(u) || /^(?:magnet|ed2k|thunder|ftp):/i.test(u)
}

function episodeUrl(siteId: string, flag: string, rawUrl: string): string {
  const url = rawUrl.trim()
  if (looksPlayableUrl(url)) {
    if (url.startsWith('//')) return `https:${url}`
    return url
  }
  return `mxplay://play?site=${encodeURIComponent(siteId)}&flag=${encodeURIComponent(flag)}&id=${encodeURIComponent(url)}`
}

function linesFromRaw(raw: Record<string, unknown>, siteId: string): PlayLine[] {
  const from = String(raw.vod_play_from ?? raw.playFrom ?? '')
  const playUrl = String(raw.vod_play_url ?? raw.playUrl ?? '')
  const lines = parsePlayUrl(from, playUrl)
  return lines.map((line) => ({
    name: line.name,
    episodes: line.episodes.map((ep: Episode) => ({
      name: ep.name,
      url: episodeUrl(siteId, line.name, ep.url)
    }))
  }))
}

function normalizeDetail(data: unknown, site: Site): VodDetail | null {
  const d = data as { list?: unknown } | unknown[] | null
  const first = Array.isArray(d) ? d[0] : Array.isArray(d?.list) ? d.list[0] : null
  if (!first || typeof first !== 'object') return null
  const rawObj = first as Record<string, unknown>
  const raw = rawItemToRawVod(rawObj)
  if (!raw.vod_name) raw.vod_name = String(rawObj.name ?? '')
  if (!raw.vod_id) raw.vod_id = String(rawObj.id ?? '')
  const base = toVod(raw, site.id, site.name)
  if (base.pic) base.pic = normalizePicUrl(base.pic) || base.pic
  return { ...base, lines: linesFromRaw(rawObj, site.id) }
}

/* ------------------------------------------------------------- 对外接口 */

export async function runtimeClasses(site: Site): Promise<{ id: string; pid: string; name: string }[]> {
  if (site.kind === 'catpaw') {
    const { id, path } = parseCatPawApi(site.api)
    const base = await catPawBaseUrl(id)
    const data = await localJson(`${base}${path}/home`, { filter: false }, 15000)
    return normalizeClasses(data)
  }
  const data = await callJs(site, 'home', { filter: false })
  return normalizeClasses(data)
}

export async function runtimeList(site: Site, pg: number, typeId?: string, timeout = 15000): Promise<Vod[]> {
  if (site.kind === 'catpaw') {
    const { id, path } = parseCatPawApi(site.api)
    const base = await catPawBaseUrl(id)
    const data = typeId
      ? await localJson(`${base}${path}/category`, { id: typeId, page: pg, filter: false }, timeout)
      : await localJson(`${base}${path}/home`, { filter: false }, timeout)
    return normalizeList(data, site)
  }
  const data = typeId
    ? await callJs(site, 'category', { tid: typeId, pg, filter: false, extend: '' })
    : await callJs(site, 'home', { filter: false })
  return normalizeList(data, site)
}

export async function runtimeSearch(site: Site, wd: string, timeout = 12000): Promise<Vod[]> {
  if (site.kind === 'catpaw') {
    const { id, path } = parseCatPawApi(site.api)
    const base = await catPawBaseUrl(id)
    const data = await localJson(`${base}${path}/search`, { wd, page: 1, quick: true }, timeout)
    return normalizeList(data, site)
  }
  const data = await callJs(site, 'search', { wd, quick: true, pg: 1 })
  return normalizeList(data, site)
}

export async function runtimeDetail(site: Site, vodId: string): Promise<VodDetail | null> {
  if (site.kind === 'catpaw') {
    const { id, path } = parseCatPawApi(site.api)
    const base = await catPawBaseUrl(id)
    const data = await localJson(`${base}${path}/detail`, { id: vodId }, 15000)
    return normalizeDetail(data, site)
  }
  const data = await callJs(site, 'detail', { id: vodId })
  return normalizeDetail(data, site)
}

export async function runtimePlay(site: Site, flag: string, id: string): Promise<string> {
  let data: unknown
  if (site.kind === 'catpaw') {
    const parsed = parseCatPawApi(site.api)
    const base = await catPawBaseUrl(parsed.id)
    data = await localJson(
      `${base}${parsed.path}/play`,
      { id, flag: /^\d+$/.test(flag) ? Number(flag) : flag },
      15000
    )
  } else {
    data = await callJs(site, 'play', { flag, id, flags: [] })
  }
  const d = data as { url?: string; data?: string } | string | null
  const url = typeof d === 'string' ? d : d?.url || d?.data || ''
  if (!url) throw new Error('片源没有返回播放地址')
  return url
}