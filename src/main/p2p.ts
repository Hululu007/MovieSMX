import { createServer, type Server } from 'node:http'
import { createSocket, type Socket } from 'node:dgram'
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { hostname } from 'node:os'
import type { P2PFile, P2POffer, P2PPeer, P2PReceiveResult } from '@shared/types'
import { dlDir, dlState } from './downloads'

/**
 * D36 局域网 P2P（5 分钟接收码）
 * - 发送端把「已完成下载」列成共享清单，生成 6 位接收码，5 分钟内有效
 * - 同一 Wi-Fi / 局域网另一台电脑输入接收码，UDP 找到发送端后拉取文件
 * - 文件传输走本机临时 HTTP 服务，支持 Range，链接只在接收码有效期内可用
 */

const UDP_PORT = 41235
const TTL_MS = 5 * 60_000
const CODE_RE = /^\d{6}$/

interface Offer {
  code: string
  expiresAt: number
  files: { id: string; name: string; size: number; path: string }[]
  port: number
  timer: NodeJS.Timeout | null
}

interface Peer {
  address: string
  port: number
  name: string
  files: P2PFile[]
  expiresAt: number
}

let offer: Offer | null = null
let server: Server | null = null
let udp: Socket | null = null
let serverStarting: Promise<number> | null = null
const peers = new Map<string, Peer>()
const waiters = new Map<string, ((p: Peer | null) => void)[]>()
let localOnlyServer: Server | null = null

function randomCode(): string {
  return String(Math.floor(100000 + Math.random() * 900000))
}

function cleanExpired(): void {
  if (offer && Date.now() > offer.expiresAt) {
    if (offer.timer) clearTimeout(offer.timer)
    offer = null
  }
}

function sharedFiles(): { id: string; name: string; size: number; path: string }[] {
  const out: { id: string; name: string; size: number; path: string }[] = []
  for (const t of dlState().tasks) {
    if (t.status !== 'done' || !t.file || !existsSync(t.file)) continue
    let size = 0
    try {
      size = statSync(t.file).size
    } catch {
      continue
    }
    if (!size) continue
    const name = basename(t.file)
    out.push({ id: `f${out.length + 1}`, name, size, path: t.file })
  }
  return out
}

function handleHttp(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): void {
  cleanExpired()
  const u = new URL(req.url ?? '/', 'http://localhost')
  if (!offer) {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: '接收码已过期或发送端未开启' }))
    return
  }
  const code = u.searchParams.get('code') ?? ''
  if (code !== offer.code) {
    res.writeHead(403, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: '接收码不对' }))
    return
  }
  const remain = Math.max(0, Math.ceil((offer.expiresAt - Date.now()) / 1000))
  if (u.pathname === '/list') {
    const files: P2PFile[] = offer.files.map((f) => ({ id: f.id, name: f.name, size: f.size }))
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'x-expires-in': String(remain) })
    res.end(JSON.stringify({ name: hostname(), expiresAt: offer.expiresAt, files }))
    return
  }
  const m = /^\/file\/([^/]+)$/.exec(u.pathname)
  if (m) {
    const file = offer.files.find((f) => f.id === m[1])
    if (!file || !existsSync(file.path)) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '文件不在了' }))
      return
    }
    let size = 0
    try {
      size = statSync(file.path).size
    } catch {
      res.writeHead(500)
      res.end()
      return
    }
    const range = (req.headers.range ?? '').trim()
    const rm = /^bytes=(\d*)-(\d*)$/i.exec(range)
    const headers: Record<string, string> = {
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      'accept-ranges': 'bytes'
    }
    if (rm && (rm[1] || rm[2])) {
      let start = rm[1] ? Number(rm[1]) : 0
      let end = rm[2] ? Math.min(Number(rm[2]), size - 1) : size - 1
      if (!rm[1] && rm[2]) {
        start = Math.max(0, size - Number(rm[2]))
        end = size - 1
      }
      if (start >= size) {
        res.writeHead(416, { 'content-range': `bytes */${size}` })
        res.end()
        return
      }
      headers['content-range'] = `bytes ${start}-${end}/${size}`
      headers['content-length'] = String(end - start + 1)
      res.writeHead(206, headers)
      createReadStream(file.path, { start, end }).pipe(res)
      return
    }
    headers['content-length'] = String(size)
    res.writeHead(200, headers)
    createReadStream(file.path).pipe(res)
    return
  }
  res.writeHead(404)
  res.end()
}

