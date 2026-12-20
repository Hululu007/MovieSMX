import { app } from 'electron'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * 数据目录统一放到系统用户数据目录（%APPDATA%\MovieSMX\data）：
 * 安装目录会在卸载 / 覆盖升级时被 NSIS 清理，不能存用户数据。
 * 首次启动时同步把旧版安装目录里的数据搬过来；开发态仍用源码目录下的 data。
 */
let cachedDataDir: string | null = null

const SKIP_COPY = new Set(['covers', 'covers_bak', 'backups', 'profile'])

function hasUserData(dir: string): boolean {
  return (
    existsSync(join(dir, 'subs.json')) ||
    existsSync(join(dir, 'settings.json')) ||
    existsSync(join(dir, 'library.json'))
  )
}

function copyTree(src: string, dest: string, depth = 0): void {
  if (depth > 6) return
  let entries: import('node:fs').Dirent[]
  try {
    entries = readdirSync(src, { withFileTypes: true })
  } catch {
    return
  }
  mkdirSync(dest, { recursive: true })
  for (const ent of entries) {
    if (SKIP_COPY.has(ent.name)) continue
    const from = join(src, ent.name)
    const to = join(dest, ent.name)
    if (ent.isDirectory()) {
      if (ent.name === 'data' && depth === 0) continue
      copyTree(from, to, depth + 1)
    } else if (ent.isFile()) {
      try {
        // 目标已存在就不覆盖，避免把新版刚生成的配置改回旧版
        if (existsSync(to)) continue
        // 跳过明显是运行时缓存的文件，控制迁移耗时
        if (/\.(log|broken-\d+)$/i.test(ent.name)) continue
        if (statSync(from).size > 32 * 1024 * 1024) continue
        copyFileSync(from, to)
      } catch {
        /* 单个文件失败不影响启动 */
      }
    }
  }
}

/** 旧版把数据放在 exe 同级的 data；更老的回退路径则放在 %APPDATA%\MovieSMX 根下 */
function migrateLegacyData(target: string): void {
  if (hasUserData(target)) return
  const appData = app.getPath('appData')
  const exeData = join(dirname(app.getPath('exe')), 'data')
  const legacyRoot = join(appData, 'MovieSMX')
  const candidates: { dir: string; rootOnlyJson: boolean }[] = [
    { dir: exeData, rootOnlyJson: false },
    { dir: legacyRoot, rootOnlyJson: true }
  ]
  for (const cand of candidates) {
    const { dir, rootOnlyJson } = cand
    if (!dir || !existsSync(dir)) continue
    if (dir.toLowerCase() === target.toLowerCase()) continue
    if (rootOnlyJson) {
      // userData 根目录混着 Chromium 缓存，只搬我们的配置和 presets
      let names: string[] = []
      try {
        names = readdirSync(dir)
      } catch {
        continue
      }
      const picked = names.filter(
        (n) =>
          /\.(json|txt)$/i.test(n) &&
          n !== 'Preferences' &&
          n !== 'Local State' &&
          n !== 'Secure Preferences' &&
          !n.endsWith('.log')
      )
      if (!picked.length && !existsSync(join(dir, 'presets'))) continue
      mkdirSync(target, { recursive: true })
      for (const n of picked) {
        const from = join(dir, n)
        const to = join(target, n)
        try {
          if (!existsSync(to)) copyFileSync(from, to)
        } catch {
          /* ignore */
        }
      }
      const presetSrc = join(dir, 'presets')
      if (existsSync(presetSrc)) copyTree(presetSrc, join(target, 'presets'))
      continue
    }
    // 安装目录 data：整目录搬（跳过封面缓存等大文件夹）
    if (!hasUserData(dir) && !existsSync(join(dir, 'presets'))) continue
    copyTree(dir, target)
  }
}

export function dataDir(): string {
  if (cachedDataDir) return cachedDataDir
  if (!app.isPackaged) {
    cachedDataDir = join(app.getAppPath(), 'data')
    return cachedDataDir
  }
  // app.setPath('userData') 会把 userData 改到 data\profile，所以这里用 appData 拼固定路径
  const target = join(app.getPath('appData'), 'MovieSMX', 'data')
  try {
    mkdirSync(target, { recursive: true })
    migrateLegacyData(target)
  } catch (err) {
    console.error('[store] 迁移旧数据失败', err)
  }
  cachedDataDir = target
  return cachedDataDir
}

/** 极简 JSON 存储：读一次放内存，改动后 300ms 合并写盘 */
export class JsonFile<T> {
  private readonly file: string
  private value: T
  private timer: NodeJS.Timeout | null = null

  constructor(name: string, fallback: T) {
    const dir = dataDir()
    mkdirSync(dir, { recursive: true })
    this.file = join(dir, name)
    this.value = this.read(fallback)
  }

  private read(fallback: T): T {
    try {
      if (!existsSync(this.file)) return fallback
      const raw = readFileSync(this.file, 'utf8').trim()
      if (!raw) return fallback
      return JSON.parse(raw) as T
    } catch {
      // 文件坏了不要让程序起不来，先留个备份
      try {
        renameSync(this.file, `${this.file}.broken-${Date.now()}`)
      } catch {
        /* ignore */
      }
      return fallback
    }
  }

  get(): T {
    return this.value
  }

  set(next: T): void {
    this.value = next
    this.schedule()
  }

  update(fn: (cur: T) => T): T {
    this.value = fn(this.value)
    this.schedule()
    return this.value
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), 300)
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    try {
      writeFileSync(this.file, JSON.stringify(this.value, null, 2), 'utf8')
    } catch (err) {
      console.error('[store] 写入失败', this.file, err)
    }
  }
}