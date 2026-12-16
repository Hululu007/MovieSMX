/**
 * 个性化主题：四套基础色（黑 / 白 / 灰 / 深蓝）+ 任意自定义取色。
 * 每套主题同时决定强调色（按钮/选中/进度条）和整套界面底色（app 底、面板、侧栏），
 * 白主题会把整套界面切到浅色底。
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
  /** 浅色底主题（文字/分隔线自动反转） */
  light?: boolean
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

/** 按强调色调出一套同色系深底：背景要能明显看出这个颜色 */
function tinted(accent: string): ThemeDef {
  return {
    name: '自定义',
    v: accent,
    bg: mixHex('#0a0c11', accent, 0.24),
    bg2: mixHex('#151922', accent, 0.28),
    bg3: mixHex('#202531', accent, 0.3),
    side: mixHex('#10141c', accent, 0.26),
    glowMul: 1
  }
}

export const THEMES: ThemeDef[] = [
  {
    name: '黑',
    v: '#e5e7eb',
    bg: '#000000',
    bg2: '#0f0f11',
    bg3: '#1a1a1d',
    side: '#050506',
    glowMul: 0
  },
  {
    name: '白',
    v: '#111827',
    bg: '#e9edf3',
    bg2: '#ffffff',
    bg3: '#dde3ec',
    side: '#ffffff',
    glowMul: 0.4,
    light: true
  },
  {
    name: '灰',
    v: '#a3acb9',
    bg: '#1a1c20',
    bg2: '#24272c',
    bg3: '#2e3238',
    side: '#212429',
    glowMul: 0.5
  },
  {
    name: '深蓝',
    v: '#3b82f6',
    bg: '#0a1122',
    bg2: '#121b31',
    bg3: '#1a2742',
    side: '#0d162a',
    glowMul: 1
  }
]

/** 旧版 9 套主题的强调色映射到四套基础色，老设置升级后不至于落空 */
const LEGACY: Record<string, string> = {
  '#8b5cf6': '灰',
  '#f97316': '灰',
  '#22c55e': '灰',
  '#ec4899': '灰',
  '#06b6d4': '深蓝',
  '#94a3b8': '灰'
}

/** 找强调色对应的预设；找不到就按它自动调一套 */
export function themeFor(accent: string): ThemeDef {
  const raw = String(accent || '#3b82f6').toLowerCase()
  const legacyName = LEGACY[raw]
  if (legacyName) {
    const hit = THEMES.find((t) => t.name === legacyName)
    if (hit) return hit
  }
  return (
    THEMES.find((t) => t.v.toLowerCase() === raw) ?? tinted(/^#[0-9a-f]{6}$/.test(raw) ? raw : '#3b82f6')
  )
}

/** 是否是四套预设之一（不是则算自定义色） */
export function isPresetAccent(accent: string): boolean {
  const a = String(accent || '').toLowerCase()
  return THEMES.some((t) => t.v.toLowerCase() === a || t.name === LEGACY[a])
}