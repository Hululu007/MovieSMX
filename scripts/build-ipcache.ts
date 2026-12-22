/**
 * 重新生成漫威 / DC 内置片池快照（build/ipcache.json）
 *
 * 用法：
 *   npx esbuild scripts/build-ipcache.ts --bundle --platform=node --format=cjs --outfile=%TEMP%\build-ipcache.cjs
 *   node %TEMP%\build-ipcache.cjs "E:\Program Files\MovieSMX\data"
 *
 * 扫描当前可用片源，把认得出的漫威 / DC 影片写死进随包资源。
 * 以后有新片，重跑一次脚本并重新打包即可。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ipKeywords, ipTagOf } from '../src/shared/ipdb'
import type { Vod } from '../src/shared/types'

const DATA = process.argv[2] || 'E:\\Program Files\\MovieSMX\\data'
const OUT = process.argv[3] || join(__dirname, '..', 'build', 'ipcache.json')
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface Site {
  id: string
  name: string
  api: string
  enabled?: boolean
}

interface RawVod {
  vod_id?: number | string
  vod_name?: string
  vod_sub?: string
  vod_pic?: string
  vod_remarks?: string
  vod_year?: string
  vod_area?: string
  vod_lang?: string
  vod_actor?: string
  vod_director?: string
  vod_content?: string
  vod_score?: string | number
  type_name?: string
}

function stripTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .trim()
}

function toVod(raw: RawVod, siteId: string, siteName: string): Vod {
  return {
    siteId,
    siteName,
    vodId: String(raw.vod_id ?? ''),
    name: (raw.vod_name ?? '').trim(),
    sub: stripTags(raw.vod_sub ?? '').replace(/\s+/g, ' ').slice(0, 300),
    pic: raw.vod_pic ?? '',
    remarks: raw.vod_remarks ?? '',
    year: raw.vod_year ?? '',
    area: raw.vod_area ?? '',
    lang: raw.vod_lang ?? '',
    actor: raw.vod_actor ?? '',
    director: raw.vod_director ?? '',
    content: stripTags(raw.vod_content ?? ''),
    score: raw.vod_score ? String(raw.vod_score) : '',
    typeName: raw.type_name ?? ''
  }
}

function apiUrl(api: string, ac: string, wd: string): string {
  const u = new URL(api.trim())
  u.searchParams.set('ac', ac)
  u.searchParams.set('wd', wd)
  return u.toString()
}

async function fetchJson(url: string, ms: number): Promise<{ list?: RawVod[] } | null> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), ms)
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: { 'User-Agent': UA, Accept: 'application/json,text/html,*/*' }
    })
    if (!res.ok) return null
    return (await res.json()) as { list?: RawVod[] }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function searchSite(site: Site, wd: string): Promise<Vod[]> {
  const one = async (ac: string): Promise<Vod[]> => {
    const j = await fetchJson(apiUrl(site.api, ac, wd), 8000)
    return (j?.list ?? [])
      .map((r) => toVod(r, site.id, site.name))
      .filter((v) => v.name && v.vodId)
  }
  const both = await Promise.allSettled([one('detail'), one('videolist')])
  for (const r of both) {
    if (r.status === 'fulfilled' && r.value.length) return r.value
  }
  return []
}

function adaptSites(): Site[] {
  try {
    const raw = JSON.parse(readFileSync(join(DATA, 'subs.json'), 'utf8')) as {
      enabled?: boolean
      sites?: Site[]
    }[]
    const list = raw
      .filter((s) => s.enabled !== false)
      .flatMap((s) => s.sites ?? [])
      .filter((s) => s.enabled !== false)
    if (list.length) return list
  } catch {
    /* ignore */
  }
  return []
}

function bundledPicUrls(): Set<string> {
  const out = new Set<string>()
  try {
    const idx = JSON.parse(readFileSync(join(process.cwd(), 'build', 'ipcovers', 'index.json'), 'utf8')) as Record<string, string>
    for (const u of Object.values(idx)) out.add(u)
  } catch {
    /* ignore */
  }
  return out
}

