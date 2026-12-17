/**
 * 应用内更新：查 GitHub Release → 下载安装包 → 拉起安装程序。
 * 走 Electron 的 net.fetch，自动跟随系统代理，不用跳浏览器。
 */

import { app, net, session, shell } from 'electron'
import type { BrowserWindow } from 'electron'
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type {
  UpdateInfo,
  UpdateProgress,
  UpdateStatus,
  UpdateDownloadResult,
  ApkInfo,
  ApkBundle,
  ReleaseItem,
  ReleaseList,
  ReleaseRepo
} from '@shared/types'

const REPO = 'sunmanxu/MovieSMX'
const UA = 'MovieSMX-Updater'
const TIMEOUT = 15000
/** 公开发布版本号从 1.0.0 重起，这之前的老 Release（2.x 内部编号）不算更新 */
const LEGACY_TAGS = new Set(['v2.2.0', 'v2.2.1', 'v2.1.0', 'v2.0.0'])

/**
 * GitHub 的 release 下载域名在国内经常直连超时，这里直连失败就自动试本地代理端口。
 * 顺序：环境变量代理 → 常见的 Clash / v2ray 端口。
 */
function proxyCandidates(): string[] {
  const list: string[] = []
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) {
    const v = process.env[k]
    if (v) list.push(v)
  }
  for (const p of ['7890', '7897', '7891', '10809', '1080']) list.push(`http://127.0.0.1:${p}`)
  return list
}

let proxiedSession: Electron.Session | null = null
let proxiedOffAt = 0
/** 开机时代理可能还没起来，别一次探不通就永久放弃 */
const PROXY_RETRY_MS = 3 * 60_000

/**
 * 一个不走系统代理的会话。
 *
 * 机器上装了 Clash 之类的，WinINET 里会有一条 127.0.0.1:7890 —— Electron 默认跟着走，
 * 可那条代理一旦抽风（节点挂掉、规则过期），所有请求都会被 reset，
 * 而直连其实是通的。所以先拿这个「direct」会话试，不行再摸代理。
 */
let directSession: Electron.Session | null = null

async function getDirectSession(): Promise<Electron.Session> {
  if (directSession) return directSession
  const sess = session.fromPartition('moviesmx-direct')
  try {
    await sess.setProxy({ mode: 'direct' })
  } catch {
    /* 设不上就按默认走 */
  }
  directSession = sess
  return sess
}

/** 找到第一个能出网的本地代理，缓存下来 */
async function getProxySession(): Promise<Electron.Session | null> {
  if (proxiedSession) return proxiedSession
  if (proxiedOffAt && Date.now() - proxiedOffAt < PROXY_RETRY_MS) return null
  for (const rule of proxyCandidates()) {
    const sess = session.fromPartition(`moviesmx-update-${encodeURIComponent(rule)}`)
    try {
      await sess.setProxy({ proxyRules: rule })
    } catch {
      continue
    }
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), 6000)
    try {
      /* 探活只看「这个代理能不能出网」，不看状态码：
         api.github.com 被限流时会回 403，以前拿 res.ok 判断，代理就被误判成不通了。 */
      const res = await sess.fetch('https://github.com/robots.txt', {
        signal: ctl.signal,
        headers: { 'User-Agent': UA }
      })
      if (res.status > 0 && res.status < 500) {
        proxiedSession = sess
        return sess
      }
    } catch {
      /* 这个端口不通，试下一个 */
    } finally {
      clearTimeout(t)
    }
  }
  proxiedOffAt = Date.now()
  return null
}

/**
 * 直连取；直连抛错、或者虽然连通但被 GitHub 挡回来（403 限流 / 5xx），
 * 都换代理再取一次。404 表示仓库确实没有 Release，不需要重试。
 */
export async function fetchWithFallback(url: string, init: RequestInit): Promise<Response> {
  let first: Response | null = null
  let firstErr: unknown = null
  try {
    first = await (await getDirectSession()).fetch(url, init)
    if (first.ok || first.status === 404) return first
  } catch (err) {
    firstErr = err
  }
  const sess = await getProxySession()
  if (!sess) {
    if (first) return first
    throw firstErr
  }
  try {
    return await sess.fetch(url, init)
  } catch (err) {
    if (first) return first
    throw err
  }
}

/** 单条线路最多给这么久，超时就掐掉；几条线是并行跑的，总耗时约等于一条 */
const ROUTE_TIMEOUT = 7000

