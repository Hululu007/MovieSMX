import { useEffect, useState } from 'react'
import type { Vod } from '@shared/types'
import { ipNorm } from '@shared/ipdb'
import type { TimelineMatchHint } from '@/data/timelineTypes'

export interface TimelineItemLike {
  zh: string
  en: string
  note?: string
  match?: TimelineMatchHint
}

const CN_NUM: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10
}

function numOf(raw: string): number {
  if (/^\d+$/.test(raw)) return Number(raw)
  if (raw === '十') return 10
  if (raw.length === 2 && raw[0] === '十') return 10 + (CN_NUM[raw[1]] ?? 0)
  if (raw.length === 2 && raw[1] === '十') return (CN_NUM[raw[0]] ?? 0) * 10
  return CN_NUM[raw] ?? 0
}

function stripEpisode(s: string): string {
  return s
    .replace(/第\s*\d+\s*[-–—~至]\s*\d+\s*集/g, '')
    .replace(/第\s*\d+\s*集/g, '')
    .replace(/episodes?\s*[\d–—~-]+.*$/i, '')
}

function stripSeason(s: string): string {
  return s
    .replace(/第\s*[0-9一二三四五六七八九十]+\s*季/g, '')
    .replace(/season\s*\d+/gi, '')
    .replace(/\d+\s*季/g, '')
}

function baseOf(zh: string): string {
  return stripSeason(stripEpisode(zh.replace(/[《》]/g, '').replace(/[（(][^)）]*[)）]/g, ''))).trim()
}

function seasonOf(zh: string, en: string): number {
  const m = /第\s*([0-9一二三四五六七八九十]+)\s*季/.exec(zh)
  if (m) return numOf(m[1]) || 0
  const m2 = /Season\s*(\d+)/i.exec(en)
  return m2 ? Number(m2[1]) || 0 : 0
}

/** 未匹配时拿去搜索页的关键词：去掉书名号、（短片）和具体集数，保留季号 */
export function timelineSearchWord(zh: string): string {
  return zh
    .replace(/[《》]/g, '')
    .replace(/[（(][^)）]*[)）]/g, '')
    .replace(/第\s*\d+\s*[-–—~至]\s*\d+\s*集/g, '')
    .replace(/第\s*\d+\s*集/g, '')
    .trim()
}

const ALIAS: Record<string, string[]> = {
  你的友好邻居蜘蛛侠: ['你的好邻居蜘蛛侠'],
  神奇四侠初露锋芒: ['神奇4侠初露锋芒'],
  银河护卫队假日特别篇: ['银河护卫队圣诞特别篇']
}

function vodYear(v: Vod): number {
  const y = v.ip?.year
  if (y) return y
  return Number(/(\d{4})/.exec(String(v.year ?? ''))?.[1] ?? 0) || 0
}

function scoreCandidate(
  v: Vod,
  baseNorm: string,
  season: number,
  epLike: boolean,
  wantKind?: 'movie' | 'tv',
  strictExact = false
): number {
  const ip = v.ip
  if (!ip) return 0
  const kind = ip.kind === 'tv' ? 'tv' : 'movie'
  if (wantKind && kind !== wantKind) return 0

  const nameNorm = ipNorm(stripSeason(stripEpisode(v.name)))
  const nameNoYear = nameNorm.replace(/(19|20)\d{2}$/, '')
  const seriesNorm = ipNorm(ip.series)
  if (!baseNorm) return 0

  const exact = nameNorm === baseNorm || nameNoYear === baseNorm || (seriesNorm && seriesNorm === baseNorm)
  // 短片 / One-Shot 只认片名完全相同，不能被「雷神」这种长片名里的词误吸
  if (strictExact && !exact) return 0

  let score = 0
  if (nameNorm === baseNorm || nameNoYear === baseNorm) score = 140
  else if (seriesNorm && seriesNorm === baseNorm) score = 125

  const keyHit = (key: string, weight: number): number => {
    if (key.length < 2 || baseNorm.length < 2) return 0
    if (baseNorm.startsWith(key) || key.startsWith(baseNorm)) {
      return (88 + Math.min(key.length, 8) * 2) * weight
    }
    if (baseNorm.includes(key) || key.includes(baseNorm)) {
      return (72 + Math.min(key.length, 8)) * weight
    }
    return 0
  }

  score = Math.max(score, keyHit(nameNorm, 1), keyHit(nameNoYear, 0.95), keyHit(seriesNorm, 0.9))

  for (const alias of ALIAS[baseNorm] ?? []) {
    if (nameNorm.includes(alias) || seriesNorm.includes(alias) || keyHit(alias, 1) > 0) {
      score = Math.max(score, 132)
    }
  }

  // 特别篇：避免和同系列正片/续集撞车
  if (baseNorm.includes('特别篇') && nameNorm.includes('特别篇')) score += 60

  const no = ip.no ?? 1
  if (season > 0) {
    if (kind !== 'tv') return 0
    score += no === season ? 55 : -80
  } else if (epLike && kind === 'tv') {
    score += no === 1 ? 8 : -10
  }

  // 片名里夹带的系列序号，比如「美国队长2：冬日战士」「复仇者联盟5：毁灭之日」
  const digitHit = /^(.*?[^\d])(\d+)(?:[^\d].*)?$/.exec(baseNorm)
  if (digitHit && kind === 'movie') {
    const prefix = digitHit[1]
    const targetNo = Number(digitHit[2])
    if (seriesNorm === prefix || nameNorm.startsWith(prefix)) {
      score += no === targetNo ? 48 : -28
    }
  }
  // 没写序号时，同系列里默认优先第一部 / 第一季（微弱加权，不压过更精确的片名匹配）
  if (
    !digitHit &&
    season === 0 &&
    score > 0 &&
    (baseNorm.startsWith(seriesNorm) ||
      seriesNorm.startsWith(baseNorm) ||
      baseNorm.startsWith(nameNorm) ||
      nameNorm.startsWith(baseNorm))
  ) {
    if (no === 1) score += 6
  }

  if (score > 0 && v.pic) score += 1.5
  return score
}

