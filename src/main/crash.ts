import { app, dialog, type BrowserWindow } from 'electron'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir } from './store'

/**
 * 本地崩溃日志。
 *
 * 只写本机 data\crash.log，不上传、不联网；设置页可以导出成文本发给作者排查。
 * 记录主进程未捕获异常、渲染进程崩溃、界面 ErrorBoundary 抓到的报错。
 */
const MAX_LOG = 512 * 1024

export function crashLogPath(): string {
  try {
    mkdirSync(dataDir(), { recursive: true })
  } catch {
    /* ignore */
  }
  return join(dataDir(), 'crash.log')
}

function stamp(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 写一条崩溃/错误记录；任何异常都吞掉，日志本身不能把软件带崩 */
export function appendCrash(kind: string, detail: unknown): void {
  const file = crashLogPath()
  try {
    if (existsSync(file) && statSync(file).size > MAX_LOG) {
      try {
        renameSync(file, file.replace(/\.log$/, '.old.log'))
      } catch {
        rmSync(file, { force: true })
      }
    }
    const err = detail as { message?: string; stack?: string; name?: string } | string | undefined
    const text =
      typeof err === 'string'
        ? err
        : [err?.name, err?.message].filter(Boolean).join(': ') || String(err ?? '')
    const stack = typeof detail === 'object' && detail && 'stack' in detail ? String((detail as { stack?: string }).stack ?? '') : ''
    const block = [
      `[${stamp()}] [${kind}] v${app.getVersion()} ${process.platform} ${process.arch}`,
      text,
      stack && stack !== text ? stack : ''
    ]
      .filter(Boolean)
      .join('\n')
    appendFileSync(file, `${block}\n\n`, 'utf8')
  } catch {
    /* ignore */
  }
}

export function readCrashLog(): { ok: boolean; text: string; bytes: number; path: string; error?: string } {
  const file = crashLogPath()
  try {
    if (!existsSync(file)) return { ok: true, text: '', bytes: 0, path: file }
    const text = readFileSync(file, 'utf8')
    return { ok: true, text, bytes: Buffer.byteLength(text), path: file }
  } catch (e) {
    return { ok: false, text: '', bytes: 0, path: file, error: (e as Error).message }
  }
}

export async function exportCrashLog(win: BrowserWindow): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }> {
  const r = await dialog.showSaveDialog(win, {
    title: '导出崩溃日志',
    defaultPath: join(app.getPath('documents'), `MovieSMX-crash-${Date.now()}.log`),
    filters: [{ name: '日志文件', extensions: ['log', 'txt'] }]
  })
  if (r.canceled || !r.filePath) return { ok: false, canceled: true }
  try {
    const file = crashLogPath()
    const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
    writeFileSync(r.filePath, text || '（还没有崩溃日志）', 'utf8')
    return { ok: true, path: r.filePath }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

export function clearCrashLog(): boolean {
  try {
    rmSync(crashLogPath(), { force: true })
    return true
  } catch {
    return false
  }
}

/** 程序启动时挂上主进程级错误监听；每个事件只记一次，避免刷屏 */
let installed = false
export function installCrashHandlers(): void {
  if (installed) return
  installed = true
  process.on('uncaughtException', (err) => appendCrash('uncaughtException', err))
  process.on('unhandledRejection', (reason) => appendCrash('unhandledRejection', reason))
  app.on('render-process-gone', (_e, _wc, details) => {
    appendCrash('render-process-gone', `reason=${details?.reason ?? ''} exitCode=${details?.exitCode ?? ''}`)
  })
  app.on('child-process-gone', (_e, details) => {
    appendCrash('child-process-gone', `type=${details?.type ?? ''} reason=${details?.reason ?? ''} exitCode=${details?.exitCode ?? ''}`)
  })
}