/** Promise.any 的替代：先成功的那个算数，全部失败才 reject */
function firstSuccess<T>(ps: Promise<T>[]): Promise<T> {
  return new Promise((resolve, reject) => {
    let left = ps.length
    let lastErr: unknown = null
    for (const p of ps) {
      p.then(resolve, (err: unknown) => {
        lastErr = err
        if (--left === 0) reject(lastErr)
      })
    }
  })
}

/**
 * 拿一段文本，四条线并行赛跑，谁先成功用谁：
 * ① 直连（独立 direct 会话，绕开系统代理）
 * ② 本机代理
 * ③ gh-proxy 镜像
 * ④ ghproxy.net 镜像
 *
 * 为什么不能一条条试：公司网络里 github.com 直连是黑洞（走满超时才报错），
 * 一条条试会把时间全浪费在等超时上，镜像和 API 兜底根本轮不到。
 */
async function textOf(url: string, signal?: AbortSignal, accept = '*/*'): Promise<string | null> {
  const controllers: AbortController[] = []
  const initOf = (s: AbortSignal): RequestInit => ({
    signal: s,
    headers: { 'User-Agent': UA, Accept: accept }
  })
  const run = async (
    make: (s: AbortSignal) => Promise<Response | null>
  ): Promise<string> => {
    const ctl = new AbortController()
    controllers.push(ctl)
    const timer = setTimeout(() => ctl.abort(), ROUTE_TIMEOUT)
    const outer = (): void => ctl.abort()
    signal?.addEventListener('abort', outer, { once: true })
    try {
      const res = await make(ctl.signal)
      if (!res) throw new Error('这条线路不可用')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.text()
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', outer)
    }
  }
  const routes: Array<(s: AbortSignal) => Promise<Response | null>> = [
    async (s) => (await getDirectSession()).fetch(url, initOf(s)),
    async (s) => {
      const sess = await getProxySession()
      return sess ? sess.fetch(url, initOf(s)) : null
    },
    async (s) => (await getDirectSession()).fetch(`https://gh-proxy.com/${url}`, initOf(s)),
    async (s) => (await getDirectSession()).fetch(`https://ghproxy.net/${url}`, initOf(s))
  ]
  try {
    const text = await firstSuccess(routes.map((route) => run(route)))
    // 赢家拿到了，剩下的掐掉别白占带宽
    for (const c of controllers) c.abort()
    return text
  } catch {
    return null
  }
}

function parts(v: string): number[] {
  return v
    .replace(/^v/i, '')
    .split(/[.\-+]/)
    .map((x) => Number.parseInt(x, 10))
    .map((x) => (Number.isFinite(x) ? x : 0))
}

/** 1.2.3 vs 1.10.0 这种按数字比，别用字符串比 */
export function isNewer(latest: string, current: string): boolean {
  const a = parts(latest)
  const b = parts(current)
  const n = Math.max(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x > y
  }
  return false
}

interface ReleaseAsset {
  name: string
  size: number
  browser_download_url: string
}

interface Release {
  tag_name: string
  name?: string
  body?: string
  published_at?: string
  draft?: boolean
  prerelease?: boolean
  assets?: ReleaseAsset[]
}

export async function checkForUpdate(): Promise<UpdateInfo> {
  const current = app.getVersion()
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), TIMEOUT)
  try {
    const res = await fetchWithFallback(`https://api.github.com/repos/${REPO}/releases/latest`, {
      signal: ctl.signal,
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': UA }
    })
    if (res.status === 404) return { ok: true, current, hasUpdate: false }
    if (!res.ok) {
      const limited = res.status === 403 || res.status === 429
      return {
        ok: false,
        current,
        error: limited
          ? `GitHub 接口限流了（${res.status}），过几分钟再点检查更新`
          : `GitHub 返回 ${res.status}`
      }
    }
    const rel = (await res.json()) as Release
    if (rel.draft || rel.prerelease) return { ok: false, current, error: '最新版本还没正式发布' }
    const latest = rel.tag_name ?? ''
    // 重置版本号之前发的 Release 直接跳过，免得老编号被当成新版本
    if (LEGACY_TAGS.has(latest)) return { ok: true, current, hasUpdate: false }
    const exe = (rel.assets ?? []).find((a) => /\.exe$/i.test(a.name))
    return {
      ok: true,
      current,
      latest,
      hasUpdate: Boolean(latest) && isNewer(latest, current),
      notes: rel.body ?? '',
      publishedAt: rel.published_at,
      size: exe?.size,
      assetName: exe?.name,
      assetUrl: exe?.browser_download_url
    }
  } catch (err) {
    const msg = (err as Error).name === 'AbortError' ? '连接 GitHub 超时' : (err as Error).message
    return { ok: false, current, error: msg }
  } finally {
    clearTimeout(timer)
  }
}

