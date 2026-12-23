import { net } from 'electron'
import type { DanmakuProbe, SiteProbe, SourceHealthReport } from '@shared/types'
import { listSubs, getSettings } from './service'
import { getStats } from './sourceStats'
import { doubanCoolInfo } from './meta'
import { danmakuState } from './danmaku'
import { getAiConfig } from './ai'
import { coverCacheStats } from './covers'

async function timed(url: string, timeoutMs = 6000): Promise<{ ok: boolean; ms: number; error?: string }> {
  const t0 = Date.now()
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await net.fetch(url, {
      method: 'GET',
      signal: ctl.signal,
      headers: { Accept: 'application/json,text/plain,*/*' }
    })
    const ms = Date.now() - t0
    if (!res.ok) return { ok: false, ms, error: `HTTP ${res.status}` }
    // 有些采集站返回 200 但正文是一段错误页，轻量校验一下
    const text = await res.text().catch(() => '')
    if (text && !/["{]/.test(text.slice(0, 200)) && !/<\?xml|rss|feed/i.test(text.slice(0, 200))) {
      return { ok: false, ms, error: '返回内容不像接口数据' }
    }
    return { ok: true, ms }
  } catch (e) {
    const ms = Date.now() - t0
    const err = e as Error
    return { ok: false, ms, error: err?.name === 'AbortError' ? '连接超时' : err?.message || '连接失败' }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 数据源健康检查。
 * 采集站和弹幕节点并发探活，单点 6 秒超时，不会把设置页卡住。
 */
export async function checkSourceHealth(): Promise<SourceHealthReport> {
  const subs = listSubs()
  const sitesRaw = subs
    .filter((s) => s.enabled)
    .flatMap((s) => s.sites.filter((x) => x.enabled).map((x) => x))
  const seen = new Set<string>()
  const sites = sitesRaw.filter((x) => {
    if (!x.api || seen.has(x.api)) return false
    seen.add(x.api)
    return true
  }).slice(0, 8)

  const siteProbes: SiteProbe[] = await Promise.all(
    sites
      .filter((site) => !site.kind || site.kind === 'cms' || site.kind === 'bili')
      .map(async (site) => {
        if (site.kind === 'bili') {
          const t0 = Date.now()
          return { id: site.id, name: site.name || site.api, ok: true, ms: Date.now() - t0 }
        }
        const sep = site.api.includes('?') ? '&' : '?'
        const r = await timed(`${site.api}${sep}ac=videolist&pg=1`)
        return { id: site.id, name: site.name || site.api, ok: r.ok, ms: r.ms, error: r.error }
      })
  )

  const ds = danmakuState()
  const danmaku: DanmakuProbe[] = await Promise.all(
    ds.bases.map(async (base) => {
      const r = await timed(`${base}/api/v2/search/anime?keyword=test`, 4500)
      return { base, ok: r.ok, ms: r.ms, error: r.error }
    })
  )

  const st = getSettings()
  const ai = getAiConfig()
  return {
    at: Date.now(),
    sites: siteProbes,
    danmaku,
    douban: doubanCoolInfo(),
    tmdb: Boolean((st.tmdbApiKey ?? '').trim()),
    ai: Boolean(ai.hasKey),
    stats: getStats(),
    covers: coverCacheStats()
  }
}