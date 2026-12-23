import { net, protocol, shell } from 'electron'
import { spawn } from 'node:child_process'
import type { Dirent } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import type {
  NasBrowseResult,
  NasEntry,
  NasKind,
  NasSearchItem,
  NasSearchResult,
  NasSource,
  NasSourceInput
} from '@shared/types'
import { JsonFile } from './store'
import { openSecret, sealSecret } from './secrets'
import { isVideoFile, mediaUrlOf } from './local'

/**
 * D5 NAS 接入：SMB / WebDAV / OpenList(AList) / Emby / Jellyfin / Plex。
 * - 连接配置存在 data/nas.json，密码/Token 用系统密钥环加密
 * - SMB 走 Windows 的 UNC 路径（net use 认证，本地文件协议直接播放）
 * - OpenList / AList 直接复用它的 WebDAV 接口（/dav/，账号密码与网页端一致），
 *   网盘本身的挂载和登录都在 OpenList 后台完成，播放同样经 mxnas:// 代理
 * - 其余几种走各自的 HTTP API，播放统一经 mxnas:// 代理（带认证头、支持 Range）
 */

interface NasStored extends NasSource {
  secret?: string
}

const store = new JsonFile<NasStored[]>('nas.json', [])
const SCHEME = 'mxnas'

function uid(): string {
  return `nas${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function pub(s: NasStored): NasSource {
  const { secret: _secret, ...rest } = s
  return { ...rest, hasSecret: !!s.secret }
}

function findStored(id: string): NasStored | undefined {
  return store.get().find((s) => s.id === id)
}

export function listNas(): NasSource[] {
  return store.get().map(pub)
}

export function saveNas(input: NasSourceInput): NasSource {
  const kind: NasKind = input.kind
  const id = input.id?.trim() || uid()
  const old = findStored(id)
  const secretPlain = (input.token ?? input.password ?? '').trim()
  let host = (input.host ?? '').trim().replace(/^smb:\/\//i, '').replace(/^[\\/]+/, '')
  let share = (input.share ?? '').trim().replace(/^[\\/]+|[\\/]+$/g, '')
  // 直接粘贴 \\主机\共享名 时自动拆开，免得用户还把整段填在主机里
  if (kind === 'smb' && host.includes('\\')) {
    const cut = host.indexOf('\\')
    const rest = host.slice(cut + 1).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    host = host.slice(0, cut)
    if (!share && rest) share = rest
  }
  const isSmb = kind === 'smb'
  const rawUrl = isSmb ? '' : normalizeHttpUrl(input.url ?? old?.url ?? '')
  const storedUrl = kind === 'openlist' && rawUrl ? openlistBaseFromUrl(rawUrl) : rawUrl
  const username = (input.username ?? '').trim() || undefined
  const next: NasStored = {
    id,
    kind,
    name: (input.name ?? '').trim() || old?.name || defaultName(input),
    host: isSmb && host ? host : undefined,
    share: isSmb && share ? share : undefined,
    path: (input.path ?? '').trim() || undefined,
    url: isSmb ? undefined : storedUrl,
    username,
    hasSecret: false,
    secret: secretPlain ? sealSecret(secretPlain) : old?.secret,
    connected: old?.connected,
    lastError: undefined,
    updatedAt: Date.now()
  }
  if (!next.url && kind !== 'smb') throw new Error('请填写服务地址')
  if (kind === 'openlist') {
    if (!next.username) throw new Error('请填写 OpenList 用户名')
    if (!next.secret) throw new Error('请填写 OpenList 密码')
  }
  if (kind === 'smb' && (!next.host || !next.share)) throw new Error('SMB 需要填写主机和共享文件夹名（不会填可以点「读取共享」）')
  store.update((list) => {
    const hit = list.some((s) => s.id === id)
    return hit ? list.map((s) => (s.id === id ? next : s)) : [...list, next]
  })
  return pub(next)
}

export function removeNas(id: string): NasSource[] {
  store.update((list) => list.filter((s) => s.id !== id))
  return listNas()
}

function defaultName(input: NasSourceInput): string {
  if (input.kind === 'smb') return `SMB · ${input.host ?? ''}${input.share ? '\\' + input.share : ''}`
  const label = input.kind === 'openlist' ? 'OpenList' : input.kind.toUpperCase()
  try {
    return `${label} · ${new URL(normalizeHttpUrl(input.url ?? '')).host}`
  } catch {
    return label
  }
}

function normalizeHttpUrl(raw: string): string {
  let u = (raw ?? '').trim()
  if (!u) return ''
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u
  return u.replace(/\/+$/, '')
}

/** OpenList / AList 后台地址：用户粘贴带 /dav 或 /dav/ 的地址时自动去掉 */
function openlistBaseFromUrl(raw: string): string {
  return normalizeHttpUrl(raw).replace(/\/dav\/?$/i, '')
}

/** OpenList / AList 的 WebDAV 根地址，账号密码和它的网页后台一致 */
function webdavBaseOf(s: NasStored): string {
  const base = normalizeHttpUrl(s.url ?? '')
  if (!base) return ''
  return s.kind === 'openlist' ? `${openlistBaseFromUrl(base)}/dav/` : base
}

/* ------------------------------------------------------------------ SMB */

function smbRoot(s: NasStored): string {
  const host = (s.host ?? '').replace(/^\\+/, '').replace(/\\+$/, '')
  const share = (s.share ?? '').replace(/^[\\/]+|[\\/]+$/g, '')
  if (!host || !share) throw new Error('SMB 地址不完整')
  const base = `\\\\${host}\\${share}`
  const sub = (s.path ?? '').replace(/^[\\/]+|[\\/]+$/g, '')
  return sub ? `${base}\\${sub.replace(/\//g, '\\')}` : base
}

function decodeNetOutput(buf: Buffer): string {
  // 中文 Windows 的 net.exe 按系统代码页（GBK）输出，直接按 utf8 读会变成乱码
  try {
    return new TextDecoder('gbk').decode(buf)
  } catch {
    return buf.toString('utf8')
  }
}

function runNet(args: string[]): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    try {
      const child = spawn('net', args, { windowsHide: true })
      child.stdout.on('data', (d) => chunks.push(Buffer.from(d)))
      child.stderr.on('data', (d) => chunks.push(Buffer.from(d)))
      child.on('error', (e) => resolve({ ok: false, output: e.message }))
      child.on('close', (code) =>
        resolve({ ok: code === 0, output: decodeNetOutput(Buffer.concat(chunks)).trim() })
      )
    } catch (e) {
      resolve({ ok: false, output: (e as Error).message })
    }
  })
}

