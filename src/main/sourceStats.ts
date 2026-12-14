import type { SiteHealth, SiteHealthMap } from '@shared/types'
import { healthLabel } from '@shared/health'
import { JsonFile } from './store'

/**
 * 站点健康度账本。
 *
 * 原来换源是纯轮询：谁在前就试谁，试过的跳过。用久了其实心里有数——
 * 哪家站十次九次能开，哪家站十次有八次转圈。这里把这笔账记下来：
 * 每播起来一次记 ok 和首帧耗时，每次换源（等于「这个源没播成」）记一次 fail。
 *
 * 存 data\source-stats.json。打分算法在 shared\health.ts，渲染层排换源顺序时用同一套。
 */
const store = new JsonFile<SiteHealthMap>('source-stats.json', {})

export function getStats(): SiteHealthMap {
  return store.get()
}

/** 记一次结果：ms 只有成功时有意义（从点开到第一帧花了多久） */
export function hit(siteId: string, ok: boolean, ms = 0): SiteHealthMap {
  if (!siteId) return store.get()
  const cur = store.get()
  const h: SiteHealth = cur[siteId] ?? { ok: 0, fail: 0, ms: 0, okAt: 0, failAt: 0 }
  if (ok) {
    h.ok += 1
    h.okAt = Date.now()
    if (ms > 0) {
      const n = h.ok
      h.ms = Math.round(h.ms > 0 ? (h.ms * (n - 1) + ms) / n : ms)
    }
  } else {
    h.fail += 1
    h.failAt = Date.now()
  }
  const next = { ...cur, [siteId]: h }
  store.set(next)
  return next
}

/** 一句话读数（界面上和主进程用同一个格式） */
export { healthLabel }
