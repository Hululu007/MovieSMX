/**
 * 应用内更新：查 GitHub Release → 下载安装包 → 拉起安装程序。
 * 走 Electron 的 net.fetch，自动跟随系统代理，不用跳浏览器。
 */

import { app, net, session } from 'electron'
import type { BrowserWindow } from 'electron'
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { UpdateInfo, UpdateProgress, ApkInfo, ApkBundle } from '@shared/types'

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
      const res = await sess.fetch('https://api.github.com/zen', {
        signal: ctl.signal,
        headers: { 'User-Agent': UA }
      })
      if (res.ok) {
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
async function fetchWithFallback(url: string, init: RequestInit): Promise<Response> {
  let first: Response | null = null
  let firstErr: unknown = null
  try {
    first = await net.fetch(url, init)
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

/** 只取响应头，用来判断代理线路能不能真的下到安装包 */
async function probeAsset(url: string): Promise<boolean> {
  const sess = await getProxySession()
  if (!sess) return false
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), 8000)
  try {
    const res = await sess.fetch(url, {
      signal: ctl.signal,
      headers: { 'User-Agent': UA, Range: 'bytes=0-1' }
    })
    await res.body?.cancel()
    return res.ok || res.status === 206
  } catch {
    return false
  } finally {
    clearTimeout(t)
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

/** 下载安装包，边下边给渲染进程报进度；返回本地路径 */
export async function downloadUpdate(
  win: BrowserWindow | null,
  info: UpdateInfo
): Promise<{ ok: boolean; path?: string; error?: string }> {
  if (!info.assetUrl || !info.assetName) return { ok: false, error: '这个版本没有可下载的安装包' }
  const dir = updateDir()
  // 老版本残留的安装包先清掉
  try {
    for (const f of readdirSync(dir)) {
      if (f.toLowerCase().endsWith('.exe')) rmSync(join(dir, f), { force: true })
    }
  } catch {
    /* 清不掉就算了 */
  }
  const file = join(dir, info.assetName)
  const send = (p: UpdateProgress): void => {
    win?.webContents.send('update:progress', p)
  }

  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 10 * 60_000)
  try {
    const init: RequestInit = { signal: ctl.signal, headers: { 'User-Agent': UA } }
    let res: Response
    try {
      res = await net.fetch(info.assetUrl, init)
      if (!res.ok) return { ok: false, error: `下载失败 ${res.status}` }
    } catch (err) {
      // 直连不通（国内常见），换本地代理再试
      if (!(await probeAsset(info.assetUrl)) || !proxiedSession) {
        return {
          ok: false,
          error: `${(err as Error).message}：直连和本地代理都连不上 GitHub，开一下代理再点重试`
        }
      }
      res = await proxiedSession.fetch(info.assetUrl, init)
      if (!res.ok || !res.body) return { ok: false, error: `下载失败 ${res.status}` }
    }
    if (!res.body) return { ok: false, error: '下载失败：没有响应体' }
    const total = Number(res.headers.get('content-length')) || info.size || 0
    const out = createWriteStream(file)
    let done = 0
    let last = 0
    send({ downloaded: 0, total, percent: 0 })
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      out.write(Buffer.from(chunk))
      done += chunk.byteLength
      const now = Date.now()
      if (now - last > 200) {
        last = now
        send({ downloaded: done, total, percent: total ? Math.min(99, Math.round((done / total) * 100)) : 0 })
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.end(() => resolve())
      out.on('error', reject)
    })
    send({ downloaded: done, total: total || done, percent: 100 })
    return { ok: true, path: file }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  } finally {
    clearTimeout(timer)
  }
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

/**
 * 取某个安卓仓库最新 Release 里的 APK。
 * 桌面端「设置 → 安卓端」直接拿这个结果给下载链接，别把版本号写死在界面里。
 */
async function fetchRepoApk(repo: string): Promise<ApkInfo> {
  const base: ApkInfo = { ok: false, repo, pageUrl: `https://github.com/${repo}/releases` }
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), TIMEOUT)
  try {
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
