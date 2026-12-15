import { app, net, protocol } from 'electron'
import { createHash } from 'node:crypto'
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
 * 同时下载上限：18 个采集站分属不同域名，Chromium 的 6 连接限制是按 host 算的，
 * 所以这里可以放开到 22 条并行；同一 host 仍会被网络栈自己排队，不会把图床打死。
 */
const MAX_DL = 36
/** 缓存命中时不用每次都 utimes，隔一小时再摸一次就够了 */
const TOUCH_GAP = 3600_000
/** 图床有的一点就回，有的一直挂着，慢的要给足时间，不然好图会被误判成死图 */
const DL_TIMEOUT = 12000
/** 软失败（超时/抖动）锁多久：短一点，切回分类就能立刻重试，不至于一直缺图 */
const SOFT_FAIL_TTL = 2_000

let running = 0
const waiters: (() => void)[] = []

async function takeSlot(): Promise<void> {
  if (running >= MAX_DL) await new Promise<void>((resolve) => waiters.push(resolve))
  running++
}

function freeSlot(): void {
  running--
  const next = waiters.shift()
  if (next) next()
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
const MEM_LIMIT = 96 * 1024 * 1024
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

type StreamOpen =
  | {
      ok: true
      type: string
      reader: ReadableStreamDefaultReader<Uint8Array>
      first: Uint8Array
      ctl: AbortController
      timer: NodeJS.Timeout
    }
  | { ok: false; hard: boolean }

/**
 * 打开一条远程图片流，只等到「第一块字节」就返回。
 * 老写法是等整张图下完再回给页面，图床稍微慢一点，封面就要多等一截才出现；
 * 现在边下边回，浏览器拿到前几 KB 就能开始解码、逐行出图。
 */
async function openStream(remote: string, referer: string | null): Promise<StreamOpen> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), DL_TIMEOUT)
  const headers: Record<string, string> = {
    'user-agent': UA,
    accept: 'image/avif,image/webp,image/apng,image/png,image/*,*/*;q=0.8'
  }
  if (referer) headers['referer'] = referer
  try {
    const res = await net.fetch(remote, { headers, signal: ctl.signal })
    if (!res.ok || !res.body) {
      clearTimeout(timer)
      ctl.abort()
      // 只有明确的「图没了」（404/410）才锁一天；429/403/408 多是瞬时限流或防盗链抖动
      return { ok: false, hard: res.status === 404 || res.status === 410 }
    }
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    const reader = res.body.getReader()
    const first = await reader.read()
    if (first.done || !first.value || !first.value.byteLength) {
      clearTimeout(timer)
      ctl.abort()
      return { ok: false, hard: true }
    }
    return { ok: true, type, reader, first: first.value, ctl, timer }
  } catch {
    clearTimeout(timer)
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
async function streamOrWait(remote: string, referer: string): Promise<Fetched | CoverStream> {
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

  await takeSlot()
  let freed = false
  const release = (): void => {
    if (freed) return
    freed = true
    freeSlot()
    inflight.delete(remote)
  }

  let lastHard = false
  for (const ref of tries) {
    const t0 = Date.now()
    const started = await openStream(remote, ref)
    if (!started.ok) {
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
        const ext = MIME[type]
        if (ext) {
          writeFile(`${join(cacheDir(), hashOf(remote))}.${ext}`, buf).catch(() => {})
        }
        memPut(remote, buf, type)
        resolveDone({ ok: true, buf, type })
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

export function installImageCache(): void {
  protocol.handle(SCHEME, async (req) => {
    let remote = ''
    let referer = ''
    let retry = 0
    try {
      const url = new URL(req.url)
      remote = url.searchParams.get('u') ?? ''
      referer = url.searchParams.get('r') ?? ''
      // 页面重试时挂的 rt=N：跳过失败记号，真的再向图床要一次
      retry = Number(url.searchParams.get('rt') ?? 0) || 0
    } catch {
      return new Response('bad url', { status: 400 })
    }
    if (!/^https?:\/\//i.test(remote)) return new Response('bad target', { status: 400 })

    const hit = cachedPath(remote)
    if (hit) {
      const mem = memGet(remote)
      if (mem) return imageResponse(mem.buf, mem.type)
      try {
        const ext = hit.slice(hit.lastIndexOf('.') + 1)
        const type = Object.keys(MIME).find((k) => MIME[k] === ext) ?? 'image/jpeg'
        // 异步读文件，不卡主进程；命中不阻塞其它封面的协议响应
        const body = await readFile(hit)
        memPut(remote, body, type)
        // 摸一下 mtime（一小时一次）：常看的图别因为「最久没访问」被清掉
        try {
          if (Date.now() - statSync(hit).mtimeMs > TOUCH_GAP) {
            const now = new Date()
            utimesSync(hit, now, now)
          }
        } catch {
          /* ignore */
        }
        return imageResponse(body, type)
      } catch {
        /* 读坏了就重新下 */
      }
    }

    // 内置池优先于「刚失败过」的记号：图床挂了但包里带着这张图，照样能显示
    const baked = bundledPath(remote)
    if (baked) {
      try {
        const body = readFileSync(baked)
        const ext = baked.slice(baked.lastIndexOf('.') + 1)
        const type = Object.keys(MIME).find((k) => MIME[k] === ext) ?? 'image/jpeg'
        // 顺手落到用户缓存里，之后就不必每次都读安装目录
        try {
          writeFileSync(`${join(cacheDir(), hashOf(remote))}.${ext}`, body)
        } catch {
          /* 写不进去也照常返回 */
        }
        memPut(remote, body, type)
        return imageResponse(body, type)
      } catch {
        /* 读坏了就当没有，继续走网络 */
      }
    }

    // 刚确认挂掉的图先别再等它（死图床会把请求拖到超时）。
    // 但「挂」分两种：图床明确拒绝（404/403）才值得记一天，
    // 超时/网络抖动往往几秒后就恢复了，只记 8 秒，否则一张图会被误判锁死很久。
    const failMark = join(cacheDir(), `${hashOf(remote)}.fail`)
    try {
      if (retry <= 0 && existsSync(failMark)) {
        const info = readFileSync(failMark, 'utf8')
        const hard = info.includes('hard')
        const ttl = hard ? 86400_000 : SOFT_FAIL_TTL
        if (Date.now() - statSync(failMark).mtimeMs < ttl) {
          return missResponse('cached miss')
        }
      }
    } catch {
      /* ignore */
    }

    const got = await streamOrWait(remote, referer)
    if (got && got.ok) {
      // 流式：边下边回给页面，后台继续攒完整图落盘给下次命中缓存
      if ('stream' in got) {
        const type = got.type.startsWith('image/') ? got.type : 'image/jpeg'
        return new Response(got.stream, {
          status: 200,
          headers: { 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable' }
        })
      }
      const { buf, type } = got
      const ext = MIME[type]
      if (ext) {
        try {
          writeFileSync(`${join(cacheDir(), hashOf(remote))}.${ext}`, buf)
        } catch {
          /* 写不进去也不影响这次显示 */
        }
      }
      const real = type.startsWith('image/') ? type : 'image/jpeg'
      memPut(remote, buf, real)
      return imageResponse(buf, real)
    }

    // 所有尝试都失败：留个记号（硬失败记一天，软失败 8 秒后再给机会）
    const hard = Boolean(got && !got.ok && got.hard)
    try {
      writeFileSync(failMark, `${Date.now()} ${hard ? 'hard' : 'soft'}`)
    } catch {
      /* ignore */
    }
    return missResponse('upstream error')
  })
  prune()
}
