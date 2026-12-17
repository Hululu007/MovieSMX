import { BrowserWindow, dialog, protocol, shell } from 'electron'
import { createReadStream, existsSync, readdirSync, renameSync, statSync } from 'node:fs'
import { stat as statAsync } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { Readable } from 'node:stream'
import type { LocalFolder, LocalRenameResult, LocalVideo } from '@shared/types'

/**
 * 本地视频走自己的协议 mxfile://，而不是直接 file://。
 * 原因有两个：
 *  1) 播放页在开发模式下是 http://localhost 加载的，Chromium 不让 http 页面读 file://，
 *     用自定义协议开发环境和打包后才是同一套行为；
 *  2) 自己实现 Range，拖进度条、跳到中间才不会把整个文件读进内存。
 */
const SCHEME = 'mxfile'

/** 认作视频的后缀：能拖进软件、能进播放列表 */
export const VIDEO_EXT = [
  '.mp4',
  '.m4v',
  '.mov',
  '.webm',
  '.ogv',
  '.mkv',
  '.avi',
  '.flv',
  '.ts',
  '.m2ts',
  '.wmv',
  '.mpg',
  '.mpeg',
  '.rmvb',
  '.rm',
  '.3gp'
]

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.flv': 'video/x-flv',
  '.ts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.wmv': 'video/x-ms-wmv',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
  '.rmvb': 'application/vnd.rn-realmedia-vbr',
  '.rm': 'application/vnd.rn-realmedia',
  '.3gp': 'video/3gpp',
  /** AI 超分结果图用 mxfile:// 直接预览 */
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg'
}

export function registerLocalScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, bypassCSP: true, stream: true, corsEnabled: true }
    }
  ])
}

export function isVideoFile(p: string): boolean {
  return VIDEO_EXT.includes(extname(p).toLowerCase())
}

/** 本地路径 -> 播放器能用的地址（base64url 塞路径，中文和空格都不用转义） */
export function mediaUrlOf(p: string): string {
  return `${SCHEME}://f/${Buffer.from(resolve(p), 'utf8').toString('base64url')}`
}

function pathOfRequest(rawUrl: string): string {
  try {
    const u = new URL(rawUrl)
    const b64 = decodeURIComponent(u.pathname.replace(/^\/+/, ''))
    return Buffer.from(b64, 'base64url').toString('utf8')
  } catch {
    return ''
  }
}

async function statWithTimeout(file: string, ms: number) {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      statAsync(file),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('stat timeout')), ms)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'Range',
  'access-control-expose-headers': 'Content-Length, Content-Range, Accept-Ranges'
} as const

export function installLocalFiles(): void {
  protocol.handle(SCHEME, async (req) => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS })
    const file = pathOfRequest(req.url)
    if (!file) return new Response('not found', { status: 404, headers: CORS_HEADERS })
    let size = 0
    try {
      // 异步 stat：NAS/网络盘响应慢时不会把主进程卡住
      const st = await statWithTimeout(file, 15000)
      if (!st.isFile()) return new Response('not a file', { status: 400, headers: CORS_HEADERS })
      size = st.size
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return new Response('not found', { status: 404, headers: CORS_HEADERS })
      if ((e as Error).message === 'stat timeout') return new Response('nas timeout', { status: 504, headers: CORS_HEADERS })
      return new Response('read error', { status: 500, headers: CORS_HEADERS })
    }
    const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream'
    const range = (req.headers.get('range') || '').trim()
    const m = /^bytes=(\d*)-(\d*)$/i.exec(range)
    if (m && (m[1] || m[2])) {
      let start = m[1] ? Number(m[1]) : 0
      let end = m[2] ? Number(m[2]) : size - 1
      // "bytes=-500" 这种是「最后 500 字节」
      if (!m[1] && m[2]) {
        start = Math.max(0, size - Number(m[2]))
        end = size - 1
      }
      if (!Number.isFinite(start) || start >= size) {
        return new Response('', { status: 416, headers: { ...CORS_HEADERS, 'content-range': `bytes */${size}` } })
      }
      end = Math.min(Number.isFinite(end) ? end : size - 1, size - 1)
      const stream = Readable.toWeb(createReadStream(file, { start, end })) as unknown as ReadableStream
      return new Response(stream, {
        status: 206,
        headers: {
          ...CORS_HEADERS,
          'content-type': type,
          'content-length': String(end - start + 1),
          'content-range': `bytes ${start}-${end}/${size}`,
          'accept-ranges': 'bytes',
          'cache-control': 'no-store'
        }
      })
    }
    const stream = Readable.toWeb(createReadStream(file)) as unknown as ReadableStream
    return new Response(stream, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        'content-type': type,
        'content-length': String(size),
        'accept-ranges': 'bytes',
        'cache-control': 'no-store'
      }
    })
  })
}

const CN_DIGIT: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
}

function cnNumToArabic(cn: string): number {
  let total = 0
  let cur = 0
  for (const ch of cn) {
    if (ch === '十') {
      total += (cur || 1) * 10
      cur = 0
    } else if (ch === '百') {
      total += (cur || 1) * 100
      cur = 0
    } else if (ch in CN_DIGIT) {
      cur = CN_DIGIT[ch]
    }
  }
  return total + cur
}

