import { readFileSync } from 'node:fs'
import type { Episode, PlayLine, Site, Vod, VodDetail } from '@shared/types'
import { fetchText, normalizePicUrl } from './cms'

/**
 * 点播 M3U / M3U8 播放列表源。
 * 和直播 M3U 不同：这里一个 #EXTINF 当成一部片或一集，按标题/季集号聚合成影片。
 */

interface M3uEntry {
  title: string
  logo: string
  group: string
  url: string
}

interface M3uShow {
  id: string
  name: string
  pic: string
  group: string
  year: string
  season: number
  episodes: { name: string; url: string; ep: number; season: number }[]
}

interface ParsedM3u {
  at: number
  shows: M3uShow[]
  groups: string[]
}

const PAGE_SIZE = 24
const CACHE_TTL = 5 * 60_000
const cache = new Map<string, ParsedM3u>()

function hashStr(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

function splitExtinf(rest: string): { attrs: Record<string, string>; title: string } {
  const attrs: Record<string, string> = {}
  let inQuote = false
  let comma = -1
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i]
    if (ch === '"') inQuote = !inQuote
    else if (ch === ',' && !inQuote) {
      comma = i
      break
    }
  }
  const attrPart = comma >= 0 ? rest.slice(0, comma) : rest
  const title = comma >= 0 ? rest.slice(comma + 1).trim() : ''
  const re = /([\w-]+)\s*=\s*"([^"]*)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(attrPart))) attrs[m[1].toLowerCase()] = m[2]
  return { attrs, title }
}

function parseEntries(text: string): M3uEntry[] {
  const lines = text.replace(/\r/g, '').split('\n')
  const entries: M3uEntry[] = []
  let pending: { attrs: Record<string, string>; title: string; group: string } | null = null
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXTINF')) {
      const { attrs, title } = splitExtinf(line.slice(line.indexOf(':') + 1))
      pending = { attrs, title, group: attrs['group-title'] || '' }
      continue
    }
    if (line.startsWith('#EXTGRP:')) {
      if (pending) pending.group = line.slice(8).trim()
      continue
    }
    if (line.startsWith('#')) continue
    if (!pending) continue
    const title = (pending.attrs['tvg-name'] || pending.title || '').trim() || `未命名 ${entries.length + 1}`
    entries.push({
      title,
      logo: pending.attrs['tvg-logo'] || '',
      group: pending.group.trim(),
      url: line
    })
    pending = null
  }
  return entries
}

