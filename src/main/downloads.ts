import { app, net } from 'electron'
import { execFile } from 'child_process'
import { promisify } from 'util'
import crypto from 'crypto'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  closeSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  statfsSync,
  writeFileSync
} from 'fs'
import path from 'path'
import type { DlDiskInfo, DlRequest, DlState, DlTask } from '@shared/types'
import { resolvePlayUrl } from './resolve'
import { ffPath } from './ffmpeg'

/*
 * 下载队列。
 *
 * 片源给的地址基本两种：m3u8 分片流（占绝大多数）、mp4 直链（少数）。
 * 分片流按片抓下来顺序写进一个 .ts，再用 ffmpeg -c copy 转封装成 mp4（不重编码，几分钟的片子几秒完）；
 * 直链就老老实实按 Range 断点续传往文件里灌。两种都能暂停、继续、重启软件后接着下。
 *
 * 进度：分片流按「下了多少片 / 共多少片」，直链按字节。
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const MAX_RUN = 2

/**
 * 主进程发请求走 Electron 的 net.fetch（Chromium 那套网络栈）。
 * 节点自带的 fetch 在这类流媒体 CDN 上会卡在「头回来了、body 不落地」，
 * 而且它不走系统代理，跟界面里 hls.js 的取流行为也不一致。
 */
