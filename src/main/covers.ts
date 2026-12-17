import { app, nativeImage, net, protocol, session } from 'electron'
import { createHash } from 'node:crypto'
import * as http from 'node:http'
import * as https from 'node:https'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dataDir } from './store'
import { smartLookup } from './net'

/**
 * 封面走自己的协议 smximg://，先把图落到 data\covers，命中就直接给本地文件。
 * 站点图床经常不返回缓存头、还会换 CDN 地址，靠 Chromium 自带缓存在重启后基本白给，
 * 所以这里做一层磁盘缓存：同一张图一辈子只下一次。
 */
const SCHEME = 'smximg'

const MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/bmp': 'bmp'
}
const EXTS = ['jpg', 'png', 'webp', 'gif', 'avif', 'bmp']
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MAX_FILES = 4000
/**
 * 同时下载上限 + 每个域名最多 18 条长连接：
 * 采集站的封面基本都挤在同一个图床域名上，Electron/Chromium 的网络栈对同域名
 * 只开 6 条 HTTP/1.1 连接，30 张图会排队成 5 批；这里直接换 Node http(s).Agent，
 * 和 Marco Movie 的 Dart HttpClient（maxConnectionsPerHost=18）对齐，图床不再排队。
 */
const MAX_DL = 36
const MAX_PER_HOST = 18
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: MAX_PER_HOST, maxFreeSockets: MAX_PER_HOST, timeout: 30_000 })
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: MAX_PER_HOST, maxFreeSockets: MAX_PER_HOST, timeout: 30_000 })

const coverLookup = smartLookup
/** 网格卡片缩略图：长边 420 宽，手机上解码快、占内存少 */
const THUMB_W = 420
const THUMB_Q = 74
/** 缓存命中时不用每次都 utimes，隔一小时再摸一次就够了 */
const TOUCH_GAP = 3600_000
/** 单次尝试的空闲超时：图床挂住 4 秒就换路，别再让封面干等 12 秒（Marco 是 3.4 秒） */
const DL_TIMEOUT = 4000
/** 软失败（超时/抖动）锁多久：短一点，切回分类就能立刻重试，不至于一直缺图 */
const SOFT_FAIL_TTL = 2_000

let running = 0
const fgWaiters: (() => void)[] = []
const bgWaiters: (() => void)[] = []

/**
 * 前台（页面里真正要显示的封面）优先于后台预取；
 * 同一优先级里严格 FIFO，保证按页面从前往后的顺序拿下载名额。
 */
async function takeSlot(low = false): Promise<void> {
  if (running >= MAX_DL) {
    await new Promise<void>((resolve) => (low ? bgWaiters : fgWaiters).push(resolve))
  }
  running++
}

function freeSlot(): void {
  running--
  const next = fgWaiters.shift() ?? bgWaiters.shift()
  if (next) next()
}

/**
 * 前台封面并发闸门：页面卡片是按 DOM 顺序（也就是从上到下、从左到右）来要图的，
 * 这里一次只放 6 张（正好一屏一行），前面的先下完再轮到后面的，
 * 避免几十张图同时挤进图床、后排图反而先回来把前排顶成空白。
 */
const FG_MAX = 6
let fgRunning = 0
const fgSlotWaiters: (() => void)[] = []

async function takeFgSlot(): Promise<void> {
  if (fgRunning >= FG_MAX) await new Promise<void>((resolve) => fgSlotWaiters.push(resolve))
  fgRunning++
}

function freeFgSlot(): void {
  fgRunning--
  const next = fgSlotWaiters.shift()
  if (next) next()
  else pumpPrefetch()
}

/** 单域名并发闸门：超时从真正开始连图床时才算，排队等连接的时间不计入超时 */
const hostRunning = new Map<string, number>()
const hostWaiters = new Map<string, (() => void)[]>()

async function takeHostSlot(host: string): Promise<void> {
  const cur = hostRunning.get(host) ?? 0
  if (cur >= MAX_PER_HOST) {
    await new Promise<void>((resolve) => {
      const q = hostWaiters.get(host) ?? []
      q.push(resolve)
      hostWaiters.set(host, q)
    })
  }
  hostRunning.set(host, (hostRunning.get(host) ?? 0) + 1)
}

