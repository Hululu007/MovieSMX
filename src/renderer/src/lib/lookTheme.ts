import { bgThemeFor, hexToRgb, legacyBgFor, themeFor } from '@/lib/themes'

export interface LookThemeSettings {
  accent?: string
  bgColor?: string
  ambient?: number
  textBrightness?: number
}

function clampNum(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw)
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback
}

/** 文字亮度：以主题原文字色为基准，50 原样，0 压到纯黑，100 提到纯白 */
function textBrightnessColor(hex: string, level: number): string {
  const [r, g, b] = hexToRgb(hex)
  const t = clampNum(level, 50, 0, 100)
  const k = Math.abs(t - 50) / 50
  const target = t < 50 ? 0 : 255
  const mix = (c: number): number => Math.round(c + (target - c) * k)
  return `rgb(${mix(r)}, ${mix(g)}, ${mix(b)})`
}

/**
 * 把主题色 / 背景色相关 CSS 变量落到 :root。
 * App 的全局 effect 和个性化取色面板的实时预览共用这一份，保证预览和最终效果一致。
 */
export function applyLookTheme(root: HTMLElement, settings: LookThemeSettings): void {
  const th = themeFor(settings.accent || '#3b82f6')
  const bgTh = bgThemeFor(settings.bgColor || legacyBgFor(settings.accent || '#3b82f6'))
  const [r, g, b] = hexToRgb(th.v)
  root.style.setProperty('--accent', th.v)
  root.style.setProperty('--accent-dim', `rgba(${r}, ${g}, ${b}, 0.18)`)
  root.style.setProperty('--accent-line', `rgba(${r}, ${g}, ${b}, 0.5)`)
  root.style.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, 0.10)`)
  // 底色独立于主题色：深灰 / 纯黑 / 任意纯色背景都从这里落到整站
  root.style.setProperty('--bg', bgTh.bg)
  root.style.setProperty('--bg-2', bgTh.bg2)
  root.style.setProperty('--bg-3', bgTh.bg3)
  root.style.setProperty('--sidebar-top', bgTh.side)
  const amb = Number(settings.ambient ?? 1)
  const mul = bgTh.glowMul ?? 1
  const glowA = (amb === 0 ? 0 : amb === 2 ? 0.2 : 0.09) * mul
  const glowB = (amb === 0 ? 0 : amb === 2 ? 0.1 : 0.05) * mul
  root.style.setProperty('--ambient-a', glowA > 0 ? `rgba(${r}, ${g}, ${b}, ${glowA})` : 'transparent')
  root.style.setProperty('--ambient-b', glowB > 0 ? `rgba(${r}, ${g}, ${b}, ${glowB})` : 'transparent')
  // 强调色是浅色（黑主题的银白）时按钮文字用深色，深色强调色用白字
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  root.style.setProperty('--accent-fg', lum > 0.62 ? '#0b0d10' : '#ffffff')
  root.dataset.ambient = String(amb)
  root.dataset.light = bgTh.light ? 'on' : 'off'
  // 文字亮度：0 压到纯黑，50 保持主题原文字色，100 提到纯白
  const textLevel = clampNum(settings.textBrightness, 50, 0, 100)
  const baseText = bgTh.light
    ? ['#111827', '#374151', '#6b7280', '#9ca3af']
    : ['#f2f4f7', '#a7afbb', '#7b8492', '#58606c']
  root.style.setProperty('--text', textBrightnessColor(baseText[0], textLevel))
  root.style.setProperty('--text-2', textBrightnessColor(baseText[1], textLevel))
  root.style.setProperty('--text-3', textBrightnessColor(baseText[2], textLevel))
  root.style.setProperty('--text-4', textBrightnessColor(baseText[3], textLevel))
  const [kr, kg, kb] = hexToRgb(bgTh.bg)
  root.style.setProperty('--bg-key', `${kr},${kg},${kb}`)
}