/**
 * 氛围主题预设：一个主题同时决定强调色（按钮/选中/进度条）和整套底色
 * （app 底、次级面板、侧栏）。自定义/未知色值时按强调色自动调出一套同色系深底。
 */
export interface ThemeDef {
  name: string
  /** 强调色 */
  v: string
  /** 主背景 */
  bg: string
  /** 次级背景（输入框、面板底） */
  bg2: string
  /** 三级背景 */
  bg3: string
  /** 侧栏顶部色（往下渐到 bg） */
  side: string
  /** 氛围光强度倍率，0=不带氛围光（纯黑） */
  glowMul: number
}

function clamp(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)))
}

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex ?? '').trim())
  if (!m) return [59, 130, 246]
  let h = m[1]
  if (h.length === 3) h = h.split('').map((c) => c + c).join('')
  const n = parseInt(h, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function toHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((x) => clamp(x).toString(16).padStart(2, '0')).join('')}`
}

/** 两色线性混合，t=0 取 a，t=1 取 b */
export function mixHex(a: string, b: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(a)
  const [r2, g2, b2] = hexToRgb(b)
  return toHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t)
}

/** 按强调色调出一套同色系深底 */
function tinted(accent: string): ThemeDef {
  return {
    name: '自定义',
    v: accent,
    bg: mixHex('#0a0c0f', accent, 0.1),
    bg2: mixHex('#14171c', accent, 0.14),
    bg3: mixHex('#1b1f26', accent, 0.16),
    side: mixHex('#111419', accent, 0.1),
    glowMul: 1
  }
}

export const THEMES: ThemeDef[] = [
  { name: '经典蓝', v: '#3b82f6', bg: '#0b0d10', bg2: '#14171c', bg3: '#1b1f26', side: '#111419', glowMul: 1 },
  { name: '暮光紫', v: '#8b5cf6', bg: '#100c18', bg2: '#191426', bg3: '#221b33', side: '#161022', glowMul: 1 },
  { name: '暖阳橙', v: '#f97316', bg: '#140f0a', bg2: '#1f1710', bg3: '#2a2016', side: '#1c130c', glowMul: 1 },
  { name: '森林绿', v: '#22c55e', bg: '#0a130e', bg2: '#111e16', bg3: '#18291f', side: '#0e1a12', glowMul: 1 },
  { name: '玫瑰粉', v: '#ec4899', bg: '#140b10', bg2: '#210f19', bg3: '#2d1622', side: '#1c0e15', glowMul: 1 },
  { name: '赛博青', v: '#06b6d4', bg: '#081214', bg2: '#0e1d21', bg3: '#14282e', side: '#0b191c', glowMul: 1 },
  { name: '冰川灰', v: '#94a3b8', bg: '#0e1014', bg2: '#181b20', bg3: '#20242a', side: '#14171c', glowMul: 1 },
  { name: '深灰', v: '#a3acb9', bg: '#1a1c20', bg2: '#24272c', bg3: '#2e3238', side: '#212429', glowMul: 0.5 },
  { name: '纯黑', v: '#e5e7eb', bg: '#000000', bg2: '#0d0d0f', bg3: '#17171a', side: '#060607', glowMul: 0 }
]

/** 找强调色对应的预设；找不到就按它自动调一套 */
export function themeFor(accent: string): ThemeDef {
  const a = String(accent || '#3b82f6').toLowerCase()
  return THEMES.find((t) => t.v.toLowerCase() === a) ?? tinted(accent || '#3b82f6')
}