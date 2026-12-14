import { app } from 'electron'
import { execFile } from 'child_process'
import { promisify } from 'util'
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync
} from 'fs'
import path from 'path'
import type { FfState } from '@shared/types'

/*
 * FFmpeg 按需安装。
 *
 * 只有「m3u8 分片流」下下来要合成一个 mp4 时才用得到它，而一个静态版 ffmpeg 解压后
 * 80MB 上下，塞进安装包会让所有人都白下 —— 所以发版不带，第一次点下载时问一句再装。
 * 装的位置在 data\profile\ffmpeg 里（跟设置、缓存放一起），卸载软件时一起删掉。
 *
 * 包源用 npmmirror 上的 @ffmpeg-installer/win32-x64（就是一份静态编译的 ffmpeg.exe），
 * .tgz 用 Windows 自带的 tar 解，不额外引第三方解压库。
 */

const PKG = '@ffmpeg-installer/win32-x64'
const VER = '4.1.0'
const MIRRORS = [
  `https://registry.npmmirror.com/${PKG}/-/${PKG.split('/')[1]}-${VER}.tgz`,
  `https://registry.npmjs.org/${PKG}/-/${PKG.split('/')[1]}-${VER}.tgz`
]

const runFile = promisify(execFile)

let state: FfState = { installed: false, installing: false }

export function ffDir(): string {
  return path.join(app.getPath('userData'), 'ffmpeg')
}

export function ffexe(): string {
  return path.join(ffDir(), 'ffmpeg.exe')
}

export function ffState(): FfState {
  const exe = ffexe()
  if (existsSync(exe)) {
    let size = 0
    try {
      size = statSync(exe).size
    } catch {
      /* 读不到大小不影响用 */
    }
    state = { installed: true, path: exe, size, installing: false }
  } else if (!state.installing) {
    state = { installed: false, installing: false }
  }
  return { ...state }
}

/** 装好了就把路径给出来，没装返回空串 */
export function ffPath(): string {
  const exe = ffexe()
  return existsSync(exe) ? exe : ''
}

type Progress = (p: { progress: number; note?: string }) => void

async function fetchTo(url: string, dest: string, onProgress: Progress): Promise<void> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 120000)
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'MovieSMX' }
    })
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
    const total = Number(res.headers.get('content-length') ?? 0)
    const ws = createWriteStream(dest)
    let got = 0
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        got += value.byteLength
        if (!ws.write(Buffer.from(value))) {
          await new Promise<void>((r) => ws.once('drain', () => r()))
        }
        if (total > 0) onProgress({ progress: Math.min(99, Math.round((got / total) * 100)) })
      }
    }
    await new Promise<void>((resolve, reject) => {
      ws.end(() => resolve())
      ws.on('error', reject)
    })
  } finally {
    clearTimeout(timer)
  }
}

function findExe(dir: string, depth = 0): string {
  if (depth > 4) return ''
  let items: string[] = []
  try {
    items = readdirSync(dir)
  } catch {
    return ''
  }
  for (const it of items) {
    const p = path.join(dir, it)
    let isDir = false
    try {
      isDir = statSync(p).isDirectory()
    } catch {
      continue
    }
    if (isDir) {
      const hit = findExe(p, depth + 1)
      if (hit) return hit
    } else if (it.toLowerCase() === 'ffmpeg.exe') {
      return p
    }
  }
  return ''
}

export async function ffInstall(onProgress: Progress): Promise<FfState> {
  if (ffPath()) return ffState()
  if (state.installing) return { ...state }
  state = { installed: false, installing: true, progress: 0 }

  const work = path.join(app.getPath('temp'), `smx-ffmpeg-${Date.now()}`)
  const tgz = path.join(work, 'ff.tgz')
  const out = path.join(work, 'x')
  try {
    mkdirSync(work, { recursive: true })
    mkdirSync(out, { recursive: true })
    let lastErr = ''
    let ok = false
    for (const m of MIRRORS) {
      try {
        onProgress({ progress: 0, note: '正在下载 FFmpeg（约 30MB）' })
        await fetchTo(m, tgz, (p) => {
          onProgress({ progress: Math.round(p.progress * 0.8) })
          state.progress = Math.round(p.progress * 0.8)
          state.installing = true
        })
        ok = true
        break
      } catch (e) {
        lastErr = String((e as Error).message ?? e)
      }
    }
    if (!ok) throw new Error(`下载失败：${lastErr || '网络不通'}`)

    onProgress({ progress: 82, note: '正在解压' })
    state.progress = 82
    await runFile('tar', ['-xzf', tgz, '-C', out], { timeout: 120000 })
    const exe = findExe(out)
    if (!exe) throw new Error('包里没找到 ffmpeg.exe')

    mkdirSync(ffDir(), { recursive: true })
    copyFileSync(exe, ffexe())
    onProgress({ progress: 100 })
    state = { installed: true, path: ffexe(), installing: false, progress: 100 }
    try {
      state.size = statSync(ffexe()).size
    } catch {
      /* 无所谓 */
    }
    return { ...state }
  } catch (e) {
    state = { installed: false, installing: false, error: String((e as Error).message ?? e) }
    throw e
  } finally {
    try {
      rmSync(work, { recursive: true, force: true })
    } catch {
      /* 临时文件删不掉不碍事 */
    }
  }
}

export function ffRemove(): FfState {
  try {
    rmSync(ffDir(), { recursive: true, force: true })
  } catch {
    /* 占用中删不掉就下次再说 */
  }
  state = { installed: false, installing: false }
  return { ...state }
}