function ensureServer(): Promise<number> {
  if (server && server.listening) return Promise.resolve((server.address() as { port: number }).port)
  if (serverStarting) return serverStarting
  serverStarting = new Promise((resolve, reject) => {
    const s = createServer(handleHttp)
    s.on('error', (e) => {
      serverStarting = null
      reject(e)
    })
    s.listen(0, '0.0.0.0', () => {
      server = s
      serverStarting = null
      resolve((s.address() as { port: number }).port)
    })
  })
  return serverStarting
}

/* ------------------------------------------------------------ UDP 发现 */

function ensureUdp(): Socket {
  if (udp) return udp
  const sock = createSocket({ type: 'udp4', reuseAddr: true })
  udp = sock
  sock.on('error', () => {
    /* 端口被占也不影响本地测试，广播发现会失效 */
  })
  sock.on('message', (buf, rinfo) => {
    const text = buf.toString('utf8')
    if (text.startsWith('MOVIESMX_QUERY:')) {
      const code = text.slice('MOVIESMX_QUERY:'.length).trim()
      cleanExpired()
      if (offer && offer.code === code) {
        const reply = Buffer.from(`MOVIESMX_P2P:${offer.code}:${offer.port}`, 'utf8')
        sock.send(reply, rinfo.port, rinfo.address, () => undefined)
      }
    } else if (text.startsWith('MOVIESMX_P2P:')) {
      const [, code, portRaw] = text.split(':')
      const port = Number(portRaw)
      if (!code || !port) return
      // 收到广播回复：拉一次清单
      void fetchList(rinfo.address, port, code).then((peer) => {
        if (!peer) return
        peers.set(code, peer)
        const list = waiters.get(code)
        if (list) {
          waiters.delete(code)
          for (const fn of list) fn(peer)
        }
      })
    }
  })
  try {
    sock.bind(UDP_PORT, () => {
      try {
        sock.setBroadcast(true)
      } catch {
        /* ignore */
      }
    })
  } catch {
    /* ignore */
  }
  return sock
}

async function fetchList(address: string, port: number, code: string): Promise<Peer | null> {
  try {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), 4000)
    const res = await fetch(`http://${address}:${port}/list?code=${encodeURIComponent(code)}`, { signal: ac.signal })
    clearTimeout(timer)
    if (!res.ok) return null
    const data = (await res.json()) as { name?: string; expiresAt?: number; files?: P2PFile[] }
    if (!Array.isArray(data.files)) return null
    return {
      address,
      port,
      name: data.name || address,
      files: data.files,
      expiresAt: data.expiresAt ?? Date.now() + TTL_MS
    }
  } catch {
    return null
  }
}

/* --------------------------------------------------------------- 对外 */

export async function createP2POffer(): Promise<P2POffer> {
  const files = sharedFiles()
  if (!files.length) return { ok: false, error: '下载目录里还没有已完成的视频，先下载一部再分享' }
  try {
    const port = await ensureServer()
    cleanExpired()
    let code = randomCode()
    while (offer && offer.code === code) code = randomCode()
    const expiresAt = Date.now() + TTL_MS
    const timer = setTimeout(() => {
      if (offer && offer.code === code) offer = null
    }, TTL_MS)
    offer = { code, expiresAt, files, port, timer }
    ensureUdp()
    return {
      ok: true,
      code,
      expiresAt,
      port,
      files: files.map((f) => ({ id: f.id, name: f.name, size: f.size }))
    }
  } catch (e) {
    return { ok: false, error: `开启失败：${(e as Error).message}` }
  }
}

export function p2pStatus(): { active: boolean; code?: string; expiresAt?: number; remaining?: number; files?: P2PFile[] } {
  cleanExpired()
  if (!offer) return { active: false }
  return {
    active: true,
    code: offer.code,
    expiresAt: offer.expiresAt,
    remaining: Math.max(0, Math.floor((offer.expiresAt - Date.now()) / 1000)),
    files: offer.files.map((f) => ({ id: f.id, name: f.name, size: f.size }))
  }
}