export async function listSmbShares(
  hostInput: string
): Promise<{ ok: boolean; shares: { name: string; comment?: string }[]; error?: string }> {
  let host = (hostInput ?? '').trim().replace(/^smb:\/\//i, '').replace(/^[\\/]+/, '').replace(/[\\/].*$/, '')
  if (!host) return { ok: false, shares: [], error: '请先填写主机地址（例如 192.168.31.92）' }
  if (process.platform !== 'win32') return { ok: false, shares: [], error: '自动读取共享文件夹目前只支持 Windows' }
  const r = await runNet(['view', `\\\\${host}`])
  if (!r.ok) {
    const line = r.output
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(-1)[0]
    return { ok: false, shares: [], error: line ? `读取共享失败：${line.slice(0, 140)}` : '读取共享失败，请检查主机地址和网络' }
  }
  const shares: { name: string; comment?: string }[] = []
  let inList = false
  for (const line of r.output.split(/\r?\n/)) {
    if (/^-{3,}/.test(line.trim())) {
      inList = true
      continue
    }
    if (!inList) continue
    const m = /^(.+?)\s{2,}(Disk|Print|IPC)\b(.*)$/.exec(line)
    if (!m) continue
    const name = m[1].trim()
    if (!name || name.endsWith('$')) continue
    const comment = m[3].trim()
    shares.push(comment ? { name, comment } : { name })
  }
  if (!shares.length) return { ok: false, shares: [], error: '没有读到共享文件夹，请确认 NAS 上已开启 SMB 并建了共享文件夹' }
  return { ok: true, shares }
}

async function smbAuth(s: NasStored): Promise<void> {
  if (process.platform !== 'win32') throw new Error('SMB 直连目前只支持 Windows')
  const secret = openSecret(s.secret ?? '')
  if (!s.username && !secret) return
  const args = ['use', smbRoot(s)]
  if (s.username) args.push(`/user:${s.username}`)
  if (secret) args.push(secret)
  const r = await runNet(args)
  // 1219 表示已有不同凭据的连接；1219 或成功都继续尝试读目录
  if (!r.ok && !/1219/.test(r.output)) {
    throw new Error(`SMB 认证失败${r.output ? `：${r.output.slice(0, 120)}` : ''}`)
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++
      if (i >= items.length) return
      out[i] = await fn(items[i]!)
    }
  })
  await Promise.all(workers)
  return out
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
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

const smbInflight = new Map<string, Promise<NasBrowseResult>>()

function smbBrowseOnce(s: NasStored, id: string): Promise<NasBrowseResult> {
  const key = `${s.id}|${id}`
  const old = smbInflight.get(key)
  if (old) return old
  const p = smbBrowse(s, id).finally(() => {
    if (smbInflight.get(key) === p) smbInflight.delete(key)
  })
  smbInflight.set(key, p)
  return p
}