function updateDir(): string {
  const dir = join(app.getPath('temp'), 'MovieSMX-update')
  mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 下载线路。GitHub 的 release 域名在国内直连经常只有几十 KB/s，
 * 不挂代理的人下 100 MB 会等到怀疑人生，所以内置几个反向代理镜像，
 * 哪条快用哪条；都失败再退回本机代理。
 */
const MIRRORS: { name: string; prefix: string }[] = [
  { name: '镜像 gh-proxy', prefix: 'https://gh-proxy.com/' },
  { name: '镜像 ghproxy.net', prefix: 'https://ghproxy.net/' },
  { name: '镜像 ghfast.top', prefix: 'https://ghfast.top/' },
  { name: '镜像 moeyy', prefix: 'https://github.moeyy.xyz/' }
]

interface Line {
  name: string
  url: string
  /** 走本地代理会话 */
  viaProxy: boolean
}

function downloadLines(assetUrl: string): Line[] {
  const lines: Line[] = [{ name: 'GitHub 直连', url: assetUrl, viaProxy: false }]
  for (const m of MIRRORS) lines.push({ name: m.name, url: `${m.prefix}${assetUrl}`, viaProxy: false })
  lines.push({ name: '本地代理', url: assetUrl, viaProxy: true })
  return lines
}

/** 取一次，直连不通才用代理会话 */
async function lineFetch(line: Line, init: RequestInit): Promise<Response> {
  if (!line.viaProxy) return net.fetch(line.url, init)
  const sess = await getProxySession()
  if (!sess) throw new Error('没有可用的本地代理')
  return sess.fetch(line.url, init)
}

function partPathOf(file: string): string {
  return `${file}.part`
}

function isCompleteUpdateFile(file: string, expected?: number): boolean {
  try {
    if (!existsSync(file)) return false
    const min = expected && expected > 0 ? expected : 1024 * 1024
    return statSync(file).size >= min
  } catch {
    return false
  }
}

interface ActiveUpdateJob {
  assetName: string
  ctl: AbortController
  progress: UpdateProgress | null
  promise: Promise<UpdateDownloadResult>
}

let activeUpdateJob: ActiveUpdateJob | null = null
const UPDATE_CANCELED = '已取消下载'

/** 关掉更新面板再打开：按主进程里的真实状态恢复，别又从头下载一份 */
export function updateStatus(info?: UpdateInfo | null): UpdateStatus {
  const assetName = info?.assetName ?? activeUpdateJob?.assetName
  if (activeUpdateJob && (!assetName || activeUpdateJob.assetName === assetName)) {
    return {
      phase: 'downloading',
      assetName: activeUpdateJob.assetName,
      progress: activeUpdateJob.progress ?? undefined
    }
  }
  if (info?.assetName) {
    const file = join(updateDir(), info.assetName)
    if (isCompleteUpdateFile(file, info.size)) {
      return { phase: 'ready', assetName: info.assetName, path: file }
    }
  }
  return { phase: 'idle', assetName }
}

/** 取消正在进行的更新包下载；已下载的 .part 保留，下次点下载可断点续传 */
export async function cancelUpdateDownload(): Promise<{ ok: boolean }> {
  const job = activeUpdateJob
  if (!job) return { ok: true }
  job.ctl.abort()
  try {
    await job.promise
  } catch {
    /* 任务收尾即可 */
  }
  return { ok: true }
}

/** 打开更新包所在目录；已经下完就把文件选中 */
export async function openUpdateDir(file?: string): Promise<{ ok: boolean; error?: string }> {
  try {
    if (file && existsSync(file)) {
      shell.showItemInFolder(file)
      return { ok: true }
    }
    const dir = updateDir()
    const err = await shell.openPath(dir)
    return err ? { ok: false, error: err } : { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/** 边下边报进度：带线路名、速度和续传标记；同一安装包复用同一个任务，绝不并发下两份 */
export async function downloadUpdate(
  win: BrowserWindow | null,
  info: UpdateInfo
): Promise<UpdateDownloadResult> {
  if (!info.assetUrl || !info.assetName) return { ok: false, error: '这个版本没有可下载的安装包' }

  // 已经有一个同安装包的下载在跑：直接把同一个 Promise 交出去，进度也只由它统一发
  if (activeUpdateJob && activeUpdateJob.assetName === info.assetName) {
    return activeUpdateJob.promise
  }
  if (activeUpdateJob) {
    activeUpdateJob.ctl.abort()
    await activeUpdateJob.promise.catch(() => undefined)
  }

  const dir = updateDir()
  // 老版本残留的安装包先清掉，但保留正在下的 .part
  try {
    for (const f of readdirSync(dir)) {
      if (f.toLowerCase().endsWith('.exe') && f !== info.assetName) rmSync(join(dir, f), { force: true })
    }
  } catch {
    /* 清不掉就算了 */
  }
  const file = join(dir, info.assetName)
  const part = partPathOf(file)

  // 之前已经下完的安装包直接复用，点几次版本号都不会重新下一遍
  if (isCompleteUpdateFile(file, info.size)) {
    try {
      rmSync(part, { force: true })
    } catch {
      /* ignore */
    }
    return { ok: true, path: file }
  }
  try {
    if (existsSync(file) && !isCompleteUpdateFile(file, info.size)) rmSync(file, { force: true })
  } catch {
    /* ignore */
  }
  try {
    if (existsSync(part) && info.size && statSync(part).size >= info.size) {
      renameSync(part, file)
      return { ok: true, path: file }
    }
  } catch {
    /* ignore */
  }

  const job: ActiveUpdateJob = {
    assetName: info.assetName,
    ctl: new AbortController(),
    progress: null,
    promise: Promise.resolve({ ok: false })
  }
  const send = (p: UpdateProgress): void => {
    job.progress = p
    try {
      if (win && !win.isDestroyed()) win.webContents.send('update:progress', p)
    } catch {
      /* 窗口关了也不影响后台继续下 */
    }
  }

  const promise = (async (): Promise<UpdateDownloadResult> => {
    const jobCtl = job.ctl
    const lines = downloadLines(info.assetUrl!)
    const errors: string[] = []
    const startedAt = Date.now()
    const HARD_LIMIT = 40 * 60_000

    for (let i = 0; i < lines.length; i++) {
      if (jobCtl.signal.aborted) return { ok: false, canceled: true, error: UPDATE_CANCELED }
      if (Date.now() - startedAt > HARD_LIMIT) break
      const line = lines[i]
      let offset = 0
      try {
        if (existsSync(part)) offset = statSync(part).size
      } catch {
        offset = 0
      }
      const ctl = new AbortController()
      const onJobAbort = (): void => ctl.abort()
      jobCtl.signal.addEventListener('abort', onJobAbort, { once: true })
      const timer = setTimeout(() => ctl.abort(), 20 * 60_000)
      let out: ReturnType<typeof createWriteStream> | null = null
      try {
        /* 先探一下这条线路通不通、支不支持续传，通不过就立刻换下一条，别卡在这里 */
        const probe = await lineFetch(line, {
          signal: ctl.signal,
          headers: { 'User-Agent': UA, Range: `bytes=${offset}-` }
        })
        if (!probe.ok && probe.status !== 206) {
          await probe.body?.cancel()
          errors.push(`${line.name}: HTTP ${probe.status}`)
          continue
        }
        const crTotal = Number(probe.headers.get('content-range')?.split('/')[1] || 0)
        const cl = Number(probe.headers.get('content-length') || 0)
        const total = crTotal || (probe.status === 206 ? offset + cl : cl) || info.size || 0
        /* 服务器不认 Range（返回 200 整包）就只能从 0 重来 */
        const append = probe.status === 206 && offset > 0
        if (!append && offset > 0) {
          rmSync(part, { force: true })
          offset = 0
        }
        const res: Response = probe
        if (!res.body) {
          errors.push(`${line.name}: 没有响应体`)
          continue
        }

        out = createWriteStream(part, { flags: append ? 'a' : 'w' })
        let done = offset
        let last = Date.now()
        let lastBytes = done
        let speed = 0
        send({
          downloaded: done,
          total,
          percent: total ? Math.min(99, Math.round((done / total) * 100)) : 0,
          line: line.name,
          lineIndex: i + 1,
          lineCount: lines.length,
          speed,
          resumed: done > 0
        })
        try {
          for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
            if (jobCtl.signal.aborted) throw new Error(UPDATE_CANCELED)
            out.write(Buffer.from(chunk))
            done += chunk.byteLength
            const now = Date.now()
            if (now - last > 300) {
              speed = Math.round(((done - lastBytes) * 1000) / (now - last))
              last = now
              lastBytes = done
              send({
                downloaded: done,
                total,
                percent: total ? Math.min(99, Math.round((done / total) * 100)) : 0,
                line: line.name,
                lineIndex: i + 1,
                lineCount: lines.length,
                speed
              })
            }
          }
          await new Promise<void>((resolve, reject) => {
            const stream = out!
            stream.once('error', reject)
            stream.end(() => resolve())
          })
        } catch (err) {
          if (out && !out.writableEnded) out.destroy()
          throw err
        }
        if (jobCtl.signal.aborted) return { ok: false, canceled: true, error: UPDATE_CANCELED }
        /* 下完校验长度，短了就是断了，留着 .part 让下一条线路续上 */
        const got = statSync(part).size
        if (total && got < total) {
          errors.push(`${line.name}: 只下到 ${(got / 1048576).toFixed(1)}/${(total / 1048576).toFixed(1)} MB`)
          continue
        }
        renameSync(part, file)
        send({ downloaded: got, total: total || got, percent: 100, line: line.name })
        return { ok: true, path: file }
      } catch (err) {
        if (out && !out.writableEnded) out.destroy()
        if (jobCtl.signal.aborted) return { ok: false, canceled: true, error: UPDATE_CANCELED }
        const msg = (err as Error).name === 'AbortError' ? '超时' : (err as Error).message
        errors.push(`${line.name}: ${msg}`)
      } finally {
        clearTimeout(timer)
        jobCtl.signal.removeEventListener('abort', onJobAbort)
        if (out && !out.writableEnded) out.destroy()
      }
    }

    if (jobCtl.signal.aborted) return { ok: false, canceled: true, error: UPDATE_CANCELED }
    const tail = errors.length ? `（${errors.slice(-2).join('；')}）` : ''
    return {
      ok: false,
      error: `所有下载线路都没成功${tail}。已下载的部分会保留，等一下再点下载会接着下。`
    }
  })().finally(() => {
    if (activeUpdateJob === job) activeUpdateJob = null
  })
  job.promise = promise
  activeUpdateJob = job
  return promise
}

/** 拉起安装程序：安装包自己弹窗，点一下就开始覆盖安装 */
export function installUpdate(file: string): { ok: boolean; error?: string } {
  if (!existsSync(file) || statSync(file).size < 1024 * 1024) return { ok: false, error: '安装包不完整' }
  try {
    const child = spawn(file, [], { detached: true, stdio: 'ignore' })
    child.unref()
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/* ---------------------------------------------------------------- 安卓端 */

const ANDROID_REPOS = {
  phone: 'sunmanxu/MovieSMX-Android',
  pad: 'sunmanxu/MovieSMX-Android-HD'
} as const

/** RSS/HTML 里都是转义过的文本，读出来还原一下 */
function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

/** 「58.2 MB」→ 字节数 */
function sizeOf(text: string): number {
  const m = text.match(/([\d.]+)\s*(GB|MB|KB)/i)
  if (!m) return 0
  const n = Number(m[1]) || 0
  const unit = m[2].toUpperCase()
  return Math.round(n * (unit === 'GB' ? 1073741824 : unit === 'MB' ? 1048576 : 1024))
}

/**
 * 不走 API 的一条路：releases.atom（RSS）找最新 tag，再抓那个 tag 的资源列表。
 *
 * 为什么要这么绕：api.github.com 一小时只给 60 次，匿名访问还按 IP 算，
 * 走代理时一堆人共用同一个出口，动不动就 403「接口限流了」。
 * 而这两样都是普通网页/订阅源，没有这个额度。
 */
async function fetchRepoApkByHtml(
  repo: string,
  base: ApkInfo,
  signal?: AbortSignal
): Promise<ApkInfo | null> {
  const xml = await textOf(
    `https://github.com/${repo}/releases.atom`,
    signal,
    'application/atom+xml, application/xml;q=0.9, */*;q=0.8'
  )
  if (!xml) return null
  // 只关心第一条 entry（最新的那个 release）
  const entry = xml.match(/<entry>([\s\S]*?)<\/entry>/)
  if (!entry) return { ...base, error: '这个仓库还没发版' }
  const body = entry[1]
  const tag = unescapeXml(body.match(/<id>[^<]*?Repository\/\d+\/([^<]+)<\/id>/)?.[1] ?? '')
  if (!tag) return null
  const title = unescapeXml(body.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '')
  const updated = body.match(/<updated>([^<]+)<\/updated>/)?.[1] ?? ''

  const html = await textOf(
    `https://github.com/${repo}/releases/expanded_assets/${encodeURIComponent(tag)}`,
    signal,
    'text/html'
  )
  if (!html) return { ...base, tag, title, publishedAt: updated, error: '拿不到资源列表' }
  /* 一个资源一块 <li>：先挑出带 .apk 的那块，再从里面取直链和体积。
     别写一条跨几百字符的大正则，GitHub 中间塞了 sha256 之类的长内容，容易漏。 */
  const block = html.split('<li').find((b) => /releases\/download\/[^"]*\.apk"/i.test(b)) ?? ''
  if (!block) {
    // 也可能只挂了 zip：至少让人知道版本号，界面会退回「去仓库」
    return { ...base, tag, title, publishedAt: updated, error: '这个版本没挂 APK' }
  }
  const href = block.match(/href="\/([^"]+?\.apk)"/i)?.[1] ?? ''
  if (!href) return { ...base, tag, title, publishedAt: updated, error: '这个版本没挂 APK' }
  const sizeText = block.match(/([\d.]+)\s*(?:GB|MB|KB)/i)?.[0] ?? ''
  return {
    ...base,
    ok: true,
    tag,
    title,
    size: sizeOf(sizeText),
    publishedAt: updated,
    assetUrl: `https://github.com/${href}`,
    pageUrl: `https://github.com/${repo}/releases/tag/${tag}`
  }
}

/**
 * 取某个安卓仓库最新 Release 里的 APK。
 * 桌面端「设置 → 安卓端」直接拿这个结果给下载链接，别把版本号写死在界面里。
 *
 * 先走 atom + 资源列表（没有额度限制），拿不到再退回 REST API。
 */
async function fetchRepoApk(repo: string): Promise<ApkInfo> {
  const base: ApkInfo = { ok: false, repo, pageUrl: `https://github.com/${repo}/releases` }
  const ctl = new AbortController()
  /* atom 那条要抓两个页面，再留点时间给 API 兜底，比检查更新宽松些 */
  const timer = setTimeout(() => ctl.abort(), 30_000)
  try {
    const byHtml = await fetchRepoApkByHtml(repo, base, ctl.signal)
    if (byHtml) return byHtml
    // atom 没读出来（接口改版、仓库改名之类）才走 API 兜底
    const res = await fetchWithFallback(`https://api.github.com/repos/${repo}/releases/latest`, {
      signal: ctl.signal,
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': UA }
    })
    if (res.status === 404) return { ...base, error: '还没发版' }
    if (!res.ok) {
      const limited = res.status === 403 || res.status === 429
      return { ...base, error: limited ? 'GitHub 接口限流了' : `GitHub 返回 ${res.status}` }
    }
    const rel = (await res.json()) as Release
    const apk = (rel.assets ?? []).find((a) => /\.apk$/i.test(a.name))
    if (!apk) return { ...base, tag: rel.tag_name, error: '这个版本没挂 APK' }
    return {
      ...base,
      ok: true,
      tag: rel.tag_name,
      title: rel.name,
      size: apk.size,
      publishedAt: rel.published_at,
      assetUrl: apk.browser_download_url,
      pageUrl: `https://github.com/${repo}/releases/tag/${rel.tag_name}`
    }
  } catch (err) {
    const msg = (err as Error).name === 'AbortError' ? '连接 GitHub 超时' : (err as Error).message
    return { ...base, error: msg }
  } finally {
    clearTimeout(timer)
  }
}

export async function checkAndroidReleases(): Promise<ApkBundle> {
  const [phone, pad] = await Promise.all([
    fetchRepoApk(ANDROID_REPOS.phone),
    fetchRepoApk(ANDROID_REPOS.pad)
  ])
  return { phone, pad }
}

/* ------------------------------------------------------- 全部版本列表 */

const RELEASE_REPOS: Record<ReleaseRepo, string> = {
  pc: REPO,
  phone: ANDROID_REPOS.phone,
  pad: ANDROID_REPOS.pad
}

/** 每个平台最多列这么多版，再多界面也没人翻 */
const RELEASE_LIMIT = 12
/** 一次并发抓几个版本的资源页，太猛容易被 GitHub 掐 */
const ASSET_CONCURRENCY = 4
const ASSET_CACHE_MS = 10 * 60_000

const releaseCache = new Map<string, { at: number; list: ReleaseList }>()

/** 抓一个 release 的资源页，扒出可下载的附件（名字、直链、体积） */
async function assetsOfTag(
  repo: string,
  tag: string,
  signal?: AbortSignal
): Promise<Array<{ href: string; name: string; size: number }>> {
  const html = await textOf(
    `https://github.com/${repo}/releases/expanded_assets/${encodeURIComponent(tag)}`,
    signal,
    'text/html'
  )
  if (!html) return []
  return html
    .split('<li')
    .map((block) => {
      const href = block.match(/href="\/([^"]*?\/releases\/download\/[^"]+)"/i)?.[1] ?? ''
      if (!href) return null
      const name = decodeURIComponent(href.split('/').pop() ?? '')
      const size = sizeOf(block.match(/([\d.]+)\s*(?:GB|MB|KB)/i)?.[0] ?? '')
      return size ? { href: `https://github.com/${href}`, name, size } : null
    })
    .filter((x): x is { href: string; name: string; size: number } => Boolean(x))
}

/** release 正文是一坨 HTML，扒成能直接显示的多行纯文本 */
function plainNotes(html: string): string {
  let s = unescapeXml(html)
  s = s.replace(/<(br|hr)\s*\/?>/gi, '\n')
  s = s.replace(/<li[^>]*>/gi, '\n· ')
  s = s.replace(/<\/(p|div|h[1-6]|ul|ol|table|blockquote)>/gi, '\n')
  s = s.replace(/<\/li>/gi, '')
  s = s.replace(/<[^>]+>/g, '')
  s = s.replace(/&nbsp;/g, ' ').replace(/&mdash;/g, '—').replace(/&middot;/g, '·')
  s = s
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line, i, arr) => line.length > 0 || (i > 0 && arr[i - 1].length > 0))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\n\n(?=· )/g, '\n')
    .trim()
  return s.slice(0, 2600)
}

/** 正文开头那行通常就是版本号，跟左边标签重复了，去掉（「平板版 v1.0.3。」这种前缀也摘掉） */
function stripTagLine(notes: string, tag: string): string {
  const esc = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const lines = notes.split('\n')
  const first = (lines[0] ?? '').trim()
  if (new RegExp(`^(#{1,6}\\s*)?${esc}[：:。.\\s]*$`).test(first)) lines.shift()
  let s = lines.join('\n')
  s = s.replace(new RegExp(`^[^\\n。：]{0,12}?${esc}[。.：:\\s]+`), '')
  return s.replace(/^\n+/, '')
}

/** 简单限并发地跑一批任务 */
async function mapLimit<T, R>(list: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length)
  let i = 0
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (i < list.length) {
      const at = i++
      out[at] = await fn(list[at])
    }
  })
  await Promise.all(workers)
  return out
}