export async function resolveP2PCode(codeRaw: string): Promise<P2PPeer> {
  const code = String(codeRaw ?? '').trim()
  if (!CODE_RE.test(code)) return { ok: false, error: '接收码是 6 位数字' }
  cleanExpired()
  // 同一台电脑自己试也能通
  if (offer && offer.code === code) {
    try {
      const res = await fetch(`http://127.0.0.1:${offer.port}/list?code=${code}`)
      if (res.ok) {
        const data = (await res.json()) as { name?: string; files?: P2PFile[] }
        const peer: Peer = {
          address: '127.0.0.1',
          port: offer.port,
          name: data.name || '本机',
          files: data.files ?? [],
          expiresAt: offer.expiresAt
        }
        peers.set(code, peer)
        return { ok: true, name: peer.name, files: peer.files }
      }
    } catch {
      /* 继续走局域网发现 */
    }
  }
  const cached = peers.get(code)
  if (cached && cached.expiresAt > Date.now()) {
    const fresh = await fetchList(cached.address, cached.port, code)
    if (fresh) {
      peers.set(code, fresh)
      return { ok: true, name: fresh.name, files: fresh.files }
    }
    peers.delete(code)
  }
  const sock = ensureUdp()
  const find = new Promise<Peer | null>((resolve) => {
    const list = waiters.get(code) ?? []
    list.push(resolve)
    waiters.set(code, list)
  })
  const msg = Buffer.from(`MOVIESMX_QUERY:${code}`, 'utf8')
  const send = (): void => {
    try {
      sock.send(msg, UDP_PORT, '255.255.255.255', () => undefined)
    } catch {
      /* ignore */
    }
  }
  send()
  const t1 = setTimeout(send, 500)
  const t2 = setTimeout(send, 1100)
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3600))
  const hit = await Promise.race([find, timeout])
  clearTimeout(t1)
  clearTimeout(t2)
  const ws = waiters.get(code)
  if (ws) waiters.delete(code)
  if (!hit) return { ok: false, error: '没找到这个接收码：对方电脑和你在同一局域网吗？接收码 5 分钟内有效' }
  return { ok: true, name: hit.name, files: hit.files }
}

function downloadOne(peer: Peer, code: string, file: P2PFile, dir: string): Promise<string> {
  const safeName = basename(file.name).replace(/[\\/:*?"<>|]/g, ' ') || `file-${file.id}`
  let dest = join(dir, safeName)
  if (existsSync(dest)) {
    const dot = safeName.lastIndexOf('.')
    const stem = dot > 0 ? safeName.slice(0, dot) : safeName
    const ext = dot > 0 ? safeName.slice(dot) : ''
    dest = join(dir, `${stem} (${Date.now().toString(36)})${ext}`)
  }
  const part = dest + '.part'
  return new Promise((resolve, reject) => {
    const url = `http://${peer.address}:${peer.port}/file/${encodeURIComponent(file.id)}?code=${encodeURIComponent(code)}`
    const req = fetch(url)
    req
      .then(async (res) => {
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
        const out = createWriteStream(part)
        const reader = res.body.getReader()
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (value) await new Promise<void>((resolveWrite, rejectWrite) => {
              out.write(Buffer.from(value), (err) => (err ? rejectWrite(err) : resolveWrite()))
            })
          }
          await new Promise<void>((resolveEnd, rejectEnd) => out.end((err?: Error | null) => (err ? rejectEnd(err) : resolveEnd())))
          renameSync(part, dest)
          resolve(dest)
        } catch (e) {
          out.destroy()
          try {
            unlinkSync(part)
          } catch {
            /* ignore */
          }
          reject(e)
        }
      })
      .catch(reject)
  })
}

export async function receiveP2PFiles(codeRaw: string, ids?: string[]): Promise<P2PReceiveResult> {
  const code = String(codeRaw ?? '').trim()
  const peer = peers.get(code)
  if (!peer || peer.expiresAt <= Date.now()) {
    const r = await resolveP2PCode(code)
    if (!r.ok) return { ok: false, error: r.error }
  }
  const p = peers.get(code)
  if (!p) return { ok: false, error: '接收码已失效' }
  const want = p.files.filter((f) => !ids || !ids.length || ids.includes(f.id))
  if (!want.length) return { ok: false, error: '没有可接收的文件' }
  const dir = join(dlDir(), '局域网接收')
  try {
    mkdirSync(dir, { recursive: true })
  } catch (e) {
    return { ok: false, error: `建目录失败：${(e as Error).message}` }
  }
  const saved: string[] = []
  try {
    for (const f of want) {
      saved.push(await downloadOne(p, code, f, dir))
    }
    return { ok: true, saved }
  } catch (e) {
    return { ok: false, error: `传输中断：${(e as Error).message}`, saved }
  }
}

/** 测试/清理用 */
export function stopP2P(): void {
  cleanExpired()
  if (offer?.timer) clearTimeout(offer.timer)
  offer = null
  if (server) {
    server.close()
    server = null
  }
  if (localOnlyServer) {
    localOnlyServer.close()
    localOnlyServer = null
  }
  if (udp) {
    try {
      udp.close()
    } catch {
      /* ignore */
    }
    udp = null
  }
  peers.clear()
}