async function smbBrowse(s: NasStored, id: string): Promise<NasBrowseResult> {
  const root = smbRoot(s)
  const rel = (id ?? '').replace(/^[\\/]+|[\\/]+$/g, '')
  const dir = rel ? `${root}\\${rel.replace(/\//g, '\\')}` : root
  let dirents: Dirent[]
  try {
    // 异步 + withFileTypes：读 NAS 不阻塞 Electron 主进程，也不用给每个文件都发一次 stat
    dirents = await readdir(dir, { withFileTypes: true })
  } catch (e) {
    const err = e as NodeJS.ErrnoException
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      return { ok: false, entries: [], error: `找不到共享路径：${dir}` }
    }
    return { ok: false, entries: [], error: `读取 NAS 目录失败：${err.code || err.message || '网络异常'}` }
  }
  const entries: NasEntry[] = []
  const toStat: { name: string; full: string }[] = []
  for (const d of dirents) {
    const name = d.name
    if (!name || name.startsWith('$') || name === 'System Volume Information') continue
    const full = `${dir}\\${name}`
    if (d.isDirectory()) {
      entries.push({ id: rel ? `${rel}/${name}` : name, name, type: 'folder' })
    } else if (d.isFile()) {
      // 非视频文件不再 stat，慢速 NAS 上能省掉大量不必要的网络往返
      if (isVideoFile(name)) toStat.push({ name, full })
    } else {
      // 个别 SMB/DFS 会返回未知类型，再异步 stat 兜底
      toStat.push({ name, full })
    }
  }
  const stats = await mapLimit(toStat, 6, async (item) => {
    try {
      return { ...item, st: await stat(item.full) }
    } catch {
      return { ...item, st: null }
    }
  })
  for (const { name, full, st } of stats) {
    if (!st) continue
    if (st.isDirectory()) {
      entries.push({ id: rel ? `${rel}/${name}` : name, name, type: 'folder' })
    } else if (st.isFile() && isVideoFile(name)) {
      entries.push({
        id: full,
        name,
        type: 'video',
        size: st.size,
        mtime: st.mtimeMs,
        url: mediaUrlOf(full)
      })
    }
  }
  return { ok: true, entries: sortEntries(entries), title: root }
}

/* --------------------------------------------------------- 通用 HTTP 工具 */

function basicAuth(s: NasStored): Record<string, string> {
  const secret = openSecret(s.secret ?? '')
  if (!s.username && !secret) return {}
  return { authorization: 'Basic ' + Buffer.from(`${s.username ?? ''}:${secret}`, 'utf8').toString('base64') }
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 15000): Promise<Response> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), ms)
  try {
    return await net.fetch(url, { ...init, signal: ac.signal })
  } finally {
    clearTimeout(timer)
  }
}

function sortEntries(list: NasEntry[]): NasEntry[] {
  return list.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' })
  })
}

/* --------------------------------------------------------------- WebDAV */

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCharCode(Number(d)))
}

function tagText(xml: string, tag: string): string {
  const m = new RegExp(`<[^>]*${tag}[^>]*>([\\s\\S]*?)<\\/[^>]*${tag}>`, 'i').exec(xml)
  return m ? decodeXml(m[1]!).trim() : ''
}

async function webdavBrowse(s: NasStored, id: string): Promise<NasBrowseResult> {
  const base = webdavBaseOf(s)
  const label = s.kind === 'openlist' ? 'OpenList' : 'WebDAV'
  if (!base) return { ok: false, entries: [], error: `${label} 地址为空` }
  const folderUrl = id || base
  let res: Response
  try {
    res = await fetchWithTimeout(folderUrl, {
      method: 'PROPFIND',
      headers: {
        ...basicAuth(s),
        depth: '1',
        'content-type': 'application/xml; charset=utf-8'
      },
      body: '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:resourcetype/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>'
    })
  } catch (e) {
    const msg = (e as Error)?.name === 'AbortError' ? '连接超时' : (e as Error)?.message || '网络不通'
    return { ok: false, entries: [], error: `${label} 连接失败：${msg}` }
  }
  if (!res.ok && res.status !== 207) {
    if (s.kind === 'openlist') {
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          entries: [],
          error: `OpenList 登录失败（HTTP ${res.status}）：账号或密码不对，或该账号没开「WebDAV 读取」权限`
        }
      }
      if (res.status === 404) {
        return { ok: false, entries: [], error: 'OpenList 地址不对（HTTP 404）：填后台首页地址即可，例如 http://127.0.0.1:5244' }
      }
    }
    return { ok: false, entries: [], error: `${label} 返回 HTTP ${res.status}` }
  }
  const xml = await res.text()
  const blocks = xml.match(/<[^>]*response[^>]*>[\s\S]*?<\/[^>]*response>/gi) ?? []
  const folderKey = new URL(folderUrl).pathname.replace(/\/+$/, '')
  const entries: NasEntry[] = []
  for (const block of blocks) {
    const href = tagText(block, 'href')
    if (!href) continue
    let abs: string
    try {
      abs = new URL(href, folderUrl).toString()
    } catch {
      continue
    }
    const u = new URL(abs)
    if (u.pathname.replace(/\/+$/, '') === folderKey) continue
    const isDir = /<[^>]*collection[\s/>]/i.test(block)
    const name = tagText(block, 'displayname') || decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '')
    if (isDir) {
      entries.push({ id: abs.endsWith('/') ? abs : abs + '/', name, type: 'folder' })
    } else {
      const cleanPath = decodeURIComponent(u.pathname)
      if (!isVideoFile(cleanPath)) continue
      const size = Number(tagText(block, 'getcontentlength')) || 0
      const lm = Date.parse(tagText(block, 'getlastmodified'))
      entries.push({
        id: abs,
        name,
        type: 'video',
        size: size || undefined,
        mtime: Number.isFinite(lm) ? lm : undefined,
        url: nasStreamUrl(s.id, abs)
      })
    }
  }
  return { ok: true, entries: sortEntries(entries), title: folderUrl }
}