function freeHostSlot(host: string): void {
  const n = (hostRunning.get(host) ?? 1) - 1
  if (n <= 0) hostRunning.delete(host)
  else hostRunning.set(host, n)
  const q = hostWaiters.get(host)
  if (q && q.length) {
    const next = q.shift() as () => void
    if (q.length) hostWaiters.set(host, q)
    else hostWaiters.delete(host)
    next()
  }
}

type Fetched =
  | { ok: true; buf: Buffer; type: string }
  /** hard=图床明确拒绝（4xx），soft=超时/网络抖动，过一会儿还值得再试 */
  | { ok: false; hard: boolean }

let cacheRoot = ''
function cacheDir(): string {
  if (!cacheRoot) {
    cacheRoot = join(dataDir(), 'covers')
    mkdirSync(cacheRoot, { recursive: true })
  }
  return cacheRoot
}

function hashOf(target: string): string {
  return createHash('sha1').update(target).digest('hex')
}

function cachedPath(remote: string): string | null {
  const base = join(cacheDir(), hashOf(remote))
  for (const ext of EXTS) {
    const file = `${base}.${ext}`
    if (existsSync(file)) return file
  }
  return null
}

/** 第二级磁盘缓存：网格用的小图（<hash>.t.jpg），命中最快 */
function thumbCachedPath(remote: string): string | null {
  const base = join(cacheDir(), `${hashOf(remote)}.t`)
  for (const ext of EXTS) {
    const file = `${base}.${ext}`
    if (existsSync(file)) return file
  }
  return null
}

function thumbKey(remote: string): string {
  return `${remote}#t`
}

/** 从原图压出一张 420 宽 JPEG 缩略图；原图很小就直接用原图 */
function makeThumb(buf: Buffer, type: string): { buf: Buffer; type: string } | null {
  try {
    const img = nativeImage.createFromBuffer(buf)
    if (img.isEmpty()) return null
    const { width, height } = img.getSize()
    if (!width || !height) return null
    if (width <= THUMB_W && buf.byteLength < 180 * 1024) return { buf, type: type || 'image/jpeg' }
    const resized = width > THUMB_W ? img.resize({ width: THUMB_W, quality: 'good' }) : img
    const jpeg = resized.toJPEG(THUMB_Q)
    if (!jpeg || !jpeg.byteLength) return null
    return { buf: jpeg, type: 'image/jpeg' }
  } catch {
    return null
  }
}

/** 类型缺失或不认识时按文件头嗅探，避免图床不返 content-type 导致永远写不进磁盘 */
function sniffType(buf: Buffer, type: string): string {
  const t = (type || '').toLowerCase()
  if (MIME[t]) return t
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP')
    return 'image/webp'
  if (buf.length >= 6 && buf.toString('ascii', 0, 3) === 'GIF') return 'image/gif'
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp'
  return 'image/jpeg'
}

/** 缩略图生成排队，避免一次几十张同时解码把主进程卡住 */
let thumbChain: Promise<void> = Promise.resolve()
function queueThumb(remote: string, buf: Buffer, type: string): void {
  thumbChain = thumbChain.then(async () => {
    try {
      if (thumbCachedPath(remote)) return
      const real = sniffType(buf, type)
      const th = makeThumb(buf, real)
      if (!th) return
      const ext = MIME[th.type] ?? 'jpg'
      await writeFile(join(cacheDir(), `${hashOf(remote)}.t.${ext}`), th.buf)
    } catch {
      /* ignore */
    }
  })
}

/**
 * 内置封面池：打包时把漫威 / DC 的海报一起带走（约 3.6MB，130 张）。
 * 这两个分类的片子基本不变，图床却经常挂（采集站换 CDN、开防盗链），
 * 所以先认内置的那份——进分类零网络、零灰块，也不占用户磁盘。
 */