export function matchTimelineVod(
  items: Vod[],
  item: TimelineItemLike
): Vod | null {
  const zh = item.zh
  const en = item.en
  const hint = item.match
  const base = baseOf(zh)
  const baseNorm = ipNorm(base)
  if (!baseNorm || !items.length) return null

  const season = seasonOf(zh, en)
  const epLike = /第\s*\d+\s*[-–—~至]?\s*\d*\s*集|episode/i.test(zh + ' ' + en)
  const isShort = /（短片）|\(one-shot\)|短片/i.test(zh + ' ' + en)

  const hintSeries = hint?.series ? ipNorm(hint.series) : ''
  const hintKeyword = hint?.keyword ? ipNorm(hint.keyword) : ''

  let best: { v: Vod; s: number } | null = null
  for (const v of items) {
    const ip = v.ip
    if (!ip) continue
    const kind = ip.kind === 'tv' ? 'tv' : 'movie'

    let s = 0
    if (hint && (hintSeries || hint.kind || hint.no != null || hint.year != null || hintKeyword)) {
      if (hint.kind && kind !== hint.kind) continue
      if (hint.year != null) {
        const y = vodYear(v)
        if (y && y !== hint.year) continue
      }
      if (hintKeyword) {
        const nm = ipNorm(v.name)
        if (!nm.includes(hintKeyword) && !ipNorm(ip.series).includes(hintKeyword)) continue
      }
      if (hintSeries) {
        const seriesNorm = ipNorm(ip.series)
        const nameNorm = ipNorm(stripSeason(stripEpisode(v.name)))
        if (seriesNorm !== hintSeries && !nameNorm.includes(hintSeries)) continue
      }
      s = 500
      if (hint.no != null) s += (ip.no ?? 1) === hint.no ? 40 : -120
    } else {
      let wantKind: 'movie' | 'tv' | undefined
      if (isShort) wantKind = 'movie'
      else if (season > 0 || epLike) wantKind = 'tv'
      s = scoreCandidate(v, baseNorm, season, epLike, wantKind, isShort)
    }
    if (s <= 0) continue
    if (!best || s > best.s) best = { v, s }
  }
  return best?.v ?? null
}

/** 打开弹窗时复用主进程缓存的 IP 片库；扫描中会轻量轮询直到完成 */
export function useTimelineVods(owner: 'marvel' | 'dc', active: boolean): { vods: Vod[]; ready: boolean } {
  const [vods, setVods] = useState<Vod[]>([])
  const [ready, setReady] = useState(false)

  useEffect(() => {
    if (!active) return
    let alive = true
    let timer = 0
    setReady(false)
    const pull = async (): Promise<void> => {
      try {
        const r = await window.api.ip.feed(owner, false)
        if (!alive) return
        setVods(r.items)
        if (r.running) {
          timer = window.setTimeout(() => void pull(), 900)
          return
        }
      } catch {
        /* 拿不到片库时全部走搜索兜底 */
      }
      if (alive) setReady(true)
    }
    void pull()
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [owner, active])

  return { vods, ready }
}