/* ---------------------------------------------------- Emby / Jellyfin */

function mediaBase(s: NasStored): string {
  return normalizeHttpUrl(s.url ?? '')
}

function embyHeaders(token?: string): Record<string, string> {
  const h: Record<string, string> = {
    accept: 'application/json',
    'x-emby-authorization': `MediaBrowser Client="MovieSMX", Device="Windows", DeviceId="moviesmx-desktop", Version="1.2.2"`
  }
  if (token) h['x-emby-token'] = token
  return h
}

async function mediaToken(s: NasStored): Promise<{ token: string; userId: string }> {
  const base = mediaBase(s)
  const secret = openSecret(s.secret ?? '')
  if (!base) throw new Error('服务地址为空')
  if (!secret) throw new Error('需要填写密码或 API Key')
  if (!s.username) {
    // 只填了 API Key：拿第一个用户当当前用户
    const r = await fetchWithTimeout(`${base}/Users`, { headers: embyHeaders(secret) })
    if (!r.ok) throw new Error(`API Key 无效：HTTP ${r.status}`)
    const list = (await r.json()) as { Id?: string }[]
    const userId = Array.isArray(list) && list[0]?.Id ? list[0].Id : ''
    if (!userId) throw new Error('没找到可用用户')
    return { token: secret, userId }
  }
  const r = await fetchWithTimeout(`${base}/Users/AuthenticateByName`, {
    method: 'POST',
    headers: { ...embyHeaders(), 'content-type': 'application/json' },
    body: JSON.stringify({ Username: s.username, Pw: secret })
  })
  if (!r.ok) throw new Error(`登录失败：HTTP ${r.status}`)
  const data = (await r.json()) as { AccessToken?: string; User?: { Id?: string } }
  if (!data.AccessToken || !data.User?.Id) throw new Error('登录成功但没返回 Token')
  return { token: data.AccessToken, userId: data.User.Id }
}

async function mediaBrowse(s: NasStored, id: string): Promise<NasBrowseResult> {
  const base = mediaBase(s)
  const { token, userId } = await mediaToken(s)
  const qp = `api_key=${encodeURIComponent(token)}`
  const FOLDER_TYPES = new Set(['CollectionFolder', 'Folder', 'Series', 'Season', 'BoxSet', 'UserView', 'ChannelFolderItem'])
  const VIDEO_TYPES = new Set(['Movie', 'Episode', 'Video', 'MusicVideo', 'Trailer', 'TvChannelVideo'])
  let url: string
  if (!id) {
    url = `${base}/Users/${encodeURIComponent(userId)}/Views?${qp}`
  } else if (id.startsWith('series:')) {
    // 剧集：按季展开
    url = `${base}/Shows/${encodeURIComponent(id.slice(7))}/Seasons?UserId=${encodeURIComponent(userId)}&${qp}`
  } else {
    url = `${base}/Users/${encodeURIComponent(userId)}/Items?ParentId=${encodeURIComponent(id)}&Recursive=false&IncludeItemTypes=Folder,Movie,Series,Season,Episode,Video,MusicVideo&Fields=MediaSources,ProductionYear&${qp}`
  }
  const r = await fetchWithTimeout(url, { headers: embyHeaders(token) })
  if (!r.ok) throw new Error(`读取媒体库失败：HTTP ${r.status}`)
  const data = (await r.json()) as {
    Items?: { Id?: string; Name?: string; Type?: string; ProductionYear?: number; MediaSources?: { Size?: number }[] }[]
  }
  const entries: NasEntry[] = []
  for (const it of data.Items ?? []) {
    const itemId = it.Id ?? ''
    const name = it.Name ?? itemId
    const type = it.Type ?? ''
    if (FOLDER_TYPES.has(type) || type === 'Series' || type === 'Season') {
      entries.push({ id: type === 'Series' ? `series:${itemId}` : itemId, name, type: 'folder' })
    } else if (VIDEO_TYPES.has(type)) {
      const direct = `${base}/Videos/${encodeURIComponent(itemId)}/stream?Static=true&${qp}`
      entries.push({
        id: itemId,
        name,
        type: 'video',
        size: it.MediaSources?.[0]?.Size || undefined,
        url: nasStreamUrl(s.id, direct)
      })
    }
  }
  return { ok: true, entries: sortEntries(entries), title: s.name }
}