function bundledDirs(): string[] {
  const out: string[] = []
  if (process.resourcesPath) out.push(join(process.resourcesPath, 'ipcovers'))
  // 开发态：build/ipcovers 就在仓库里
  out.push(join(app.getAppPath(), 'build', 'ipcovers'))
  return out
}

function bundledPath(remote: string): string | null {
  const base = hashOf(remote)
  for (const dir of bundledDirs()) {
    for (const ext of EXTS) {
      const file = join(dir, `${base}.${ext}`)
      if (existsSync(file)) return file
    }
  }
  return null
}

/** 缓存太多会吃盘，超过上限按最旧的清掉一半 */
function prune(): void {
  try {
    const keep = pinned()
    const files = readdirSync(cacheDir()).map((name) => {
      const full = join(cacheDir(), name)
      let at = 0
      try {
        at = statSync(full).mtimeMs
      } catch {
        /* ignore */
      }
      return { full, name, at }
    })
    if (files.length <= MAX_FILES) return
    files.sort((a, b) => a.at - b.at)
    let budget = files.length - MAX_FILES
    for (const f of files) {
      if (budget <= 0) break
      // 漫威 / DC 的海报钉住：片子基本不变，删了下次还得重下
      if (keep.has(f.name.replace(/\.[^.]+$/, ''))) continue
      try {
        unlinkSync(f.full)
        budget--
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}

/**
 * 哪些封面不能删：漫威 / DC 分类池里的海报。
 * 这些片子一年也变不了几张，留着就是永久本地缓存，再进分类零网络。
 */
function pinned(): Set<string> {
  const out = new Set<string>()
  try {
    const raw = readFileSync(join(dataDir(), 'ip-cache.json'), 'utf8')
    const db = JSON.parse(raw) as Record<string, { items?: { pic?: string }[] }>
    for (const pool of Object.values(db ?? {})) {
      for (const v of pool?.items ?? []) {
        const pic = String(v?.pic ?? '')
        if (/^https?:\/\//i.test(pic)) out.add(hashOf(pic))
      }
    }
  } catch {
    /* 还没扫过 IP 分类就没有 pin */
  }
  return out
}

function imageResponse(body: Buffer, type: string): Response {
  const bytes = new Uint8Array(body.byteLength)
  bytes.set(body)
  return new Response(bytes, {
    status: 200,
    headers: { 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable' }
  })
}

/** 失败一律不缓存，否则切回分类还会拿到同一个 404，看着就像封面「丢了」 */
function missResponse(reason: string): Response {
  return new Response(reason, {
    status: 404,
    headers: { 'cache-control': 'no-store' }
  })
}

/**
 * 同一张图正在下的时候别重复下。
 * 切分类瞬间几十张新图一起进来，同一片可能出现在多处（跨分类、跨站点），
 * 之前是各自排队各自下，队列一长就超时，一批图集体变黑。
 * 现在 map 里存的是「这张图下完后的完整结果」，第一个请求走流式（见 streamOrWait），
 * 同一时刻撞上来的请求就等它下完直接拿内存里的整图。
 */
const inflight = new Map<string, Promise<Fetched | null>>()

/**
 * 封面字节的内存 LRU（和 Marco 那套思路一致：最近看过的图直接从内存回，
 * 不碰磁盘也不等主进程同步 IO）。切分类、来回翻页时封面秒出靠的就是这一层。
 */
const MEM_LIMIT = 144 * 1024 * 1024
const memCache = new Map<string, { buf: Buffer; type: string }>()
let memBytes = 0

function memGet(key: string): { buf: Buffer; type: string } | undefined {
  const hit = memCache.get(key)
  if (!hit) return undefined
  // 摸到队尾 = 最近用过
  memCache.delete(key)
  memCache.set(key, hit)
  return hit
}

function memPut(key: string, buf: Buffer, type: string): void {
  if (buf.byteLength > 12 * 1024 * 1024) return
  const old = memCache.get(key)
  if (old) {
    memBytes -= old.buf.byteLength
    memCache.delete(key)
  }
  memCache.set(key, { buf, type })
  memBytes += buf.byteLength
  while (memBytes > MEM_LIMIT && memCache.size > 1) {
    const first = memCache.keys().next().value as string | undefined
    if (first === undefined) break
    const drop = memCache.get(first)
    memCache.delete(first)
    memBytes -= drop?.buf.byteLength ?? 0
  }
}

interface CoverReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>
  cancel(): Promise<void>
}

type StreamOpen =
  | {
      ok: true
      type: string
      reader: CoverReader
      first: Uint8Array
      ctl: AbortController
      timer: NodeJS.Timeout
    }
  | { ok: false; hard: boolean }

/** 当前系统代理是否会接管这个地址；DIRECT 时继续走 Node 18 并发快路径 */
async function usesSystemProxy(remote: string): Promise<boolean> {
  try {
    const rule = await session.defaultSession.resolveProxy(remote)
    const first = String(rule ?? '').split(';')[0].trim()
    return !!first && !/^DIRECT$/i.test(first)
  } catch {
    return false
  }
}

/**
 * 走 Electron 网络栈的封面流：系统代理 / PAC 开启时使用。
 * Chromium 会自动按系统代理去解析并连接图床，避免 Node 直连时 DNS 失败整屏没图。
 */
async function openProxiedStream(remote: string, referer: string | null): Promise<StreamOpen> {
  const ctl = new AbortController()
  let timer: NodeJS.Timeout | null = null
  const arm = (): void => {
    if (timer) {
      timer.refresh()
      return
    }
    timer = setTimeout(() => {
      try {
        ctl.abort()
      } catch {
        /* ignore */
      }
    }, DL_TIMEOUT)
  }
  const clear = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  arm()
  const headers: Record<string, string> = {
    'User-Agent': UA,
    accept: 'image/avif,image/webp,image/apng,image/png,image/*,*/*;q=0.8'
  }
  if (referer) headers['Referer'] = referer
  try {
    const res = await net.fetch(remote, {
      method: 'GET',
      headers,
      signal: ctl.signal,
      redirect: 'follow'
    })
    if (!res.ok) {
      clear()
      try {
        ctl.abort()
      } catch {
        /* ignore */
      }
      return { ok: false, hard: res.status === 404 || res.status === 410 }
    }
    const type = String(res.headers.get('content-type') ?? '')
      .split(';')[0]
      .trim()
      .toLowerCase()
    const stream = res.body
    if (!stream) {
      clear()
      ctl.abort()
      return { ok: false, hard: true }
    }
    const src = stream.getReader()
    const firstRes = await src.read()
    if (firstRes.done || !firstRes.value || !firstRes.value.byteLength) {
      clear()
      ctl.abort()
      return { ok: false, hard: true }
    }
    const first = new Uint8Array(firstRes.value)
    let ended = false
    const reader: CoverReader = {
      async read() {
        if (ended) return { done: true }
        try {
          const r = await src.read()
          if (r.done) {
            ended = true
            return { done: true }
          }
          arm()
          return { done: false, value: new Uint8Array(r.value) }
        } catch (e) {
          ended = true
          throw e
        }
      },
      async cancel() {
        ended = true
        try {
          await src.cancel()
        } catch {
          /* ignore */
        }
        try {
          ctl.abort()
        } catch {
          /* ignore */
        }
      }
    }
    return { ok: true, type, reader, first, ctl, timer: timer as unknown as NodeJS.Timeout }
  } catch {
    clear()
    try {
      ctl.abort()
    } catch {
      /* ignore */
    }
    return { ok: false, hard: false }
  }
}

/**
 * 打开一条远程图片流，只等到「第一块字节」就返回。
 * 直连时用 Node 自己的 http/https 长连接池下载：同域名可同时开 18 条连接（Chromium net.fetch 只有 6 条），
 * 边下边回，浏览器拿到前几 KB 就能开始解码、逐行出图；每一块之间空闲超过 DL_TIMEOUT 就掐掉换路。
 * 系统代理开启时改走 net.fetch，避免 Node 直连解析不了图床域名导致封面全空。
 */
async function openStream(remote: string, referer: string | null): Promise<StreamOpen> {
  if (await usesSystemProxy(remote)) return openProxiedStream(remote, referer)
  const ctl = new AbortController()
  let timer: NodeJS.Timeout | null = null
  const arm = (): void => {
    if (timer) {
      timer.refresh()
      return
    }
    timer = setTimeout(() => {
      try {
        ctl.abort()
      } catch {
        /* ignore */
      }
    }, DL_TIMEOUT)
  }
  arm()
  const clear = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  const headers: Record<string, string> = {
    'user-agent': UA,
    accept: 'image/avif,image/webp,image/apng,image/png,image/*,*/*;q=0.8',
    'accept-encoding': 'identity'
  }
  if (referer) headers['referer'] = referer
  try {
    let target = remote
    let res: http.IncomingMessage | null = null
    for (let hop = 0; hop <= 5; hop++) {
      const u = new URL(target)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        clear()
        ctl.abort()
        return { ok: false, hard: true }
      }
      const isHttps = u.protocol === 'https:'
      const got = await new Promise<http.IncomingMessage | null>((resolve) => {
        let done = false
        const finish = (v: http.IncomingMessage | null): void => {
          if (done) return
          done = true
          ctl.signal.removeEventListener('abort', onAbort)
          resolve(v)
        }
        const req = (isHttps ? https : http).request(
          u,
          { method: 'GET', headers, agent: isHttps ? httpsAgent : httpAgent, lookup: coverLookup },
          (r) => finish(r)
        )
        const onAbort = (): void => {
          try {
            req.destroy()
          } catch {
            /* ignore */
          }
          finish(null)
        }
        req.on('error', () => finish(null))
        if (ctl.signal.aborted) {
          onAbort()
          return
        }
        ctl.signal.addEventListener('abort', onAbort, { once: true })
        req.end()
      })
      if (!got) {
        clear()
        ctl.abort()
        return { ok: false, hard: false }
      }
      const st = got.statusCode ?? 0
      if (st >= 300 && st < 400 && got.headers.location) {
        got.resume()
        target = new URL(String(got.headers.location), u).toString()
        continue
      }
      if (st < 200 || st >= 300) {
        got.resume()
        clear()
        ctl.abort()
        // 只有明确的「图没了」（404/410）才锁一天；429/403/408 多是瞬时限流或防盗链抖动
        return { ok: false, hard: st === 404 || st === 410 }
      }
      res = got
      break
    }
    if (!res) {
      clear()
      ctl.abort()
      return { ok: false, hard: false }
    }
    const alive = res
    const onResAbort = (): void => {
      try {
        alive.destroy()
      } catch {
        /* ignore */
      }
    }
    ctl.signal.addEventListener('abort', onResAbort, { once: true })
    const type = String(res.headers['content-type'] ?? '')
      .split(';')[0]
      .trim()
      .toLowerCase()
    const it = res[Symbol.asyncIterator]() as AsyncIterator<Buffer>
    const firstRes = await it.next()
    if (firstRes.done || !firstRes.value || !firstRes.value.byteLength) {
      clear()
      ctl.abort()
      return { ok: false, hard: true }
    }
    const first = new Uint8Array(firstRes.value)
    let ended = false
    const reader: CoverReader = {
      async read() {
        if (ended) return { done: true }
        try {
          const r = await it.next()
          if (r.done) {
            ended = true
            return { done: true }
          }
          arm()
          return { done: false, value: new Uint8Array(r.value) }
        } catch (e) {
          ended = true
          throw e
        }
      },
      async cancel() {
        ended = true
        try {
          alive.destroy()
        } catch {
          /* ignore */
        }
        try {
          ctl.abort()
        } catch {
          /* ignore */
        }
      }
    }
    return { ok: true, type, reader, first, ctl, timer: timer as unknown as NodeJS.Timeout }
  } catch {
    clear()
    ctl.abort()
    return { ok: false, hard: false }
  }
}

export type CoverStream =
  | { ok: true; stream: ReadableStream<Uint8Array>; type: string }
  | { ok: false; hard: boolean }

/**
 * 一张图只下一条流：第一个请求拿流式响应，同一时刻重复请求的其它封面
 * 就等这条下完直接拿内存里的整张图（还是走本地缓存，不重复劳烦图床）。
 */
async function streamOrWait(remote: string, referer: string, low = false): Promise<Fetched | CoverStream> {
  const running = inflight.get(remote)
  if (running) return (await running) ?? { ok: false, hard: false }

  let resolveDone!: (v: Fetched) => void
  const done = new Promise<Fetched>((r) => {
    resolveDone = r
  })
  inflight.set(remote, done)

  const tries: (string | null)[] = [referer || null]
  try {
    const origin = new URL(remote).origin
    if (origin !== referer) tries.push(origin)
  } catch {
    /* ignore */
  }

  let host = ''
  try {
    host = new URL(remote).host.toLowerCase()
  } catch {
    /* ignore */
  }

  if (!low) await takeFgSlot()
  await takeSlot(low)
  let freed = false
  let hostHeld = false
  const release = (): void => {
    if (freed) return
    freed = true
    if (hostHeld) {
      hostHeld = false
      freeHostSlot(host)
    }
    freeSlot()
    if (!low) freeFgSlot()
    inflight.delete(remote)
  }

  let lastHard = false
  for (const ref of tries) {
    const t0 = Date.now()
    await takeHostSlot(host)
    hostHeld = true
    const started = await openStream(remote, ref)
    if (!started.ok) {
      hostHeld = false
      freeHostSlot(host)
      lastHard = started.hard
      // 硬拒（4xx）不再换 referer；快超时的也别继续拖，直接认输
      if (started.hard || Date.now() - t0 > 3000) break
      continue
    }
    const { reader, first, type, ctl, timer } = started
    const chunks: Uint8Array[] = [first]
    let settled = false
    const finish = (ok: boolean, hard = false): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      release()
      if (ok) {
        const buf = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)))
        const real = sniffType(buf, type)
        const ext = MIME[real]
        if (ext) {
          writeFile(`${join(cacheDir(), hashOf(remote))}.${ext}`, buf).catch(() => {})
        }
        memPut(remote, buf, real)
        queueThumb(remote, buf, real)
        resolveDone({ ok: true, buf, type: real })
      } else {
        try {
          writeFileSync(join(cacheDir(), `${hashOf(remote)}.fail`), `${Date.now()} ${hard ? 'hard' : 'soft'}`)
        } catch {
          /* ignore */
        }
        resolveDone({ ok: false, hard })
      }
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(first)
      },
      async pull(controller) {
        try {
          const r = await reader.read()
          if (r.done) {
            finish(true)
            controller.close()
            return
          }
          if (r.value && r.value.byteLength) {
            chunks.push(r.value)
            controller.enqueue(r.value)
          }
        } catch (e) {
          try {
            ctl.abort()
          } catch {
            /* ignore */
          }
          finish(false, false)
          controller.error(e)
        }
      },
      cancel() {
        try {
          ctl.abort()
        } catch {
          /* ignore */
        }
        finish(false, false)
      }
    })
    return { ok: true, stream, type }
  }

  release()
  const out: Fetched = { ok: false, hard: lastHard }
  resolveDone(out)
  return out
}