/** 「第一集 / 第十二集」也按数字排，不然 zh-CN 会按拼音排成 二、三、一 */
function episodeKey(name: string): string {
  return name.replace(/第([零〇一二两三四五六七八九十百]+)([集话回期季部篇])/g, (_m, cn: string, unit: string) => {
    const n = cnNumToArabic(cn)
    return n > 0 ? `第${String(n).padStart(3, '0')}${unit}` : _m
  })
}

/** 名字按「自然序」排：第2集要排在第10集前面，别按字符串比 */
function naturalCompare(a: string, b: string): number {
  return episodeKey(a).localeCompare(episodeKey(b), 'zh-CN', { numeric: true, sensitivity: 'base' })
}

function toVideo(p: string): LocalVideo | null {
  try {
    const st = statSync(p)
    if (!st.isFile()) return null
    return {
      path: p,
      name: p.split(/[\\/]/).pop() ?? p,
      size: st.size,
      mtime: st.mtimeMs,
      url: mediaUrlOf(p)
    }
  } catch {
    return null
  }
}

/**
 * 扫一个本地目标：给文件就把它当前项、同目录其它视频当播放列表；
 * 给文件夹就取里面第一个视频当当前项。
 */
export function scanLocal(target: string): LocalFolder {
  const path = resolve(target)
  let dir = path
  let current: string | null = null
  try {
    const st = statSync(path)
    if (st.isFile()) {
      current = path
      dir = path.replace(/[\\/][^\\/]+$/, '')
    }
  } catch {
    return { ok: false, error: '这个路径打不开', dir: path, files: [], index: -1, current: null }
  }

  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return { ok: false, error: '这个文件夹读不了', dir, files: [], index: -1, current: null }
  }

  const files = names
    .map((n) => {
      const full = `${dir}\\${n}`
      return isVideoFile(full) ? toVideo(full) : null
    })
    .filter((v): v is LocalVideo => v !== null)
    .sort((a, b) => naturalCompare(a.name, b.name))

  if (!files.length) {
    return { ok: false, error: '这个文件夹里没有能播的视频', dir, files: [], index: -1, current: null }
  }

  let index = 0
  if (current) {
    const hit = files.findIndex((f) => f.path.toLowerCase() === current!.toLowerCase())
    index = hit >= 0 ? hit : 0
  }
  return { ok: true, dir, files, index, current: files[index] }
}

/** 「打开文件」对话框：单选、多选都行，多选时按第一个定位播放列表 */
export async function pickLocal(win: BrowserWindow | null): Promise<LocalFolder | null> {
  const r = await dialog.showOpenDialog(win ?? undefined!, {
    title: '打开本地视频',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '视频文件', extensions: VIDEO_EXT.map((e) => e.slice(1)) },
      { name: '全部文件', extensions: ['*'] }
    ]
  })
  if (r.canceled || !r.filePaths.length) return null
  return scanLocal(r.filePaths[0])
}

export function revealLocal(p: string): void {
  if (!p || !existsSync(p)) return
  shell.showItemInFolder(p)
}

/** Windows 路径里不允许的字符，顺手把 \\ / : * ? " < > | 全挡掉 */
const BAD_NAME = /[\\/:*?"<>|]/

/**
 * 改本地视频的文件名。只动名字、不换目录，也不让重名覆盖别人的文件。
 * 没写后缀就沿用原来的后缀（「第 1 集」这种直接敲就行，不用管 .mp4）。
 */
export function renameLocal(p: string, rawName: string): LocalRenameResult {
  const src = resolve(p)
  if (!existsSync(src)) return { ok: false, error: '这个文件已经不在了' }
  let dir = src.replace(/[\\/][^\\/]+$/, '')
  if (!dir) return { ok: false, error: '这个路径不正常' }

  const oldName = src.slice(dir.length + 1)
  const oldExt = extname(oldName)
  let name = (rawName ?? '').trim()
  if (!name) return { ok: false, error: '名字不能是空的' }
  name = name.replace(/[\\/]+/g, ' ').trim()
  if (BAD_NAME.test(name)) return { ok: false, error: '名字里不能有 \\ / : * ? " < > | 这些字符' }
  if (name === '.' || name === '..') return { ok: false, error: '这个名字不能用' }
  /* 没写后缀就补上原来的：大部分人改名只敲「第1集」 */
  if (!extname(name)) name += oldExt
  if (!isVideoFile(name)) return { ok: false, error: '后缀得是能播的视频格式' }
  if (name === oldName) return { ok: true, path: src, folder: scanLocal(src) }

  const dest = `${dir}\\${name}`
  if (existsSync(dest)) {
    const same =
      dest.toLowerCase() === src.toLowerCase()
    if (!same) return { ok: false, error: `已经有一个叫「${name}」的文件了` }
  }
  try {
    renameSync(src, dest)
  } catch (e) {
    return { ok: false, error: `改不了名：${(e as Error).message}` }
  }
  return { ok: true, path: dest, folder: scanLocal(dest) }
}