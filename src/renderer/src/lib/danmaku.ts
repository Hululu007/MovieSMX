/** 弹幕显示区域：10%~100% 的连续比例，同时兼容旧存档里的 full / half / quarter */
export function dmArea(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return Math.min(1, Math.max(0.1, v))
  const legacy: Record<string, number> = { full: 1, half: 0.5, quarter: 0.25 }
  return legacy[String(v)] ?? 0.5
}

/** 同上，取百分比整数，给面板显示用 */
export function dmAreaPct(v: unknown): number {
  return Math.round(dmArea(v) * 100)
}