/* --------------------------------------------------------------- Plex */

function plexHeaders(token: string): Record<string, string> {
  return { accept: 'application/json', 'x-plex-token': token }
}

async function plexJson(url: string, token: string): Promise<{ MediaContainer?: Record<string, unknown> }> {
  const r = await fetchWithTimeout(url, { headers: plexHeaders(token) })
  if (!r.ok) throw new Error(`Plex 返回 HTTP ${r.status}`)
  const text = await r.text()
  try {
    return JSON.parse(text) as { MediaContainer?: Record<string, unknown> }
  } catch {
    throw new Error('Plex 没有返回 JSON（确认地址和 Token）')
  }
}

function plexArr(mc: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const v = mc[key]
  if (Array.isArray(v)) return v as Record<string, unknown>[]
  if (v && typeof v === 'object') return [v as Record<string, unknown>]
  return []
}

async function plexBrowse(s: NasStored, id: string): Promise<NasBrowseResult> {
  const base = normalizeHttpUrl(s.url ?? '')
  const token = openSecret(s.secret ?? '')
  if (!base || !token) throw new Error('Plex 需要地址和 Token')
  const entries: NasEntry[] = []
  if (!id) {
    const data = await plexJson(`${base}/library/sections?X-Plex-Token=${encodeURIComponent(token)}`, token)
    for (const d of plexArr(data.MediaContainer ?? {}, 'Directory')) {
      const key = String(d.key ?? '')
      entries.push({ id: `section:${key}`, name: String(d.title ?? '媒体库'), type: 'folder' })
    }
  } else if (id.startsWith('section:')) {
    const key = id.slice(8)
    const data = await plexJson(
      `${base}/library/sections/${encodeURIComponent(key)}/all?includeMedia=1&X-Plex-Token=${encodeURIComponent(token)}`,
      token
    )
    for (const m of plexArr(data.MediaContainer ?? {}, 'Metadata')) {
      const rk = String(m.ratingKey ?? m.key ?? '')
      const type = String(m.type ?? '')
      const name = String(m.title ?? rk)
      const media = Array.isArray(m.Media) ? (m.Media as Record<string, unknown>[]) : []
      const partKey = media[0]?.Part
        ? String((Array.isArray(media[0].Part) ? (media[0].Part as Record<string, unknown>[])[0]?.key : (media[0].Part as Record<string, unknown>).key) ?? '')
        : ''
      if ((type === 'movie' || type === 'episode') && partKey) {
        entries.push({
          id: rk,
          name,
          type: 'video',
          url: nasStreamUrl(s.id, `${base}${partKey}`)
        })
      } else {
        entries.push({ id: `meta:${rk}`, name, type: 'folder' })
      }
    }
  } else if (id.startsWith('meta:')) {
    const key = id.slice(5)
    const data = await plexJson(`${base}/library/metadata/${encodeURIComponent(key)}/children?X-Plex-Token=${encodeURIComponent(token)}`, token)
    for (const m of plexArr(data.MediaContainer ?? {}, 'Metadata')) {
      const rk = String(m.ratingKey ?? m.key ?? '')
      const name = String(m.title ?? rk)
      const media = Array.isArray(m.Media) ? (m.Media as Record<string, unknown>[]) : []
      const partKey = media[0]?.Part
        ? String((Array.isArray(media[0].Part) ? (media[0].Part as Record<string, unknown>[])[0]?.key : (media[0].Part as Record<string, unknown>).key) ?? '')
        : ''
      if (partKey) entries.push({ id: rk, name, type: 'video', url: nasStreamUrl(s.id, `${base}${partKey}`) })
      else entries.push({ id: `meta:${rk}`, name, type: 'folder' })
    }
  }
  return { ok: true, entries: sortEntries(entries), title: s.name }
}

/* --------------------------------------------------------- NAS 内搜索 */

const SEARCH_LIMIT = 60
const SEARCH_DEADLINE = 12000