export function registerImageScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, bypassCSP: true, stream: true }
    }
  ])
}

/** 后台封面预取：先落内存 + 磁盘缓存，切到直播等别的页面也不断流 */
const pfQueue: { remote: string; referer: string }[] = [];
const pfSeen = new Set<string>();
let pfRunning = 0;
const PF_WORKERS = 4;

export function prefetchCovers(list: string[]): void {
  for (const raw of list ?? []) {
    const remote = String(raw ?? '').trim();
    if (!/^https?:\/\//i.test(remote)) continue;
    if (pfSeen.has(remote)) continue;
    pfSeen.add(remote);
    pfQueue.push({ remote, referer: '' });
  }
  pumpPrefetch();
}

/** 页面正在等前台封面时先别再新开后台预取，把图床连接让给当前屏幕 */
function pumpPrefetch(): void {
  if (fgRunning > 0 || fgSlotWaiters.length > 0) return
  while (pfRunning < PF_WORKERS && pfQueue.length) {
    const job = pfQueue.shift() as { remote: string; referer: string };
    pfRunning++;
    void (async () => {
      try {
        if (memGet(job.remote) || cachedPath(job.remote) || bundledPath(job.remote)) return;
        const got = await streamOrWait(job.remote, job.referer, true);
        if (got && got.ok && 'stream' in got) {
          const reader = got.stream.getReader();
          while (true) {
            const r = await reader.read();
            if (r.done) break;
          }
        }
      } catch {
        /* 预取失败不记失败记号，等页面真正需要时再试 */
      } finally {
        pfRunning--;
        pfSeen.delete(job.remote);
        pumpPrefetch();
      }
    })();
  }
}

export function installImageCache(): void {
  protocol.handle(SCHEME, async (req) => {
    let remote = '';
    let referer = '';
    let retry = 0;
    let small = false;
    try {
      const url = new URL(req.url);
      remote = url.searchParams.get('u') ?? '';
      referer = url.searchParams.get('r') ?? '';
      // 页面重试时挂的 rt=N：跳过失败记号，真的再向图床要一次
      retry = Number(url.searchParams.get('rt') ?? 0) || 0;
      // s=1：网格卡片用小图（读缩略图这一级缓存）
      small = url.searchParams.get('s') === '1';
    } catch {
      return new Response('bad url', { status: 400 });
    }
    if (!/^https?:\/\//i.test(remote)) return new Response('bad target', { status: 400 });

    // 一级：内存 LRU（缩略图 / 原图分别存）
    if (small) {
      const tm = memGet(thumbKey(remote));
      if (tm) return imageResponse(tm.buf, tm.type);
    } else {
      const mem = memGet(remote);
      if (mem) return imageResponse(mem.buf, mem.type);
    }

    // 二级：磁盘缩略图（网格最快的一级）
    if (small) {
      const tp = thumbCachedPath(remote);
      if (tp) {
        try {
          const body = await readFile(tp);
          const ext = tp.slice(tp.lastIndexOf('.') + 1);
          const type = Object.keys(MIME).find((k) => MIME[k] === ext) ?? 'image/jpeg';
          memPut(thumbKey(remote), body, type);
          return imageResponse(body, type);
        } catch {
          /* 读坏了就往下走 */
        }
      }
    }

    // 三级：磁盘原图
    const hit = cachedPath(remote);
    if (hit) {
      try {
        const ext = hit.slice(hit.lastIndexOf('.') + 1);
        const type = Object.keys(MIME).find((k) => MIME[k] === ext) ?? 'image/jpeg';
        const body = await readFile(hit);
        memPut(remote, body, type);
        try {
          if (Date.now() - statSync(hit).mtimeMs > TOUCH_GAP) {
            const now = new Date();
            utimesSync(hit, now, now);
          }
        } catch {
          /* ignore */
        }
        if (small) {
          const th = makeThumb(body, type) ?? { buf: body, type };
          try {
            writeFile(join(cacheDir(), `${hashOf(remote)}.t.${MIME[th.type] ?? 'jpg'}`), th.buf).catch(() => {});
          } catch {
            /* ignore */
          }
          memPut(thumbKey(remote), th.buf, th.type);
          return imageResponse(th.buf, th.type);
        }
        return imageResponse(body, type);
      } catch {
        /* 读坏了就重新下 */
      }
    }

    // 内存里只有原图（磁盘还在写）：小图请求现场压一张
    if (small) {
      const memFull = memGet(remote);
      if (memFull) {
        const th = makeThumb(memFull.buf, memFull.type) ?? memFull;
        memPut(thumbKey(remote), th.buf, th.type);
        return imageResponse(th.buf, th.type);
      }
    }

    // 四级：内置封面池（不需要网络）
    const baked = bundledPath(remote);
    if (baked) {
      try {
        const body = readFileSync(baked);
        const ext = baked.slice(baked.lastIndexOf('.') + 1);
        const type = Object.keys(MIME).find((k) => MIME[k] === ext) ?? 'image/jpeg';
        try {
          writeFileSync(`${join(cacheDir(), hashOf(remote))}.${ext}`, body);
        } catch {
          /* ignore */
        }
        memPut(remote, body, type);
        if (small) {
          const th = makeThumb(body, type) ?? { buf: body, type };
          try {
            writeFileSync(join(cacheDir(), `${hashOf(remote)}.t.${MIME[th.type] ?? 'jpg'}`), th.buf);
          } catch {
            /* ignore */
          }
          memPut(thumbKey(remote), th.buf, th.type);
          return imageResponse(th.buf, th.type);
        }
        return imageResponse(body, type);
      } catch {
        /* 读坏了就当没有，继续走网络 */
      }
    }

    // 刚确认挂掉的图先别再等它（死图床会把请求拖到超时）
    const failMark = join(cacheDir(), `${hashOf(remote)}.fail`);
    try {
      if (retry <= 0 && existsSync(failMark)) {
        const info = readFileSync(failMark, 'utf8');
        const hard = info.includes('hard');
        const ttl = hard ? 86400_000 : SOFT_FAIL_TTL;
        if (Date.now() - statSync(failMark).mtimeMs < ttl) {
          return missResponse('cached miss');
        }
      }
    } catch {
      /* ignore */
    }

    // 五级：网络流式回填（边下边回，浏览器拿到第一批字节就开始解码出图）
    const got = await streamOrWait(remote, referer);
    if (got && got.ok) {
      if ('stream' in got) {
        const type = got.type.startsWith('image/') ? got.type : 'image/jpeg';
        return new Response(got.stream, {
          status: 200,
          headers: { 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable' }
        });
      }
      const { buf, type } = got;
      const real = sniffType(buf, type);
      const ext = MIME[real];
      if (ext) {
        try {
          writeFileSync(`${join(cacheDir(), hashOf(remote))}.${ext}`, buf);
        } catch {
          /* ignore */
        }
      }
      memPut(remote, buf, real);
      queueThumb(remote, buf, real);
      if (small) {
        const th = makeThumb(buf, real) ?? { buf, type: real };
        memPut(thumbKey(remote), th.buf, th.type);
        return imageResponse(th.buf, th.type);
      }
      return imageResponse(buf, real);
    }

    // 所有尝试都失败：留个记号（硬失败记一天，软失败 2 秒后再给机会）
    const hard = Boolean(got && !got.ok && got.hard);
    try {
      writeFileSync(failMark, `${Date.now()} ${hard ? 'hard' : 'soft'}`);
    } catch {
      /* ignore */
    }
    return missResponse('upstream error');
  });
  prune();
}

/** 设置页「封面缓存」读数：当前缓存了多少张、占多少磁盘 */
export function coverCacheStats(): { files: number; bytes: number } {
  let files = 0
  let bytes = 0
  try {
    for (const name of readdirSync(cacheDir())) {
      try {
        const st = statSync(join(cacheDir(), name))
        if (st.isFile()) {
          files += 1
          bytes += st.size
        }
      } catch {
        /* 文件刚被别的清理删掉，跳过 */
      }
    }
  } catch {
    /* 还没建缓存目录 */
  }
  return { files, bytes }
}

/** 清空封面磁盘缓存和内存缓存；下次进页面会重新下载，用来救「缓存坏了/占盘太多」 */
export function clearCoverCache(): { removed: number; bytes: number } {
  let removed = 0
  let bytes = 0
  try {
    for (const name of readdirSync(cacheDir())) {
      const full = join(cacheDir(), name)
      try {
        const st = statSync(full)
        if (!st.isFile()) continue
        unlinkSync(full)
        removed += 1
        bytes += st.size
      } catch {
        /* 删不掉的跳过，不影响其它 */
      }
    }
  } catch {
    /* ignore */
  }
  memCache.clear()
  memBytes = 0
  pfSeen.clear()
  return { removed, bytes }
}