async function imageOk(url: string): Promise<boolean> {
  if (!/^https?:\/\//i.test(url)) return false
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 6000)
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: { 'User-Agent': UA, Accept: 'image/*,*/*;q=0.8' }
    })
    const type = (res.headers.get('content-type') || '').toLowerCase()
    await res.body?.cancel()
    return res.ok && type.startsWith('image/')
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** 同一部片多站都有：优先挑规则表年份对得上的，再挑内置海报已覆盖的，最后挑现在真能下载的封面 */
async function chooseVariant(list: Vod[], known: Set<string>): Promise<Vod> {
  const withPic = list.filter((v) => v.pic)
  if (!withPic.length) return list[0]
  const canonical = String(list[0].ip?.year ?? '')
  const yearHit = canonical ? withPic.filter((v) => String(v.year ?? '').includes(canonical)) : []
  const candidates = yearHit.length ? yearHit : withPic
  const hit = candidates.find((v) => known.has(v.pic))
  if (hit) return hit
  for (const v of candidates) {
    if (await imageOk(v.pic)) return v
  }
  return candidates[0]
}

function keyOf(v: Vod): string {
  return `${v.ip?.owner}|${v.ip?.series}|${v.ip?.kind}|${v.ip?.no}|${v.ip?.year ?? v.year ?? ''}`
}

async function pool<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++
      out[idx] = await fn(items[idx])
    }
  })
  await Promise.all(workers)
  return out
}

async function main(): Promise<void> {
  const sites = adaptSites()
  if (!sites.length) throw new Error('没有可用片源（subs.json 为空）')
  // 先用一个关键词探活（重试一次，避开偶发超时），只扫真正能响应的站，别把 18 个站全打满
  const probe = await pool(sites, 4, async (s) => {
    let list = await searchSite(s, '钢铁侠')
    if (!list.length) {
      await new Promise((r) => setTimeout(r, 500))
      list = await searchSite(s, '钢铁侠')
    }
    return { s, list }
  })
  const alive = probe.filter((p) => p.list.length > 0).map((p) => p.s)
  const use = alive.length ? alive : sites.slice(0, 4)
  console.log('可用片源:', use.map((s) => s.name).join(' / '))

  const known = bundledPicUrls()
  let prev: Record<string, { at: number; items: Vod[] }> | null = null
  try {
    if (existsSync(OUT)) prev = JSON.parse(readFileSync(OUT, 'utf8'))
  } catch {
    prev = null
  }
  const result: Record<string, { at: number; items: Vod[] }> = {}
  for (const owner of ['marvel', 'dc'] as const) {
    const kws = ipKeywords(owner)
    const buckets = new Map<string, Vod[]>()
    const seen = new Set<string>()
    await pool(kws, 8, async (kw) => {
      const lists = await Promise.all(use.map((s) => searchSite(s, kw)))
      for (const list of lists) {
        for (const v of list) {
          const tag = ipTagOf(v.name, v.year, v.typeName)
          if (!tag || tag.owner !== owner) continue
          const key = `${v.siteId}-${v.vodId}`
          if (seen.has(key)) continue
          seen.add(key)
          const item = { ...v, ip: tag }
          const bk = keyOf(item)
          const arr = buckets.get(bk) ?? []
          arr.push(item)
          buckets.set(bk, arr)
        }
      }
      process.stderr.write('.')
    })
    const scanned = await pool([...buckets.values()], 6, (arr) => chooseVariant(arr, known))
    // 以规则表里的 canonical 年份做键，同一部片在不同站的年份写法会归到一条；
    // 旧快照里还能被规则认出来的条目作为兜底，认不出的脏数据直接丢弃。
    const byKey = new Map<string, Vod>()
    for (const v of scanned) byKey.set(keyOf(v), v)
    for (const old of prev?.[owner]?.items ?? []) {
      const t = old.ip ? ipTagOf(old.name, old.year, old.typeName) : null
      // 只保留现在还能按规则认出来的旧条目：规则收紧或片名标错后，
      // 像「假如爱有天意」「钢铁之心(电影版)」这种旧脏数据要能自动掉出去。
      if (!t || t.owner !== owner) continue
      const v = { ...old, ip: { ...old.ip, ...t } }
      const had = byKey.get(keyOf(v))
      if (!had || (!had.pic && v.pic)) byKey.set(keyOf(v), v)
    }
    const items = [...byKey.values()]
    result[owner] = { at: Date.now(), items }
    const movie = items.filter((v) => (v.ip?.kind ?? 'movie') === 'movie').length
    const tv = items.length - movie
    console.log(`\n${owner}: ${items.length} 部（电影 ${movie} / 剧集 ${tv}）`)
  }
  mkdirSync(join(OUT, '..'), { recursive: true })
  writeFileSync(OUT, JSON.stringify(result))
  console.log('已写入', OUT)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})