function searchHit(name: string, q: string): boolean {
  return name.toLowerCase().includes(q)
}

function skipSearchDir(name: string): boolean {
  return /^\$|^@|^#/.test(name) || /^(System Volume Information|Recycler|RECYCLER|\.Trash)/i.test(name)
}

function searchItemOf(
  s: NasStored,
  name: string,
  id: string,
  url: string,
  folder?: string
): NasSearchItem {
  return {
    id,
    name,
    type: 'video',
    url,
    sourceId: s.id,
    sourceName: s.name,
    sourceKind: s.kind,
    folder: folder || undefined
  }
}

async function searchSmb(s: NasStored, q: string): Promise<NasSearchItem[]> {
  if (process.platform !== 'win32') throw new Error('SMB 直连目前只支持 Windows')
  await smbAuth(s)
  const root = smbRoot(s)
  const results: NasSearchItem[] = []
  const queue: { rel: string; depth: number }[] = [{ rel: (s.path ?? '').replace(/^[\\/]+|[\\/]+$/g, '').replace(/\//g, '\\'), depth: 0 }]
  const deadline = Date.now() + SEARCH_DEADLINE
  let visited = 0
  while (queue.length && results.length < SEARCH_LIMIT && visited < 180 && Date.now() < deadline) {
    const cur = queue.shift()!
    visited += 1
    const dir = cur.rel ? `${root}\\${cur.rel}` : root
    let dirents: Dirent[]
    try {
      dirents = await withTimeout(readdir(dir, { withFileTypes: true }), 6000, '读取目录超时')
    } catch {
      continue
    }
    for (const d of dirents) {
      const name = d.name
      if (!name || skipSearchDir(name)) continue
      const rel = cur.rel ? `${cur.rel}\\${name}` : name
      if (d.isDirectory()) {
        if (cur.depth < 6 && queue.length < 160) queue.push({ rel, depth: cur.depth + 1 })
        continue
      }
      if (!isVideoFile(name)) continue
      if (!searchHit(name, q)) continue
      const full = `${dir}\\${name}`
      results.push(searchItemOf(s, name, full, mediaUrlOf(full), cur.rel))
      if (results.length >= SEARCH_LIMIT) break
    }
  }
  return results
}

async function searchWebdav(s: NasStored, q: string): Promise<NasSearchItem[]> {
  const root = webdavBaseOf(s)
  if (!root) throw new Error(s.kind === 'openlist' ? 'OpenList 地址为空' : 'WebDAV 地址为空')
  const start = s.path ? `${root.replace(/\/+$/, '')}/${s.path.replace(/^\/+|\/+$/g, '')}/` : root
  const results: NasSearchItem[] = []
  const queue: { id: string; depth: number }[] = [{ id: start, depth: 0 }]
  const deadline = Date.now() + SEARCH_DEADLINE
  let visited = 0
  while (queue.length && results.length < SEARCH_LIMIT && visited < 60 && Date.now() < deadline) {
    const cur = queue.shift()!
    visited += 1
    let res: NasBrowseResult
    try {
      res = await withTimeout(webdavBrowse(s, cur.id), 8000, '读取 WebDAV 超时')
    } catch {
      continue
    }
    if (!res.ok) continue
    for (const e of res.entries) {
      if (e.type === 'folder') {
        if (cur.depth < 6 && queue.length < 60) queue.push({ id: e.id, depth: cur.depth + 1 })
        continue
      }
      if (e.type !== 'video' || !e.url || !searchHit(e.name, q)) continue
      let folder = ''
      try {
        folder = decodeURIComponent(new URL(cur.id).pathname).replace(/^\/+|\/+$/g, '')
      } catch {
        folder = cur.id
      }
      results.push(searchItemOf(s, e.name, e.id, e.url, folder))
      if (results.length >= SEARCH_LIMIT) break
    }
  }
  return results
}

async function searchMedia(s: NasStored, q: string): Promise<NasSearchItem[]> {
  const base = mediaBase(s)
  const { token, userId } = await mediaToken(s)
  const qp = `api_key=${encodeURIComponent(token)}`
  const param = new URLSearchParams({
    Recursive: 'true',
    IncludeItemTypes: 'Movie,Episode,Video,MusicVideo',
    SearchTerm: q,
    Limit: '40',
    Fields: 'MediaSources'
  })
  const url = `${base}/Users/${encodeURIComponent(userId)}/Items?${param.toString()}&${qp}`
  const r = await fetchWithTimeout(url, { headers: embyHeaders(token) }, 12000)
  if (!r.ok) throw new Error(`读取媒体库失败：HTTP ${r.status}`)
  const data = (await r.json()) as {
    Items?: {
      Id?: string
      Name?: string
      Type?: string
      SeriesName?: string
      SeasonName?: string
      MediaSources?: { Size?: number }[]
    }[]
  }
  const out: NasSearchItem[] = []
  for (const it of data.Items ?? []) {
    const itemId = String(it.Id ?? '')
    if (!itemId) continue
    const type = it.Type ?? ''
    if (!['Movie', 'Episode', 'Video', 'MusicVideo', 'Trailer', 'TvChannelVideo'].includes(type)) continue
    const direct = `${base}/Videos/${encodeURIComponent(itemId)}/stream?Static=true&${qp}`
    const folder = [it.SeriesName, it.SeasonName].filter(Boolean).join(' / ')
    const item = searchItemOf(s, it.Name || itemId, itemId, nasStreamUrl(s.id, direct), folder)
    item.size = it.MediaSources?.[0]?.Size || undefined
    out.push(item)
  }
  return out
}

function plexPartKey(m: Record<string, unknown>): string {
  const media = Array.isArray(m.Media) ? (m.Media as Record<string, unknown>[]) : []
  const first = media[0]
  const part = first?.Part
  if (!part) return ''
  if (Array.isArray(part)) return String((part[0] as Record<string, unknown> | undefined)?.key ?? '')
  return String((part as Record<string, unknown>).key ?? '')
}

async function searchPlex(s: NasStored, q: string): Promise<NasSearchItem[]> {
  const base = normalizeHttpUrl(s.url ?? '')
  const token = openSecret(s.secret ?? '')
  if (!base || !token) throw new Error('Plex 需要地址和 Token')
  const data = await plexJson(
    `${base}/search?query=${encodeURIComponent(q)}&X-Plex-Token=${encodeURIComponent(token)}`,
    token
  )
  const mc = data.MediaContainer ?? {}
  const metas: Record<string, unknown>[] = [...plexArr(mc, 'Metadata')]
  for (const hub of [...plexArr(mc, 'Hub')]) {
    metas.push(...plexArr(hub, 'Metadata'))
  }
  const out: NasSearchItem[] = []
  const seen = new Set<string>()
  for (const m of metas) {
    const type = String(m.type ?? '')
    if (type !== 'movie' && type !== 'episode') continue
    const partKey = plexPartKey(m)
    if (!partKey) continue
    const id = String(m.ratingKey ?? m.key ?? partKey)
    if (seen.has(id)) continue
    seen.add(id)
    const name = String(m.title ?? id)
    const folder = [m.grandparentTitle, m.parentTitle].filter(Boolean).join(' / ')
    out.push(searchItemOf(s, name, id, nasStreamUrl(s.id, `${base}${partKey}`), folder))
    if (out.length >= 40) break
  }
  return out
}

export async function searchNas(query = ''): Promise<NasSearchResult> {
  const raw = String(query ?? '').trim()
  const q = raw.toLowerCase()
  const list = store.get()
  if (!q) return { ok: true, items: [], sources: list.length }
  if (!list.length) return { ok: true, items: [], sources: 0 }

  const results: NasSearchItem[] = []
  const errors: string[] = []
  const settled = await Promise.allSettled(
    list.map(async (s) => {
      if (s.kind === 'smb') return withTimeout(searchSmb(s, q), SEARCH_DEADLINE + 3000, '搜索超时')
      if (s.kind === 'webdav' || s.kind === 'openlist') {
        return withTimeout(searchWebdav(s, q), SEARCH_DEADLINE + 3000, '搜索超时')
      }
      if (s.kind === 'emby' || s.kind === 'jellyfin') {
        return withTimeout(searchMedia(s, q), 15000, '搜索超时')
      }
      return withTimeout(searchPlex(s, q), 15000, '搜索超时')
    })
  )
  settled.forEach((r, i) => {
    const s = list[i]!
    if (r.status === 'fulfilled') {
      results.push(...r.value)
      if (r.value.length) {
        store.update((all) => all.map((x) => (x.id === s.id ? { ...x, connected: true, lastError: undefined } : x)))
      }
    } else {
      const reason = r.reason as Error | undefined
      const msg = reason?.name === 'AbortError' ? '连接超时' : reason?.message || '搜索失败'
      errors.push(`${s.name}：${msg}`)
    }
  })

  const seen = new Set<string>()
  const unique = results.filter((it) => {
    const key = `${it.sourceId}|${it.id}|${it.url ?? ''}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  unique.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' }))
  return { ok: true, items: unique.slice(0, 100), sources: list.length, errors: errors.length ? errors : undefined }
}

/* --------------------------------------------------------------- 对外 */

export async function browseNas(sourceId: string, id = ''): Promise<NasBrowseResult> {
  const s = findStored(sourceId)
  if (!s) return { ok: false, entries: [], error: '这个 NAS 连接不存在' }
  try {
    let res: NasBrowseResult
    if (s.kind === 'smb') {
      await smbAuth(s)
      res = await withTimeout(smbBrowseOnce(s, id), 20000, '读取 NAS 目录超时（网速太慢或连接已断开）')
    } else if (s.kind === 'webdav' || s.kind === 'openlist') {
      res = await webdavBrowse(s, id)
    } else if (s.kind === 'emby' || s.kind === 'jellyfin') {
      res = await mediaBrowse(s, id)
    } else {
      res = await plexBrowse(s, id)
    }
    if (res.ok) {
      store.update((list) => list.map((x) => (x.id === s.id ? { ...x, connected: true, lastError: undefined } : x)))
    } else {
      store.update((list) => list.map((x) => (x.id === s.id ? { ...x, connected: false, lastError: res.error } : x)))
    }
    return res
  } catch (e) {
    const msg = (e as Error).name === 'AbortError' ? '连接超时' : (e as Error).message || '连接失败'
    store.update((list) => list.map((x) => (x.id === s.id ? { ...x, connected: false, lastError: msg } : x)))
    return { ok: false, entries: [], error: msg }
  }
}

export async function testNas(input: NasSourceInput): Promise<{ ok: boolean; error?: string }> {
  // 没传 id 也允许先测：临时存一条，测完不是持久化（用 id 编辑时沿用旧 secret）
  if (input.id && findStored(input.id)) {
    const before = JSON.stringify(listNas())
    const saved = saveNas(input)
    const r = await browseNas(saved.id, '')
    if (!r.ok) {
      // 保留用户输入但标记错误；不回滚，方便直接修
      return { ok: false, error: r.error }
    }
    void before
    return { ok: true }
  }
  const saved = saveNas(input)
  const r = await browseNas(saved.id, '')
  if (!r.ok) {
    // 测试失败的新连接不留下垃圾记录
    removeNas(saved.id)
    return { ok: false, error: r.error }
  }
  return { ok: true }
}

/* ----------------------------------------------------- 播放代理 mxnas:// */

export function nasStreamUrl(sourceId: string, targetUrl: string): string {
  return `${SCHEME}://stream/${encodeURIComponent(sourceId)}/${Buffer.from(targetUrl, 'utf8').toString('base64url')}`
}

export function registerNasScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, bypassCSP: true, stream: true }
    }
  ])
}

