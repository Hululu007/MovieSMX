import type { SiteHealth, SiteHealthMap } from './types'

/** 刚挂过的源先晾 10 分钟，别让人一等就换回同一个坑 */
export const HEALTH_COOLDOWN = 10 * 60 * 1000

/**
 * 站点健康度打分：0~1，越大越该优先。
 *
 * 主进程记账、渲染层决定换源顺序，两边得用同一套算法，所以放在 shared 里。
 * 没数据的新站给 0.6 中间值：不去挤掉已经证明好用的站，也不至于垫在一直挂的站后面。
 */
export function healthScore(map: SiteHealthMap | undefined, id: string): number {
  const h = map?.[id]
  if (!h || h.ok + h.fail === 0) return 0.6
  // 拉普拉斯平滑：一次成功不算封神，一次失败也不打入冷宫
  let s = (h.ok + 0.5) / (h.ok + h.fail + 1)
  const sample = h.ok + h.fail
  // 连续多用几次仍明显播不成：不再只靠 10 分钟冷却，长期沉底，换源时自动排到最后
  if (sample >= 3 && h.ok / sample < 0.35 && h.failAt >= h.okAt) s = Math.min(s, 0.08)
  if (h.ms > 0) {
    if (h.ms <= 2500) s += 0.12
    else if (h.ms <= 6000) s += 0.05
    else if (h.ms >= 15000) s -= 0.15
  }
  if (h.failAt > h.okAt && Date.now() - h.failAt < HEALTH_COOLDOWN) s -= 0.2
  return Math.max(0, Math.min(1, s))
}

/** 一句话读数，界面上打标用 */
export function healthLabel(h: SiteHealth | undefined): string {
  if (!h || h.ok + h.fail === 0) return ''
  const rate = Math.round((h.ok / (h.ok + h.fail)) * 100)
  if (h.ms <= 0) return `成功率 ${rate}%`
  const ms = h.ms >= 10000 ? `${(h.ms / 1000).toFixed(0)}s` : `${(h.ms / 1000).toFixed(1)}s`
  return `成功率 ${rate}% · 首帧 ${ms}`
}

/** 按健康度排一遍，分数高的在前；同分保持原顺序 */
export function rankByHealth<T extends { siteId: string }>(list: T[], map: SiteHealthMap | undefined): T[] {
  return list
    .map((item, i) => ({ item, i, s: healthScore(map, item.siteId) }))
    .sort((a, b) => (b.s === a.s ? a.i - b.i : b.s - a.s))
    .map((x) => x.item)
}
