import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LiveGroup } from '@shared/types'
import { fetchText } from './cms'

/**
 * 直播源只有三种大众格式：
 *  · txt：`频道名,地址`，分组行是 `#genre#` 结尾（也有写作 `频道分类,#genre#`）
 *  · m3u：`#EXTINF:-1 tvg-name="xx",频道名` 下一行是地址
 *  · json：`{ groups: [{ name, channels: [{ name, url }] }] }` 或 `{ channels: [...] }`
 */
export function parseLiveTxt(text: string): LiveGroup[] {
  const groups: LiveGroup[] = []
  let current: LiveGroup | null = null

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('//')) continue

    if (/,#genre#$/i.test(line)) {
      const name = line.replace(/,#genre#$/i, '').trim() || '未分组'
      current = { name, channels: [] }
      groups.push(current)
      continue
    }

    const comma = line.indexOf(',')
    if (comma < 0) continue
    const name = line.slice(0, comma).trim()
    const url = line.slice(comma + 1).trim()
    if (!/^https?:\/\//i.test(url)) continue
    if (!current) {
      current = { name: '未分组', channels: [] }
      groups.push(current)
    }
    current.channels.push({ name: name || url, url })
  }
  return groups.filter((g) => g.channels.length > 0)
}

export function parseLiveM3u(text: string): LiveGroup[] {
  const lines = text.split(/\r?\n/)
  const groupMap = new Map<string, LiveGroup>()
  let title = ''
  let group = '未分组'

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    if (line.startsWith('#EXTINF')) {
      const comma = line.lastIndexOf(',')
      title = comma >= 0 ? line.slice(comma + 1).trim() : ''
      const g = /group-title="([^"]*)"/i.exec(line)
      group = g?.[1]?.trim() || '未分组'
      continue
    }
    if (line.startsWith('#')) continue
    if (!/^https?:\/\//i.test(line)) continue
    let bucket = groupMap.get(group)
    if (!bucket) {
      bucket = { name: group, channels: [] }
      groupMap.set(group, bucket)
    }
    bucket.channels.push({ name: title || `频道 ${bucket.channels.length + 1}`, url: line })
    title = ''
  }
  return [...groupMap.values()].filter((g) => g.channels.length > 0)
}

/**
 * 独立导入用的 JSON 直播源。能认这几种手写/导出的结构：
 *  · [ { name, channels:[{name,url}] }, ... ]   我们的分组格式
 *  · { groups: [ ...同上 ] }
 *  · { channels: [{ name, url }] }               单列表
 *  · { lives: [{ name, url }] }                  TvBox 的视频源写法（url 是直播源地址，由调用方再拉）
 */
export function parseLiveJson(text: string): { groups: LiveGroup[]; remoteLives: { name: string; url: string }[] } {
  const empty = { groups: [] as LiveGroup[], remoteLives: [] as { name: string; url: string }[] }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return empty
  }
  const toGroup = (g: unknown): LiveGroup | null => {
    if (!g || typeof g !== 'object') return null
    const o = g as { name?: unknown; channels?: unknown }
    const channels: { name: string; url: string }[] = []
    if (Array.isArray(o.channels)) {
      for (const c of o.channels) {
        if (!c || typeof c !== 'object') continue
        const cc = c as { name?: unknown; url?: unknown }
        if (typeof cc.url !== 'string' || !/^https?:\/\//i.test(cc.url.trim())) continue
        channels.push({ name: String(cc.name ?? cc.url), url: cc.url.trim() })
      }
    }
    if (!channels.length) return null
    return { name: String(o.name ?? '未分组'), channels }
  }
  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object'
      ? (data as { groups?: unknown }).groups
      : undefined
  if (Array.isArray(list)) {
    const groups = list.map(toGroup).filter((g): g is LiveGroup => Boolean(g))
    return { ...empty, groups }
  }
  if (data && typeof data === 'object') {
    const o = data as {
      channels?: unknown
      lives?: unknown
      name?: unknown
    }
    if (Array.isArray(o.channels)) {
      const g = toGroup({ name: o.name ?? '导入频道', channels: o.channels })
      return { ...empty, groups: g ? [g] : [] }
    }
    if (Array.isArray(o.lives)) {
      const remoteLives: { name: string; url: string }[] = []
      for (const l of o.lives) {
        if (!l || typeof l !== 'object') continue
        const ll = l as { name?: unknown; url?: unknown }
        if (typeof ll.url !== 'string' || !ll.url.trim()) continue
        remoteLives.push({ name: String(ll.name ?? '直播源'), url: ll.url.trim() })
      }
      return { ...empty, remoteLives }
    }
  }
  return empty
}

/** 一段文本按内容猜格式解析 */
export function parseLiveText(text: string): LiveGroup[] {
  const t = text.replace(/^\uFEFF/, '')
  if (/#EXTM3U/i.test(t) || /^#EXTINF/m.test(t)) return parseLiveM3u(t)
  if (/^\s*[[{]/.test(t)) return parseLiveJson(t).groups
  return parseLiveTxt(t)
}

export async function loadLive(url: string): Promise<LiveGroup[]> {
  // 本地文件（独立导入存下来的、或用户自己的文件）
  if (!/^https?:\/\//i.test(url)) {
    const text = readFileSync(url, 'utf8')
    return parseLiveText(text)
  }
  const text = await fetchText(url, undefined, 15000)
  return parseLiveText(text)
}

/* -------------------------------------------------------------- 内置频道库 */

export interface LiveBuiltinGroup {
  name: string
  channels: { name: string; url: string }[]
}

const OVERSEAS_GROUPS = 3
const OVERSEAS_CHANNELS = 14

/**
 * 内置频道库（随包带走的 JSON，386 个分组、4500+ 个频道，来自公开的 iptv-org 列表）：
 * 一半是「分类·xx」（News / Movies / Sports…），一半是「国家·xx」。
 * 后一半国外台源在境内大多连不上，默认只挂前几组做补充，不刷屏；
 * 设置里开了「内置频道库·国际频道」再把它们全放出来。
 */
export function builtinLive(all = false): LiveGroup[] {
  const candidates = [
    process.resourcesPath ? join(process.resourcesPath, 'live', 'live-builtin.json') : '',
    join(process.cwd(), 'build', 'live', 'live-builtin.json')
  ].filter(Boolean)
  const file = candidates.find((p) => existsSync(p))
  if (!file) return []
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as LiveBuiltinGroup[]
    if (!Array.isArray(raw)) return []
    const isCountry = (name: string): boolean => name.startsWith('国家·')
    const list = all ? raw : raw.filter((g) => isCountry(g.name) || !isCountry(g.name))
    const out: LiveGroup[] = []
    let overseas = 0
    for (const g of list) {
      if (!g || !Array.isArray(g.channels) || !g.channels.length) continue
      if (isCountry(g.name)) {
        // 国外频道默认只放一组样片；all=true 时全量
        if (!all) {
          if (overseas >= OVERSEAS_GROUPS) continue
          overseas += 1
          out.push({
            name: `内置频道库·${g.name}`,
            channels: g.channels.map((c) => ({ ...c })).slice(0, OVERSEAS_CHANNELS * 2)
          })
        } else {
          out.push({ name: `内置频道库·${g.name}`, channels: g.channels.map((c) => ({ ...c })) })
        }
        continue
      }
      out.push({ name: `内置频道库·${g.name}`, channels: g.channels.map((c) => ({ ...c })) })
    }
    return out
  } catch {
    return []
  }
}