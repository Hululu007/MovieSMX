/**
 * 个性化颜色：背景色与主题色分开。
 * 背景色只决定底色、面板层级和深浅（浅色底自动切浅色文字）；
 * 主题色只决定按钮、选中态、进度条这些强调色。
 */
export interface BgThemeDef {
  name: string
  /** 选中的纯色底色 */
  color: string
  /** 主背景 */
  bg: string
  /** 次级背景（输入框、面板底） */
  bg2: string
  /** 三级背景 */
  bg3: string
  /** 侧栏顶部色（往下渐到 bg） */
  side: string
  /** 氛围光强度倍率，0=不带（纯黑） */
  glowMul: number
  /** 浅色底主题（文字/分隔线自动反转） */
  light?: boolean
}

export interface ThemeDef {
  name: string
  /** 主题强调色 */
  v: string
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

export function isHexColor(s: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(String(s ?? '').trim())
}

/**
 * 背景色预设：全部是纯色，不再用渐变点糊在一起。
 * 颜色球用能一眼分出蓝 / 绿 / 红 / 紫的中间调，不再是一排接近黑的圆点。
 */
export const BG_THEMES: BgThemeDef[] = [
  {
    name: '炭灰',
    color: '#2c313a',
    bg: '#2c313a',
    bg2: '#373d48',
    bg3: '#434a57',
    side: '#252a32',
    glowMul: 0.5
  },
  {
    name: '海蓝',
    color: '#244a80',
    bg: '#244a80',
    bg2: '#2e5b9a',
    bg3: '#396db5',
    side: '#1e3f6e',
    glowMul: 1
  },
  {
    name: '松绿',
    color: '#245c46',
    bg: '#245c46',
    bg2: '#2e7056',
    bg3: '#388469',
    side: '#1e4e3b',
    glowMul: 0.8
  },
  {
    name: '酒红',
    color: '#6b2337',
    bg: '#6b2337',
    bg2: '#812c44',
    bg3: '#973652',
    side: '#5c1d30',
    glowMul: 0.8
  },
  {
    name: '星紫',
    color: '#463178',
    bg: '#463178',
    bg2: '#553d91',
    bg3: '#6549ab',
    side: '#3c2a68',
    glowMul: 0.8
  },
  {
    name: '浅色',
    color: '#e9edf3',
    bg: '#e9edf3',
    bg2: '#ffffff',
    bg3: '#dde3ec',
    side: '#ffffff',
    glowMul: 0.4,
    light: true
  }
]

/** 主题色预设：只决定按钮/选中态等强调色 */
export const THEMES: ThemeDef[] = [
  { name: '蓝', v: '#3b82f6', glowMul: 1 },
  { name: '紫', v: '#8b5cf6', glowMul: 1 },
  { name: '绿', v: '#22c55e', glowMul: 1 },
  { name: '青', v: '#06b6d4', glowMul: 1 },
  { name: '橙', v: '#f97316', glowMul: 1 },
  { name: '粉', v: '#ec4899', glowMul: 1 }
]

/** 旧版「一套主题同时管底色和强调色」留下的值：没单独存背景色时按旧主题补一个底色 */
export function legacyBgFor(accent: string): string {
  const a = String(accent || '').toLowerCase()
  if (a === '#e5e7eb') return '#000000'
  if (a === '#111827') return '#e9edf3'
  if (a === '#a3acb9') return '#1a1c20'
  if (a === '#3b82f6') return '#0a1122'
  if (a === '#8b5cf6') return '#1a1c20'
  if (isHexColor(a)) return mixHex('#0a0c11', a, 0.24)
  return '#0a1122'
}

/** 任意纯色底调出一套同色系层级 */
export function bgThemeFor(color?: string): BgThemeDef {
  const raw = String(color || '').trim().toLowerCase()
  const preset = BG_THEMES.find((t) => t.color.toLowerCase() === raw)
  if (preset) return preset
  const bg = isHexColor(raw) ? raw : '#0a1122'
  const [r, g, b] = hexToRgb(bg)
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  if (lum > 0.62) {
    return {
      name: '自定义',
      color: bg,
      bg,
      bg2: mixHex(bg, '#ffffff', 0.65),
      bg3: mixHex(bg, '#000000', 0.06),
      side: mixHex(bg, '#ffffff', 0.85),
      glowMul: 0.4,
      light: true
    }
  }
  return {
    name: '自定义',
    color: bg,
    bg,
    bg2: mixHex(bg, '#ffffff', 0.055),
    bg3: mixHex(bg, '#ffffff', 0.11),
    side: mixHex(bg, '#000000', 0.22),
    glowMul: 1
  }
}

/** 找强调色对应的预设；找不到就按自定义色处理 */
export function themeFor(accent: string): ThemeDef {
  const raw = String(accent || '#3b82f6').toLowerCase()
  const hit = THEMES.find((t) => t.v.toLowerCase() === raw)
  if (hit) return hit
  return { name: '自定义', v: isHexColor(raw) ? raw : '#3b82f6', glowMul: 1 }
}

/** 是否是预设强调色 */
export function isPresetAccent(accent: string): boolean {
  const a = String(accent || '').toLowerCase()
  return THEMES.some((t) => t.v.toLowerCase() === a)
}