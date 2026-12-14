import { app, dialog, type BrowserWindow } from 'electron'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { BackupResult } from '@shared/types'
import { dataDir } from './store'

/**
 * 数据一键导出 / 导入。
 *
 * 订阅、收藏、历史、设置全在 data\ 里，换机器或重装只能靠「自动接管旧目录」这一条路，
 * 多走一步就全丢。这里给一个不依赖任何压缩库的备份包：一个 .json，
 * 里面是 data\ 下这些小配置逐文件的 base64，几十 KB，邮件都能发。
 *
 * 不带的东西（故意的）：
 *  - profile\：Chromium 自己的缓存和 IndexedDB，重装后重建就行
 *  - covers\：封面缓存，几十 MB，重进首页会重新下
 *  - *.log / *.bak / *.old：日志和历史残渣
 */
const MARK = 'moviesmx-backup'
/** 只收根目录的小 json（settings / subs / library / source-stats …）和 presets */
const ROOT_KEEP = /\.json$/
/** 单个文件上限，超过的多半是大缓存，跳过 */
const MAX_FILE = 8 * 1024 * 1024

interface Pack {
  applies: string
  app: string
  at: number
  files: Record<string, string>
}

function stamp(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

function collect(dir: string, sub: string, out: string[]): void {
  let list: string[]
  try {
    list = readdirSync(join(dir, sub))
  } catch {
    return
  }
  for (const name of list) {
    const rel = sub ? `${sub}/${name}` : name
    const full = join(dir, rel)
    try {
      const st = statSync(full)
      if (st.isDirectory()) {
        // 只有 presets 要带走（用户自己加的 CMS 预设），其余目录都是缓存
        if (rel === 'presets') collect(dir, rel, out)
        continue
      }
      if (st.size > MAX_FILE) continue
      if (!rel || rel.startsWith('.')) continue
      if (/\.(log|bak|old|broken-[0-9]+)$/i.test(rel)) continue
      if (sub === '' && !ROOT_KEEP.test(rel)) continue
      out.push(rel)
    } catch {
      /* 读不了就算了，别让整个备份失败 */
    }
  }
}

export async function exportBackup(win: BrowserWindow): Promise<BackupResult> {
  const dir = dataDir()
  const list: string[] = []
  collect(dir, '', list)
  if (!list.length) return { ok: false, error: '数据目录里没找到可备份的文件' }

  const files: Record<string, string> = {}
  for (const rel of list) {
    try {
      files[rel] = readFileSync(join(dir, rel)).toString('base64')
    } catch {
      /* 单个失败就少这一个 */
    }
  }
  const pack: Pack = { applies: MARK, app: app.getVersion(), at: Date.now(), files }
  const body = JSON.stringify(pack)

  const r = await dialog.showSaveDialog(win, {
    title: '导出 MovieSMX 备份',
    defaultPath: join(app.getPath('documents'), `MovieSMX-backup-${stamp()}.json`),
    filters: [{ name: 'MovieSMX 备份', extensions: ['json'] }]
  })
  if (r.canceled || !r.filePath) return { ok: false, canceled: true }
  try {
    writeFileSync(r.filePath, body, 'utf8')
  } catch (err) {
    return { ok: false, error: `写入失败：${(err as Error).message}` }
  }
  return { ok: true, path: r.filePath, files: Object.keys(files).length, bytes: Buffer.byteLength(body) }
}

export async function importBackup(win: BrowserWindow, given?: string): Promise<BackupResult> {
  let file = typeof given === 'string' ? given.trim() : ''
  if (!file) {
    const r = await dialog.showOpenDialog(win, {
      title: '导入 MovieSMX 备份',
      properties: ['openFile'],
      filters: [{ name: 'MovieSMX 备份', extensions: ['json'] }]
    })
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true }
    file = r.filePaths[0]
  }

  let pack: Pack
  try {
    pack = JSON.parse(readFileSync(file, 'utf8')) as Pack
  } catch (err) {
    return { ok: false, error: `这个文件读不出来：${(err as Error).message}` }
  }
  if (!pack || pack.applies !== MARK || !pack.files) {
    return { ok: false, error: '这不是 MovieSMX 的备份包' }
  }

  const dir = dataDir()
  mkdirSync(dir, { recursive: true })
  let n = 0
  const failed: string[] = []
  for (const [rel, b64] of Object.entries(pack.files)) {
    // 只认包里的相对路径，别让 ../ 之类的东西写到目录外面去
    if (!rel || rel.includes('..') || /[\\:]/.test(rel)) continue
    try {
      const full = join(dir, rel)
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(full, Buffer.from(b64, 'base64'))
      n += 1
    } catch {
      failed.push(rel)
    }
  }
  if (!n) return { ok: false, error: '备份包里的文件一个都没还原成功' }
  if (failed.length) console.error('[backup] 这些文件没写进去：', failed.join(', '))

  /*
   * 还原到磁盘了，但主进程内存里那份还是旧的 —— 再写一次盘（比如播到一半记进度）
   * 就会把刚还原的 history 覆盖回去。所以这里不给「稍后自己重启」这个选项：
   * 直接重启，别给旧数据留个反杀的窗口。
   */
  app.relaunch()
  app.exit(0)
  return { ok: true, path: file, files: n }
}
