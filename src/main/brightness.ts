import { app } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'

/**
 * 系统屏幕亮度：常驻调用 build/brightness/smx-brightness.exe。
 * 助手优先 DDC/CI（外接显示器 / 笔记本），不支持时退 WMI；
 * 两个都不支持就告诉渲染层走画面调暗兜底，避免手势完全没反应。
 */

export interface DisplayBrightnessState {
  supported: boolean
  value: number
  source: 'system' | 'software'
  error?: string
}

let proc: ChildProcessWithoutNullStreams | null = null
let initState: DisplayBrightnessState | null = null
let initPromise: Promise<DisplayBrightnessState> | null = null
let lastValue = 100
let pending: number | null = null
let busy = false
let busyTimer: NodeJS.Timeout | null = null

function helperPath(): string {
  const packed = join(process.resourcesPath ?? '', 'brightness', 'smx-brightness.exe')
  if (app.isPackaged && existsSync(packed)) return packed
  const dev = join(app.getAppPath(), 'build', 'brightness', 'smx-brightness.exe')
  if (existsSync(dev)) return dev
  const cwd = join(process.cwd(), 'build', 'brightness', 'smx-brightness.exe')
  if (existsSync(cwd)) return cwd
  return packed
}

function clearBusyTimer(): void {
  if (busyTimer) {
    clearTimeout(busyTimer)
    busyTimer = null
  }
}

function sendSet(v: number): void {
  if (!proc || proc.killed) {
    busy = false
    return
  }
  busy = true
  pending = null
  clearBusyTimer()
  try {
    proc.stdin.write(`set ${v}\n`)
  } catch {
    busy = false
    proc = null
    return
  }
  // 个别显示器 DDC 会卡住：超时后放行下一条，不能把整条滑动拖死
  busyTimer = setTimeout(() => {
    busy = false
    if (pending !== null && proc) {
      const next = pending
      pending = null
      sendSet(next)
    }
  }, 1200)
}

function handleLine(line: string, resolveInit: (s: DisplayBrightnessState) => void): void {
  if (line.startsWith('INIT ok ')) {
    const v = Number(line.slice(8).trim())
    lastValue = Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : 100
    initState = { supported: true, value: lastValue, source: 'system' }
    resolveInit(initState)
    return
  }
  if (line.startsWith('INIT err')) {
    const reason = line.slice(8).trim() || 'unsupported'
    initState = { supported: false, value: lastValue, source: 'software', error: reason }
    resolveInit(initState)
    try {
      proc?.kill()
    } catch {
      /* ignore */
    }
    proc = null
    return
  }
  if (line.startsWith('VAL ')) {
    const v = Number(line.slice(4).trim())
    if (Number.isFinite(v)) lastValue = Math.min(100, Math.max(0, Math.round(v)))
    clearBusyTimer()
    busy = false
    if (pending !== null && proc) {
      const next = pending
      pending = null
      sendSet(next)
    }
    return
  }
  if (line.startsWith('ERR')) {
    clearBusyTimer()
    busy = false
    if (pending !== null && proc) {
      const next = pending
      pending = null
      sendSet(next)
    }
  }
}

function ensureHelper(): Promise<DisplayBrightnessState> {
  if (initState) return Promise.resolve(initState)
  if (initPromise) return initPromise
  initPromise = new Promise((resolve) => {
    let settled = false
    const finish = (s: DisplayBrightnessState): void => {
      if (settled) return
      settled = true
      resolve(s)
    }
    const exe = helperPath()
    if (!existsSync(exe)) {
      initState = { supported: false, value: lastValue, source: 'software', error: 'helper missing' }
      finish(initState)
      return
    }
    try {
      proc = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e) {
      initState = {
        supported: false,
        value: lastValue,
        source: 'software',
        error: e instanceof Error ? e.message : 'spawn failed'
      }
      finish(initState)
      return
    }
    let buf = ''
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => {
      buf += chunk
      let idx = buf.indexOf('\n')
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (line) handleLine(line, finish)
        idx = buf.indexOf('\n')
      }
    })
    proc.stderr.resume()
    proc.on('error', (e) => {
      initState = {
        supported: false,
        value: lastValue,
        source: 'software',
        error: e.message || 'helper error'
      }
      finish(initState)
      proc = null
    })
    proc.on('exit', () => {
      clearBusyTimer()
      busy = false
      proc = null
      if (!initState) {
        initState = { supported: false, value: lastValue, source: 'software', error: 'helper exited' }
        finish(initState)
      }
    })
  })
  return initPromise
}

export async function getDisplayBrightness(): Promise<DisplayBrightnessState> {
  const st = await ensureHelper()
  return { ...st, value: lastValue }
}

export async function setDisplayBrightness(value: number): Promise<DisplayBrightnessState> {
  const v = Math.min(100, Math.max(0, Math.round(Number(value) || 0)))
  const st = await ensureHelper()
  lastValue = v
  if (!st.supported || !proc) {
    return { supported: false, value: v, source: 'software', error: st.error }
  }
  if (busy) pending = v
  else sendSet(v)
  return { supported: true, value: v, source: 'system' }
}