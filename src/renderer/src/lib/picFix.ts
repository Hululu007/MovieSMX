/**
 * 封面补图：站点把老片的图删了、或者图床换了地址，卡片上就只剩一个字。
 * 同一部片别的站往往还留着图，所以这里失败时去同名片源里捞几张备用。
 *
 * 结果缓存 5 分钟（空结果也缓存）：既不会两秒内反复搜同一个片名，
 * 也不会因为某一次搜索超时就永久判死、以后再也不补图。
 * 返回的是「候选列表」而不是单张——候选自己的图床也常挂，得能一张一张往下退。
 */
const TTL = 5 * 60_000
const cache = new Map<string, { at: number; list: string[] }>()

export async function altPics(name: string, siteId: string, vodId: string): Promise<string[]> {
  const key = name.trim()
  if (!key) return []
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL) return hit.list
  try {
    const list = await window.api.others(siteId, vodId, key)
    const out: string[] = []
    for (const v of list) {
      const p = (v.pic ?? '').trim()
      if (p && !out.includes(p)) out.push(p)
      if (out.length >= 3) break
    }
    cache.set(key, { at: Date.now(), list: out })
    return out
  } catch {
    /* 搜不到就算了，还有首字占位；不写缓存，下次还能再试 */
    return []
  }
}