/** release 正文也可能直接是 Markdown（API 给的就是），扒成能显示的多行纯文本 */
function mdNotes(md: string): string {
  let s = md.replace(/\r\n/g, '\n')
  s = s.replace(/```[\s\S]*?```/g, '')
  s = s.replace(/^#{1,6}\s+/gm, '')
  s = s.replace(/^\s*[-*+]\s+/gm, '· ')
  s = s.replace(/^\s*>\s*/gm, '')
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1')
  s = s.replace(/`([^`]+)`/g, '$1')
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  s = s.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n')
  return s.replace(/\n{3,}/g, '\n\n').trim().slice(0, 2600)
}

interface ApiRelease {
  tag_name?: string
  name?: string
  published_at?: string
  body?: string
  assets?: Array<{ name?: string; size?: number; browser_download_url?: string; download_count?: number }>
}

/**
 * 列出某个平台的全部已发布版本。
 *
 * 主路走 REST `releases?per_page=N`：一次请求就把所有版本的直链、体积、正文全拿到，
 * 比 atom + 每版一个资源页快得多（9 个版本只要 1 次请求，不是 10 次）。
 * 拿不到再退回 atom + 资源页的老路子。
 */
export async function listReleases(which: ReleaseRepo, force = false): Promise<ReleaseList> {
  const repo = RELEASE_REPOS[which] ?? REPO
  const base: ReleaseList = { ok: false, repo, pageUrl: `https://github.com/${repo}/releases`, items: [] }
  const hit = releaseCache.get(repo)
  if (!force && hit && Date.now() - hit.at < ASSET_CACHE_MS) return hit.list

  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 30_000)
  const wantExe = which === 'pc'
  try {
    const json = await textOf(
      `https://api.github.com/repos/${repo}/releases?per_page=${RELEASE_LIMIT}`,
      ctl.signal,
      'application/vnd.github+json'
    )
    if (json) {
      const rels = (JSON.parse(json) as ApiRelease[]).map((r) => {
        const tag = (r.tag_name ?? '').trim()
        const usable = (r.assets ?? []).filter((a) => {
          const name = a.name ?? ''
          return wantExe ? /\.(exe|zip)$/i.test(name) : /\.apk$/i.test(name)
        })
        if (!tag || LEGACY_TAGS.has(tag) || !usable.length) return null
        // 电脑端优先 exe（双击就能装），没有 exe 才退 zip
        const pick = wantExe
          ? usable.find((a) => /\.exe$/i.test(a.name ?? '')) ?? usable[0]
          : usable[0]
        return {
          tag,
          title: r.name || tag,
          publishedAt: r.published_at ?? '',
          size: pick.size ?? 0,
          assetName: pick.name ?? '',
          assetUrl: pick.browser_download_url ?? '',
          kind: wantExe ? (/\.exe$/i.test(pick.name ?? '') ? 'exe' : 'zip') : 'apk',
          notes: stripTagLine(mdNotes(r.body ?? ''), tag),
          // GitHub 只统计直接点走 Release 附件的次数，不等于独立用户数
          downloads: usable.reduce((n, a) => n + (Number(a.download_count) || 0), 0)
        } as ReleaseItem
      })
      const items = rels.filter((x): x is ReleaseItem => Boolean(x)).slice(0, RELEASE_LIMIT)
      if (items.length) {
        const list: ReleaseList = { ok: true, repo, pageUrl: base.pageUrl, items }
        releaseCache.set(repo, { at: Date.now(), list })
        return list
      }
    }
  } catch {
    /* 走下面的老路子 */
  }

  try {
    const xml = await textOf(
      `https://github.com/${repo}/releases.atom`,
      ctl.signal,
      'application/atom+xml, application/xml;q=0.9, */*;q=0.8'
    )
    if (!xml) return { ...base, error: '连不上 GitHub' }

    const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => m[1])
    const meta = entries
      .map((body) => ({
        tag: unescapeXml(body.match(/<id>[^<]*?Repository\/\d+\/([^<]+)<\/id>/)?.[1] ?? ''),
        title: unescapeXml(body.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? ''),
        publishedAt: body.match(/<updated>([^<]+)<\/updated>/)?.[1] ?? '',
        notes: plainNotes(body.match(/<content[^>]*>([\s\S]*?)<\/content>/)?.[1] ?? '')
      }))
      .filter((e) => e.tag && !LEGACY_TAGS.has(e.tag))
      .slice(0, RELEASE_LIMIT)
    if (!meta.length) return { ...base, error: '这个仓库还没发版' }

    const picked = await mapLimit(meta, ASSET_CONCURRENCY, async (e) => {
      const assets = await assetsOfTag(repo, e.tag, ctl.signal)
      const usable = assets.filter((a) =>
        wantExe ? /\.(exe|zip)$/i.test(a.name) : /\.apk$/i.test(a.name)
      )
      if (!usable.length) return null
      const pick = wantExe
        ? usable.find((a) => /\.exe$/i.test(a.name)) ?? usable[0]
        : usable[0]
      return {
        tag: e.tag,
        title: e.title,
        publishedAt: e.publishedAt,
        size: pick.size,
        assetName: pick.name,
        assetUrl: pick.href,
        kind: wantExe ? (/\.exe$/i.test(pick.name) ? 'exe' : 'zip') : 'apk',
        notes: stripTagLine(e.notes, e.tag)
      } as ReleaseItem
    })

    const items = picked.filter((x): x is ReleaseItem => Boolean(x))
    const list: ReleaseList = { ok: items.length > 0, repo, pageUrl: base.pageUrl, items }
    releaseCache.set(repo, { at: Date.now(), list })
    return list
  } catch (err) {
    const msg = (err as Error).name === 'AbortError' ? '连接 GitHub 超时' : (err as Error).message
    return { ...base, error: msg }
  } finally {
    clearTimeout(timer)
  }
}
