import { app, session } from 'electron'
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { CacheUsage } from '@shared/types'
import { dataDir } from './store'
import { clearCoverCache } from './covers'

/**
 * 设置页「缓存与诊断」：统一统计并清理可再生的缓存。
 *
 * 只动下面这几类，不碰配置/收藏/历史/下载文件/AI 超分输出：
 * - covers / covers_bak：封面与横图磁盘缓存，清掉会重新下载
 * - Chromium 的 Cache / Code Cache / GPUCache / Dawn*：网络与着色器缓存，清掉不影响登录和设置
 * - ai-upscale/realcugan、realesrgan：AI 超分模型本体，清掉下次用会重新下载
 */

interface Usage {
  files: number
  bytes: number
}

const EMPTY: Usage = { files: 0, bytes: 0 }

/** 统计一个目录里的普通文件数量和总字节数（不跟随符号链接，防止跑到别处） */
function usageOfDir(dir: string): Usage {
  let files = 0
  let bytes = 0
  const walk = (cur: string, depth: number): void => {
    if (depth > 6) return
    let names: string[] = []
    try {
      names = readdirSync(cur)
    } catch {
      return
    }
    for (const name of names) {
      const full = join(cur, name)
      try {
        const st = statSync(full)
        if (st.isSymbolicLink()) continue
        if (st.isDirectory()) walk(full, depth + 1)
        else if (st.isFile()) {
          files += 1
          bytes += st.size
        }
      } catch {
        /* 文件被占用或刚被清理，跳过 */
      }
    }
  }
  if (existsSync(dir)) walk(dir, 0)
  return { files, bytes }
}

function sumUsage(list: Usage[]): Usage {
  return list.reduce(
    (acc, u) => ({ files: acc.files + u.files, bytes: acc.bytes + u.bytes }),
    { ...EMPTY }
  )
}

function coverDirs(): string[] {
  return [join(dataDir(), 'covers'), join(dataDir(), 'covers_bak')]
}

function aiModelDirs(): string[] {
  const root = join(app.getPath('userData'), 'ai-upscale')
  return [join(root, 'realcugan'), join(root, 'realesrgan')]
}

/** Chromium 可再生的缓存目录；localStorage / Network(cookie) / Session Storage 不在此列 */
function webCacheDirs(): string[] {
  const root = app.getPath('userData')
  return [
    'Cache',
    'Code Cache',
    'GPUCache',
    'DawnCache',
    'DawnGraphiteCache',
    'DawnWebGPUCache',
    'GrShaderCache',
    'ShaderCache',
    'Dictionaries'
  ].map((name) => join(root, name))
}

export function cacheUsage(): CacheUsage {
  const cover = sumUsage(coverDirs().map(usageOfDir))
  const web = sumUsage(webCacheDirs().map(usageOfDir))
  const aiModels = sumUsage(aiModelDirs().map(usageOfDir))
  return {
    cover,
    web,
    aiModels,
    totalBytes: cover.bytes + web.bytes + aiModels.bytes,
    at: Date.now()
  }
}

/** 尽量删空目录里的文件；被 Chromium 占用的文件会跳过，能删多少算多少 */
function purgeDir(dir: string): void {
  if (!existsSync(dir)) return
  try {
    const entries = readdirSync(dir)
    for (const name of entries) {
      const full = join(dir, name)
      try {
        rmSync(full, { recursive: true, force: true, maxRetries: 2, retryDelay: 80 })
      } catch {
        /* 正在使用中的文件锁住了，留到下次重启或下次清理 */
      }
    }
  } catch {
    /* ignore */
  }
}

export interface CacheClearResult {
  ok: boolean
  freedBytes: number
  before: CacheUsage
  after: CacheUsage
}

/** 一键清空缓存：封面、Chromium 网络/着色器缓存、AI 超分模型；配置和用户文件不受影响 */
export async function clearAllCache(): Promise<CacheClearResult> {
  const before = cacheUsage()

  // 1) 封面缓存（内存 + 磁盘，含旧版 covers_bak）
  try {
    clearCoverCache()
  } catch {
    /* ignore */
  }
  for (const dir of coverDirs()) purgeDir(dir)

  // 2) Chromium 网络缓存与代码缓存：走 Electron 官方通道，避免直接删正在写的索引
  try {
    const ses = session.defaultSession
    await ses.clearCache()
    await ses.clearCodeCaches({})
  } catch {
    /* 单个 API 失败不拦截，下面再尽力删目录 */
  }
  for (const dir of webCacheDirs()) purgeDir(dir)

  // 3) AI 超分模型（outputs 是用户生成的图，不动）
  for (const dir of aiModelDirs()) purgeDir(dir)

  const after = cacheUsage()
  return {
    ok: true,
    freedBytes: Math.max(0, before.totalBytes - after.totalBytes),
    before,
    after
  }
}