function req(url: string, o: { referer?: string; signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<Response> {
  return net.fetch(url, {
    redirect: 'follow',
    signal: o.signal,
    headers: { 'User-Agent': UA, ...(o.referer ? { Referer: o.referer } : {}), ...(o.headers ?? {}) }
  })
}

interface Store {
  dir: string
  tasks: DlTask[]
}

interface Rt {
  paused: boolean
  cancelled: boolean
  aborter: AbortController | null
  /** 每秒记一次，用来算速度 */
  mark?: { at: number; bytes: number; seg: number }
  speed?: number
}

const runs = new Map<string, Rt>()
let store: Store = { dir: '', tasks: [] }
let ticker: NodeJS.Timeout | null = null
let lastPush = 0

function storePath(): string {
  return path.join(app.getPath('userData'), 'downloads.json')
}

function defaultDir(): string {
  // 用户习惯把东西放 E 盘；没有 E 盘就退回「视频」目录
  if (existsSync('E:\\')) return 'E:\\MovieSMX下载'
  try {
    return path.join(app.getPath('videos'), 'MovieSMX')
  } catch {
    return path.join(app.getPath('downloads'), 'MovieSMX')
  }
}

function load(): void {
  try {
    const raw = JSON.parse(readFileSync(storePath(), 'utf8')) as Partial<Store>
    store = {
      dir: String(raw.dir ?? '') || defaultDir(),
      tasks: Array.isArray(raw.tasks) ? (raw.tasks as DlTask[]) : []
    }
  } catch {
    store = { dir: defaultDir(), tasks: [] }
  }
  // 上次退出时还在跑的任务，重新排队
  for (const t of store.tasks) {
    if (t.status === 'run') t.status = 'wait'
    if (t.status === 'wait' || t.status === 'pause') {
      t.speed = 0
      t.eta = -1
    }
  }
}

export function save(): void {
  try {
    mkdirSync(path.dirname(storePath()), { recursive: true })
    writeFileSync(storePath(), JSON.stringify(store, null, 1), 'utf8')
  } catch {
    /* 磁盘满了之类，先不管 */
  }
}

/** 界面那边订阅这个回调，主进程每 400ms 最多推一次 */
let onPush: (() => void) | null = null
export function setDlPush(fn: () => void): void {
  onPush = fn
}

function push(force = false): void {
  const now = Date.now()
  if (!force && now - lastPush < 400) return
  lastPush = now
  if (onPush) onPush()
}

export function dlState(): DlState {
  return { dir: store.dir, tasks: store.tasks.map((t) => ({ ...t })) }
}

export function dlDir(): string {
  if (!store.dir) store.dir = defaultDir()
  return store.dir
}

/** 下载目录所在磁盘的剩余空间（Windows/Linux 都走 statfs） */
export function dlDiskInfo(): DlDiskInfo {
  const dir = dlDir()
  try {
    mkdirSync(dir, { recursive: true })
    const s = statfsSync(dir)
    return { dir, free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize), ok: true }
  } catch (e) {
    return { dir, free: 0, total: 0, ok: false, error: (e as Error).message }
  }
}

/** 下载完成后的最低限度校验：文件要存在、非空、文件头像媒体文件 */
function validateDownloaded(file: string): void {
  if (!existsSync(file)) throw new Error('下载完成但文件不存在')
  const size = statSync(file).size
  if (size < 1024) {
    rmSync(file, { force: true })
    throw new Error('下载完成但文件异常（不足 1 KB）')
  }
  let head: Buffer
  try {
    // 只读文件头 128 字节，别把整部电影读进内存
    const buf = Buffer.alloc(128)
    const fd = openSync(file, 'r')
    let n = 0
    try {
      n = readSync(fd, buf, 0, 128, 0)
    } finally {
      closeSync(fd)
    }
    head = buf.subarray(0, Math.max(n, 0))
  } catch {
    throw new Error('下载完成但无法读取文件')
  }
  const ascii = head.toString('latin1')
  const looksMedia =
    ascii.includes('ftyp') ||
    ascii.includes('moov') ||
    ascii.includes('mdat') ||
    ascii.includes('ID3') ||
    head[0] === 0x47 || // MPEG-TS
    (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) || // webm/mkv
    (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3)
  if (!looksMedia) {
    rmSync(file, { force: true })
    throw new Error('下载完成但文件校验失败（文件头不像视频）')
  }
}

export function setDlDir(dir: string): DlState {
  if (dir && dir.trim()) {
    store.dir = dir.trim()
    mkdirSync(store.dir, { recursive: true })
    save()
  }
  return dlState()
}

function sanitize(s: string): string {
  return (s || '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
}

/** 目标文件：<目录>\<片名>\<片名> - 第01集.mp4（电影就 <片名>\<片名> (2024).mp4） */
function targetFile(task: DlTask, patch: Partial<DlTask> = {}): string {
  const title = sanitize(patch.title ?? task.title) || '未命名'
  const year = sanitize(patch.year ?? task.year ?? '')
  const ep = sanitize(patch.ep ?? task.ep ?? '')
  const folder = path.join(dlDir(), title)
  mkdirSync(folder, { recursive: true })
  const base = ep ? `${title} - ${ep}` : year ? `${title} (${year})` : title
  let file = path.join(folder, `${base}.mp4`)
  // 同名文件已经在了（真下完了）就加 (2)(3)，别把上一次下的覆盖掉
  let n = 2
  while (existsSync(file) && n < 50) {
    file = path.join(folder, `${base} (${n}).mp4`)
    n += 1
  }
  return file
}

export async function dlAdd(req: DlRequest): Promise<{ added: number; ids: string[] }> {
  if (!store.dir) store.dir = defaultDir()
  const ids: string[] = []
 /** 真正新建的任务数（命中重复的老任务不算） */
  let created = 0
  const title = sanitize(req.title) || '未命名'
  for (const ep of req.episodes ?? []) {
    if (!ep || !ep.url) continue
    const epName = req.episodes.length > 1 ? sanitize(ep.name) : sanitize(ep.name) === '正片' ? '' : sanitize(ep.name)
    // 同一部同一集已经有任务了就不再建——连点几下下载也只留一条
    const dup = store.tasks.find(
      (t) =>
        t.title === title &&
        (t.ep ?? '') === epName &&
        t.status !== 'error' &&
        // 已下完的也算有：文件还在就别再下一遍（会重新从 0% 跑一次，看着像重复下载）
        (t.status !== 'done' || !t.file || existsSync(t.file))
    )
    if (dup) {
      ids.push(dup.id)
      continue
    }
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
    const t: DlTask = {
      id,
      title,
      year: sanitize(req.year ?? ''),
      ep: epName,
      url: ep.url,
      referer: req.referer,
      status: 'wait',
      done: 0,
      total: 0,
      segDone: 0,
      segTotal: 0,
      speed: 0,
      eta: -1,
      createdAt: Date.now()
    }
    store.tasks.unshift(t)
    ids.push(id)
    created += 1
  }
  save()
  push(true)
  pump()
  return { added: created, ids }
}

export function dlPause(id: string): void {
  const t = store.tasks.find((x) => x.id === id)
  if (!t) return
  const rt = runs.get(id)
  if (rt) {
    rt.paused = true
    rt.aborter?.abort()
  }
  if (t.status === 'run') t.status = 'pause'
  else if (t.status === 'wait') t.status = 'pause'
  t.speed = 0
  save()
  push(true)
}

export function dlResume(id: string): void {
  const t = store.tasks.find((x) => x.id === id)
  if (!t) return
  const rt = runs.get(id)
  if (rt) rt.paused = false
  if (t.status === 'pause' || t.status === 'error') {
    t.status = 'wait'
    t.error = ''
  }
  save()
  push(true)
  pump()
}

/** 取消/删除后顺手清掉空的片名文件夹，别在下载目录里留一堆空壳 */
function tidyDir(file?: string): void {
  if (!file) return
  const dir = path.dirname(file)
  try {
    if (!readdirSync(dir).length) rmdirSync(dir)
  } catch {
    /* 还有别的集在里面、或者没权限，就不动 */
  }
}

export function dlCancel(id: string): void {
  const t = store.tasks.find((x) => x.id === id)
  if (!t) return
  const rt = runs.get(id)
  if (rt) {
    rt.cancelled = true
    rt.aborter?.abort()
  }
  t.status = 'cancel'
  t.speed = 0
  if (t.file) {
    try {
      rmSync(t.file + '.part', { force: true })
      rmSync(path.join(path.dirname(t.file), `.smx-${id}.ts`), { force: true })
    } catch {
      /* 删不掉算了 */
    }
    tidyDir(t.file)
  }
  save()
  push(true)
}

export function dlRetry(id: string): void {
  const t = store.tasks.find((x) => x.id === id)
  if (!t) return
  runs.delete(id)
  t.status = 'wait'
  t.error = ''
  t.done = 0
  t.segDone = 0
  save()
  push(true)
  pump()
}

export function dlRemove(id: string): void {
  const t = store.tasks.find((x) => x.id === id)
  const file = t?.file
  if (t) {
    const rt = runs.get(id)
    if (rt) {
      rt.cancelled = true
      rt.aborter?.abort()
    }
  }
  store.tasks = store.tasks.filter((x) => x.id !== id)
  if (!store.tasks.some((x) => x.title === t?.title)) tidyDir(file)
  save()
  push(true)
}

export function dlTaskById(id: string): DlTask | undefined {
  return store.tasks.find((x) => x.id === id)
}

/* ---------------- 真正的下载 ---------------- */

function rtOf(id: string): Rt {
  let rt = runs.get(id)
  if (!rt) {
    rt = { paused: false, cancelled: false, aborter: null }
    runs.set(id, rt)
  }
  return rt
}

function checkStop(id: string): 'go' | 'pause' | 'cancel' {
  const rt = runs.get(id)
  if (!rt) return 'cancel'
  if (rt.cancelled) return 'cancel'
  if (rt.paused) return 'pause'
  return 'go'
}

async function getText(url: string, referer?: string): Promise<string> {
  const res = await req(url, { referer, signal: AbortSignal.timeout(25000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return await res.text()
}

function abs(base: string, rel: string): string {
  try {
    return new URL(rel, base).toString()
  } catch {
    return rel
  }
}

function attr(line: string, key: string): string {
  const m = new RegExp(`${key}=("([^"]*)"|[^,]*)`).exec(line)
  if (!m) return ''
  return (m[2] ?? m[1] ?? '').trim()
}

interface Seg {
  url: string
  key?: { uri: string; iv?: Buffer }
  seq: number
}

interface Media {
  segs: Seg[]
  /** 分片总时长（秒），能拿到就用来估进度 */
  duration: number
}

function parseMedia(txt: string, baseUrl: string): Media {
  const lines = txt.split(/\r?\n/)
  const segs: Seg[] = []
  let key: { uri: string; iv?: Buffer } | undefined
  let seq = 0
  let duration = 0
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      seq = Number(line.split(':')[1]) || 0
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const method = attr(line, 'METHOD').toUpperCase()
      if (!method || method === 'NONE') {
        key = undefined
      } else {
        const uri = attr(line, 'URI')
        const ivRaw = attr(line, 'IV')
        let iv: Buffer | undefined
        if (ivRaw) {
          const hex = ivRaw.replace(/^0x/i, '')
          iv = Buffer.from(hex.padStart(32, '0'), 'hex')
        }
        if (uri) key = { uri: abs(baseUrl, uri), iv }
      }
    } else if (line.startsWith('#EXTINF:')) {
      duration += Number(line.slice(8).split(',')[0]) || 0
    } else if (!line.startsWith('#')) {
      segs.push({ url: abs(baseUrl, line), key, seq })
      seq += 1
    }
  }
  return { segs, duration }
}

function ivFor(seg: Seg): Buffer {
  if (seg.key?.iv) return seg.key.iv
  const b = Buffer.alloc(16)
  b.writeUInt32BE(seg.seq >>> 0, 12)
  return b
}

function unpad(buf: Buffer): Buffer {
  const n = buf[buf.length - 1]
  if (n > 0 && n <= 16 && buf.length > n) {
    let ok = true
    for (let i = buf.length - n; i < buf.length; i += 1) {
      if (buf[i] !== n) {
        ok = false
        break
      }
    }
    if (ok) return buf.subarray(0, buf.length - n)
  }
  return buf
}

const runFile = promisify(execFile)

async function remux(raw: string, out: string): Promise<void> {
  const exe = ffPath()
  if (!exe) throw new Error('需要 FFmpeg 才能把分片合成 mp4：到「下载」页点一次「安装 FFmpeg」')
  const base = ['-y', '-hide_banner', '-loglevel', 'error', '-i', raw]
  try {
    await runFile(exe, [...base, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', out], {
      timeout: 30 * 60 * 1000
    })
  } catch {
    // 有些流没有 aac 音轨，那个 bitstream filter 反而会报错，去掉再来一次
    await runFile(exe, [...base, '-c', 'copy', '-movflags', '+faststart', out], { timeout: 30 * 60 * 1000 })
  }
  try {
    rmSync(raw, { force: true })
  } catch {
    /* 中间文件删不掉不碍事 */
  }
}

function tickSpeed(t: DlTask, rt: Rt): void {
  const now = Date.now()
  const bytes = t.done
  if (!rt.mark) {
    rt.mark = { at: now, bytes, seg: t.segDone }
    return
  }
  const dt = (now - rt.mark.at) / 1000
  if (dt < 0.9) return
  const db = bytes - rt.mark.bytes
  const ds = t.segDone - rt.mark.seg
  if (t.total > 0) {
    t.speed = Math.max(0, Math.round(db / dt))
    const left = t.total - t.done
    t.eta = t.speed > 0 ? Math.round(left / t.speed) : -1
  } else if (t.segTotal > 0) {
    const perSeg = ds > 0 ? db / ds : 0
    t.speed = Math.max(0, Math.round(db / dt))
    t.eta = perSeg > 0 ? Math.round(((t.segTotal - t.segDone) * perSeg) / Math.max(1, t.speed)) : -1
  }
  rt.mark = { at: now, bytes, seg: t.segDone }
}

async function downloadHls(t: DlTask, rt: Rt, url: string, referer?: string): Promise<void> {
  const txt = await getText(url, referer)
  let mediaUrl = url
  let mediaTxt = txt
  // 多码率主表：挑带宽最高的那一路
  if (/^#EXT-X-STREAM-INF/m.test(txt)) {
    const lines = txt.split(/\r?\n/)
    let best = ''
    let bestBw = -1
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim()
      if (!line.startsWith('#EXT-X-STREAM-INF')) continue
      const bw = Number(attr(line, 'BANDWIDTH')) || 0
      for (let j = i + 1; j < lines.length; j += 1) {
        const cand = lines[j].trim()
        if (!cand || cand.startsWith('#')) continue
        if (bw > bestBw) {
          bestBw = bw
          best = cand
        }
        break
      }
    }
    if (best) {
      mediaUrl = abs(url, best)
      mediaTxt = await getText(mediaUrl, referer)
    }
  }

  const { segs } = parseMedia(mediaTxt, mediaUrl)
  if (!segs.length) throw new Error('播放列表里没有分片（可能是直播流）')

  t.segTotal = segs.length
  t.segDone = 0
  t.total = 0
  t.done = 0
  save()

  const tmpRaw = path.join(path.dirname(t.file ?? path.join(dlDir(), 'x')), `.smx-${t.id}.ts`)
  mkdirSync(path.dirname(tmpRaw), { recursive: true })
  const ws = createWriteStream(tmpRaw)
  const keys = new Map<string, Buffer>()

  try {
    for (let i = 0; i < segs.length; i += 1) {
      const seg = segs[i]
      const st = checkStop(t.id)
      if (st === 'cancel') throw new Error('__cancel__')
      if (st === 'pause') throw new Error('__pause__')

      const aborter = new AbortController()
      rt.aborter = aborter
      const res = await req(seg.url, {
        referer,
        signal: AbortSignal.any([aborter.signal, AbortSignal.timeout(30000)])
      })
      if (!res.ok) throw new Error(`分片 HTTP ${res.status}`)
      let buf: Buffer = Buffer.from(await res.arrayBuffer())
      if (seg.key) {
        let key = keys.get(seg.key.uri)
        if (!key) {
          const kr = await req(seg.key.uri)
          if (!kr.ok) throw new Error(`取密钥失败 HTTP ${kr.status}`)
          key = Buffer.from(await kr.arrayBuffer())
          keys.set(seg.key.uri, key)
        }
        const d = crypto.createDecipheriv('aes-128-cbc', key, ivFor(seg))
        d.setAutoPadding(false)
        buf = unpad(Buffer.concat([d.update(buf), d.final()]))
      }
      t.done += buf.byteLength
      if (!ws.write(buf)) await new Promise<void>((r) => ws.once('drain', () => r()))
      t.segDone = i + 1
      tickSpeed(t, rt)
      save()
      push()
    }
  } finally {
    await new Promise<void>((r) => ws.end(() => r()))
  }

  t.note = '正在合成 mp4'
  push(true)
  await remux(tmpRaw, t.file as string)
  t.note = ''
}

async function downloadFile(t: DlTask, rt: Rt, url: string, referer?: string): Promise<void> {
  const out = t.file as string
  const part = out + '.part'
  let start = 0
  try {
    start = existsSync(part) ? statSync(part).size : 0
  } catch {
    start = 0
  }

  const aborter = new AbortController()
  rt.aborter = aborter
  const res = await req(url, {
    referer,
    signal: aborter.signal,
    headers: {
      Accept: '*/*',
      ...(start > 0 ? { Range: `bytes=${start}-` } : {})
    }
  })
  if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`)
  // 服务端不认 Range 就从头来
  const resumed = start > 0 && res.status === 206
  if (!resumed) start = 0
  const len = Number(res.headers.get('content-length') ?? 0)
  t.total = len > 0 ? start + len : 0
  t.done = start
  save()

  if (!res.body) throw new Error('服务器没给数据')
  const ws = createWriteStream(part, { flags: start > 0 ? 'a' : 'w' })
  const reader = res.body.getReader()
  try {
    for (;;) {
      const st = checkStop(t.id)
      if (st === 'cancel' || st === 'pause') break
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        t.done += value.byteLength
        if (!ws.write(Buffer.from(value))) await new Promise<void>((r) => ws.once('drain', () => r()))
        tickSpeed(t, rt)
        push()
      }
    }
  } finally {
    try {
      aborter.abort()
    } catch {
      /* 已经结束了 */
    }
    await new Promise<void>((r) => ws.end(() => r()))
  }

  if (t.total > 0 && t.done >= t.total) {
    renameSync(part, out)
    t.done = t.total
  } else if (checkStop(t.id) !== 'go') {
    throw new Error(t.status === 'cancel' ? '__cancel__' : '__pause__')
  } else {
    // 没有 content-length 的情况：流结束就算完
    renameSync(part, out)
  }
}

async function runOne(t: DlTask): Promise<void> {
  const rt = rtOf(t.id)
  rt.paused = false
  rt.cancelled = false
  delete rt.mark
  t.status = 'run'
  t.error = ''
  t.note = ''
  t.speed = 0
  push(true)

  try {
    // 磁盘快满了就别把片子下成半截：至少给系统留 100 MB 余量
    const disk = dlDiskInfo()
    if (disk.ok && disk.free < 100 * 1024 * 1024) {
      throw new Error(`磁盘剩余空间不足（${Math.max(0, Math.round(disk.free / 1024 / 1024))} MB），请清理下载目录后重试`)
    }

    // 站点给的是播放页时先解析一次直链
    let url = t.url
    if (!/\.(m3u8|mp4|flv|ts)(\?|$)/i.test(url)) {
      const r = await resolvePlayUrl(url, t.referer)
      if (!r.ok || !r.url) throw new Error(r.error || '解析播放地址失败')
      url = r.url
      t.url = url
    }

    t.file = targetFile(t)
    save()

    if (/\.m3u8(\?|$)/i.test(url)) {
      await downloadHls(t, rt, url, t.referer)
    } else {
      await downloadFile(t, rt, url, t.referer)
    }

    // 下载完先校验一遍，防止把 404 页面或半截文件当成功
    if (t.file) validateDownloaded(t.file)

    t.status = 'done'
    t.eta = 0
    t.speed = 0
    if (t.segTotal > 0) t.segDone = t.segTotal
    t.note = ''
  } catch (e) {
    const msg = String((e as Error).message ?? e)
    if (msg === '__cancel__' || rt.cancelled) {
      t.status = 'cancel'
    } else if (msg === '__pause__' || rt.paused) {
      t.status = 'pause'
    } else {
      t.status = 'error'
      t.error = msg.replace(/^(Error:\s*)/, '')
    }
    t.speed = 0
    t.eta = -1
  } finally {
    runs.delete(t.id)
    save()
    push(true)
    pump()
  }
}

export function pump(): void {
  const running = store.tasks.filter((t) => t.status === 'run').length
  if (running >= MAX_RUN) return
  const next = store.tasks.filter((t) => t.status === 'wait').slice(0, MAX_RUN - running)
  for (const t of next) {
    void runOne(t)
  }
}

export function initDownloads(): void {
  load()
  mkdirSync(dlDir(), { recursive: true })
  save()
  // 上次没下完的，起来就接着排
  setTimeout(() => pump(), 1200)
  // 速度/进度收拾一下，别让界面一直显示上一次的数
  if (!ticker) {
    ticker = setInterval(() => {
      let dirty = false
      for (const t of store.tasks) {
        if (t.status !== 'run' && (t.speed !== 0 || t.eta !== -1)) {
          t.speed = 0
          t.eta = -1
          dirty = true
        }
      }
      if (dirty) push()
    }, 3000)
  }
}