export function installNasProtocol(): void {
  protocol.handle(SCHEME, async (req) => {
    try {
      const u = new URL(req.url)
      const segs = u.pathname.replace(/^\/+/, '').split('/')
      const sourceId = decodeURIComponent(segs[0] ?? '')
      const target = Buffer.from(segs[1] ?? '', 'base64url').toString('utf8')
      const s = findStored(sourceId)
      if (!s || !/^https?:\/\//i.test(target)) return new Response('not found', { status: 404 })
      const headers: Record<string, string> = {}
      const range = req.headers.get('range')
      if (range) headers.range = range
      if (s.kind === 'webdav' || s.kind === 'openlist') Object.assign(headers, basicAuth(s))
      if (s.kind === 'emby' || s.kind === 'jellyfin') {
        const token = openSecret(s.secret ?? '')
        if (s.username) {
          try {
            const { token: tk } = await mediaToken(s)
            headers['x-emby-token'] = tk
          } catch {
            if (token) headers['x-emby-token'] = token
          }
        } else if (token) headers['x-emby-token'] = token
      }
      if (s.kind === 'plex') {
        const token = openSecret(s.secret ?? '')
        if (token) headers['x-plex-token'] = token
      }
      const method = req.method === 'HEAD' ? 'HEAD' : 'GET'
      const res = await fetch(target, { method, headers })
      if (!res.ok && res.status !== 206) return new Response(`upstream ${res.status}`, { status: res.status })
      const outHeaders = new Headers()
      for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
        const v = res.headers.get(k)
        if (v) outHeaders.set(k, v)
      }
      if (!outHeaders.has('content-type')) {
        const ext = extname(new URL(target).pathname).toLowerCase()
        const guess: Record<string, string> = {
          '.mp4': 'video/mp4',
          '.m4v': 'video/mp4',
          '.webm': 'video/webm',
          '.mkv': 'video/x-matroska',
          '.mov': 'video/quicktime',
          '.ts': 'video/mp2t',
          '.flv': 'video/x-flv'
        }
        outHeaders.set('content-type', guess[ext] ?? 'application/octet-stream')
      }
      outHeaders.set('cache-control', 'no-store')
      return new Response(method === 'HEAD' ? null : res.body, { status: res.status, headers: outHeaders })
    } catch (e) {
      return new Response(String((e as Error).message ?? 'proxy error'), { status: 502 })
    }
  })
}

export function revealNasPath(p: string): void {
  if (p) shell.showItemInFolder(p)
}