/** 从片名里拆出季/集；没有季集号的当电影，或整组当单个片子 */
function splitEpisode(rawTitle: string): { base: string; season: number; episode: number } {
  let title = rawTitle.replace(/[\u200b-\u200f\ufeff]/g, '').trim()
  let season = 0
  let episode = 0
  const patterns: { re: RegExp; seasonIdx?: number; epIdx: number }[] = [
    { re: /^(.*?)[.\s_-]*S(\d{1,2})[ ._-]*E(\d{1,3})\b/i, seasonIdx: 2, epIdx: 3 },
    { re: /^(.*?)\s*第\s*(\d{1,2})\s*季.*?第\s*(\d{1,3})\s*[集话話期回]/u, seasonIdx: 2, epIdx: 3 },
    { re: /^(.*?)\s*第\s*0*(\d{1,3})\s*[集话話期回]/u, epIdx: 2 },
    { re: /^(.*?)[\s._-]*EP?\s*0*(\d{1,3})\b/i, epIdx: 2 }
  ]
  for (const p of patterns) {
    const m = p.re.exec(title)
    if (!m) continue
    const base = (m[1] || '').trim()
    if (!base) continue
    title = base
    season = p.seasonIdx ? Number(m[p.seasonIdx]) || 0 : 0
    episode = Number(m[p.epIdx]) || 0
    break
  }
  // 清理分组时容易把画质/年份尾巴留在片名里
  title = title
    .replace(/\s*[\[【(（]\s*(?:4K|8K|1080P?|720P?|2160P?|HD|BD|超清|高清|蓝光|中字|国语|粤语|双语|WEB-?DL|HDR|杜比视界)\s*[\]】)）]\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  return { base: title || rawTitle.trim(), season, episode }
}

function yearOf(title: string): string {
  const m = /(?:19|20)\d{2}/.exec(title)
  return m ? m[0] : ''
}

function showKey(base: string, season: number): string {
  return `${base.toLowerCase().replace(/[\s\p{P}]+/gu, '')}|s${season || 0}`
}

function buildShows(entries: M3uEntry[], baseUrl: string): M3uShow[] {
  const map = new Map<string, M3uShow>()
  const epCounter = new Map<string, number>()
  for (const e of entries) {
    const { base, season, episode } = splitEpisode(e.title)
    const key = showKey(base, season)
    let show = map.get(key)
    if (!show) {
      let pic = normalizePicUrl(e.logo)
      if (!pic && e.logo) {
        try {
          pic = new URL(e.logo, baseUrl).toString()
        } catch {
          pic = ''
        }
      }
      show = {
        id: `m3u_${hashStr(key)}`,
        name: base,
        pic,
        group: e.group || (episode > 0 ? '剧集' : '电影'),
        year: yearOf(e.title),
        season,
        episodes: []
      }
      map.set(key, show)
    }
    if (!show.pic) show.pic = normalizePicUrl(e.logo) || show.pic
    if (!show.group && e.group) show.group = e.group
    const idx = (epCounter.get(key) ?? 0) + 1
    epCounter.set(key, idx)
    show.episodes.push({
      name: e.title,
      url: e.url,
      ep: episode || idx,
      season
    })
  }
  for (const show of map.values()) {
    show.episodes.sort((a, b) => a.ep - b.ep)
  }
  return [...map.values()]
}

export function isHlsMediaPlaylist(text: string): boolean {
  return /^#EXTM3U/i.test(text.trim()) && /#EXT-X-(?:TARGETDURATION|MEDIA-SEQUENCE|STREAM-INF|PLAYLIST-TYPE)/i.test(text)
}

export function looksLikeM3u(text: string): boolean {
  return /^#EXTM3U/i.test(text.trim())
}

/** 导入前校验 M3U 文本，返回节目条数；单个 m3u8 流会直接报中文错误 */
export function validateM3uText(text: string): number {
  if (!looksLikeM3u(text)) throw new Error('这个地址返回的不是 M3U 播放列表')
  if (isHlsMediaPlaylist(text)) throw new Error('这是单个 m3u8 流媒体地址，不是点播列表')
  const entries = parseEntries(text)
  if (!entries.length) throw new Error('M3U 里没有解析到任何节目')
  return entries.length
}

async function loadParsed(site: Site, timeout = 12000): Promise<ParsedM3u> {
  const key = site.api
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit
  const text = /^https?:\/\//i.test(site.api)
    ? await fetchText(site.api, undefined, timeout)
    : readFileSync(site.api, 'utf8')
  validateM3uText(text)
  const shows = buildShows(parseEntries(text), site.api)
  const groups = [...new Set(shows.map((s) => s.group).filter(Boolean))]
  const parsed: ParsedM3u = { at: Date.now(), shows, groups }
  cache.set(key, parsed)
  return parsed
}

function toVod(show: M3uShow, site: Site): Vod {
  const total = show.episodes.length
  return {
    siteId: site.id,
    siteName: site.name,
    vodId: show.id,
    name: show.name,
    pic: show.pic || '',
    remarks: total > 1 ? `全${total}集` : show.group,
    year: show.year,
    area: '',
    lang: '',
    actor: '',
    director: '',
    content: '',
    score: '',
    typeName: show.group,
    classes: show.group
  }
}

export async function m3uClasses(site: Site): Promise<{ id: string; pid: string; name: string }[]> {
  const parsed = await loadParsed(site, 6000)
  const groups = parsed.groups.length ? parsed.groups : ['全部']
  return groups.map((g) => ({ id: g, pid: '0', name: g }))
}

export async function m3uList(site: Site, page = 1, typeId?: string, timeout = 12000): Promise<Vod[]> {
  const parsed = await loadParsed(site, timeout)
  const filtered =
    !typeId || typeId === 'all'
      ? parsed.shows
      : parsed.shows.filter((s) => s.group === typeId || (typeId === '全部' && !s.group))
  const start = (Math.max(1, page) - 1) * PAGE_SIZE
  return filtered.slice(start, start + PAGE_SIZE).map((s) => toVod(s, site))
}

export async function m3uSearch(site: Site, keyword: string, timeout = 8000): Promise<Vod[]> {
  const parsed = await loadParsed(site, timeout)
  const q = keyword.trim().toLowerCase()
  if (!q) return []
  const tokens = q.split(/\s+/).filter(Boolean)
  return parsed.shows
    .filter((s) => {
      const hay = `${s.name} ${s.group} ${s.year}`.toLowerCase()
      return tokens.every((t) => hay.includes(t))
    })
    .slice(0, 60)
    .map((s) => toVod(s, site))
}

export async function m3uDetail(site: Site, vodId: string): Promise<VodDetail | null> {
  const parsed = await loadParsed(site)
  const show = parsed.shows.find((s) => s.id === vodId)
  if (!show) return null
  const bySeason = new Map<number, Episode[]>()
  for (const ep of show.episodes) {
    const arr = bySeason.get(ep.season ?? show.season) ?? []
    arr.push({ name: ep.name, url: ep.url })
    bySeason.set(ep.season ?? show.season, arr)
  }
  const lines: PlayLine[] = [...bySeason.entries()].map(([season, eps]) => ({
    name: season > 0 ? `第${season}季` : '默认',
    episodes: eps.map((e, i) => ({
      name: eps.length > 1 && (e.name === show.name || !e.name) ? `第${i + 1}集` : e.name,
      url: e.url
    }))
  }))
  // 单集列表里每集名字太长就收成 正片/第N集
  if (lines.length === 1 && lines[0].episodes.length === 1) {
    lines[0].episodes[0].name = '正片'
  }
  return { ...toVod(show, site), lines }
}

export function clearM3uCache(): void {
  cache.clear()
}