import { useEffect, useRef, useState } from 'react'
import { BG_THEMES, THEMES, hexToRgb, isHexColor } from '@/lib/themes'
import { applyLookTheme } from '@/lib/lookTheme'
import { getSettings, updateSettings, useStore } from '@/store'
import { Icon } from '@/components/Icon'
import bgStars from '@/assets/bg-stars.jpg'
import bgMist from '@/assets/bg-mist.jpg'
import bgCity from '@/assets/bg-city.jpg'
import bgSilk from '@/assets/bg-silk.jpg'
import bgForest from '@/assets/bg-forest.jpg'
import bgNebula from '@/assets/bg-nebula.jpg'
import bgSunset from '@/assets/bg-sunset.jpg'
import bgGold from '@/assets/bg-gold.jpg'
import bgAurora from '@/assets/bg-aurora.jpg'
import bgSakura from '@/assets/bg-sakura.jpg'

/** 内置底图：key 写进 settings.bgImage，与本地路径同一个字段。 */
const BUILTIN_BGS: { key: string; label: string; src: string }[] = [
  { key: 'star', label: '夜空', src: bgStars },
  { key: 'mist', label: '雾山', src: bgMist },
  { key: 'city', label: '夜城', src: bgCity },
  { key: 'silk', label: '流光', src: bgSilk },
  { key: 'forest', label: '翠林', src: bgForest },
  { key: 'nebula', label: '紫霞', src: bgNebula },
  { key: 'sunset', label: '绯红', src: bgSunset },
  { key: 'gold', label: '金暮', src: bgGold },
  { key: 'aurora', label: '极光', src: bgAurora },
  { key: 'sakura', label: '樱粉', src: bgSakura }
]

function clampNum(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw)
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback
}

const BG_BASE = BG_THEMES[0]
const ACCENT_BASE = THEMES[0]
const MAX_CUSTOM_SWATCHES = 5

function cleanSwatches(raw: unknown, base: string): string[] {
  if (!Array.isArray(raw)) return []
  const baseLower = base.toLowerCase()
  const out: string[] = []
  for (const item of raw) {
    const c = typeof item === 'string' ? item.trim().toLowerCase() : ''
    if (!isHexColor(c) || c === baseLower || out.includes(c)) continue
    out.push(c)
    if (out.length >= MAX_CUSTOM_SWATCHES) break
  }
  return out
}

function hexToHsv(hex: string): { h: number; s: number; v: number } {
  const [r0, g0, b0] = hexToRgb(hex)
  const r = r0 / 255
  const g = g0 / 255
  const b = b0 / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return { h, s: max === 0 ? 0 : d / max, v: max }
}

function hsvToHex(h: number, s: number, v: number): string {
  const c = v * s
  const x = c * (1 - Math.abs(((h % 360) / 60) % 2 - 1))
  const m = v - c
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) [r, g, b] = [c, x, 0]
  else if (h < 120) [r, g, b] = [x, c, 0]
  else if (h < 180) [r, g, b] = [0, c, x]
  else if (h < 240) [r, g, b] = [0, x, c]
  else if (h < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  const to = (n: number): string =>
    Math.max(0, Math.min(255, Math.round((n + m) * 255)))
      .toString(16)
      .padStart(2, '0')
  return `#${to(r)}${to(g)}${to(b)}`
}

function ColorAddPanel({
  title,
  initial,
  onPreview,
  onCancel,
  onConfirm
}: {
  title: string
  initial: string
  onPreview: (color: string) => void
  onCancel: () => void
  onConfirm: (color: string) => void
}): JSX.Element {
  const start = isHexColor(initial) ? initial : '#3b82f6'
  const [hsv, setHsv] = useState(() => hexToHsv(start))
  const areaRef = useRef<HTMLDivElement>(null)
  const color = hsvToHex(hsv.h, hsv.s, hsv.v)

  const pickAt = (clientX: number, clientY: number): void => {
    const el = areaRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const s = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)))
    const v = Math.max(0, Math.min(1, 1 - (clientY - r.top) / Math.max(1, r.height)))
    const next = { ...hsv, s, v }
    setHsv(next)
    onPreview(hsvToHex(next.h, next.s, next.v))
  }

  return (
    <div className="look-cp" role="group" aria-label={title}>
      <div className="look-cp-head">
        <span>{title}</span>
        <button type="button" className="look-cp-x" aria-label="取消" title="取消" onClick={onCancel}>
          <Icon name="close" size={12} />
        </button>
      </div>
      <div className="look-cp-body">
        <div
          ref={areaRef}
          className="look-cp-area"
          style={{
            background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv.h} 100% 50%))`
          }}
          onPointerDown={(e) => {
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
            pickAt(e.clientX, e.clientY)
          }}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
            pickAt(e.clientX, e.clientY)
          }}
        >
          <span
            className="look-cp-dot"
            style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: color }}
          />
        </div>
        <div className="look-cp-readout">
          <span className="look-cp-preview" style={{ background: color }} />
          <span className="look-cp-hex">{color.toUpperCase()}</span>
        </div>
      </div>
      <input
        type="range"
        className="look-cp-hue"
        aria-label="色相"
        min={0}
        max={360}
        step={1}
        value={Math.round(hsv.h)}
        onChange={(e) => {
          const h = Number(e.target.value)
          const next = { ...hsv, h }
          setHsv(next)
          onPreview(hsvToHex(next.h, next.s, next.v))
        }}
      />
      <div className="look-cp-foot">
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          取消
        </button>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => onConfirm(color)}>
          确定
        </button>
      </div>
    </div>
  )
}

/** 个性化：背景色 + 主题色 / 内置底图 / 显示强度与全局亮度、对比度 */
export function LookPanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const accent = isHexColor(settings.accent || '') ? (settings.accent || '').toLowerCase() : ACCENT_BASE.v
  const bgColor = isHexColor(settings.bgColor || '') ? (settings.bgColor || '').toLowerCase() : BG_BASE.color
  const bgSwatches = cleanSwatches(settings.bgSwatches, BG_BASE.color)
  const accentSwatches = cleanSwatches(settings.accentSwatches, ACCENT_BASE.v)
  const bgActive = bgColor === BG_BASE.color.toLowerCase()
  const accentActive = accent === ACCENT_BASE.v.toLowerCase()
  const [picking, setPicking] = useState(false)
  const [adding, setAdding] = useState<'bg' | 'accent' | null>(null)
  const [preview, setPreview] = useState<{ kind: 'bg' | 'accent'; color: string } | null>(null)
  const previewingRef = useRef(false)
  const blur = clampNum(settings.bgBlur, 7, 0, 30)
  const strength = clampNum(settings.bgStrength, 100, 0, 100)
  const brightness = clampNum(settings.bgBrightness, 26, 0, 100)
  const contrast = clampNum(settings.bgContrast, 0, -100, 100)
  const textLevel = clampNum(settings.textBrightness, 50, 0, 100)
  const bgImage = settings.bgImage || ''
  const bgOn = settings.bgOn !== false
  const isBuiltin = BUILTIN_BGS.some((b) => b.key === bgImage)

  async function chooseBg(): Promise<void> {
    if (picking) return
    setPicking(true)
    try {
      const path = await window.api.pickBgImage()
      if (path) updateSettings({ bgImage: path })
    } finally {
      setPicking(false)
    }
  }

  const initialFor = (kind: 'bg' | 'accent'): string =>
    kind === 'bg'
      ? bgColor !== BG_BASE.color.toLowerCase()
        ? bgColor
        : '#1e3a8a'
      : accent !== ACCENT_BASE.v.toLowerCase()
        ? accent
        : '#8b5cf6'

  // 打开取色面板后，拖动取色区 / 色相条时把候选颜色实时落到整站；
  // 取消或关闭时按当前真实设置恢复，确认后直接沿用设置更新后的颜色。
  useEffect(() => {
    const root = document.documentElement
    if (adding && preview?.kind === adding) {
      applyLookTheme(
        root,
        adding === 'bg' ? { ...settings, bgColor: preview.color } : { ...settings, accent: preview.color }
      )
      previewingRef.current = true
    } else if (previewingRef.current) {
      applyLookTheme(root, getSettings())
      previewingRef.current = false
    }
  }, [adding, preview, settings])

  useEffect(
    () => () => {
      if (previewingRef.current) {
        applyLookTheme(document.documentElement, getSettings())
        previewingRef.current = false
      }
    },
    []
  )

  const toggleAdding = (kind: 'bg' | 'accent'): void => {
    if (adding === kind) {
      setAdding(null)
      setPreview(null)
      return
    }
    setAdding(kind)
    setPreview({ kind, color: initialFor(kind) })
  }

  const confirmAdd = async (color: string): Promise<void> => {
    const c = color.toLowerCase()
    try {
      if (adding === 'bg') {
        if (c === BG_BASE.color.toLowerCase()) {
          await updateSettings({ bgColor: BG_BASE.color })
        } else {
          const next = bgSwatches.includes(c) ? bgSwatches : [...bgSwatches, c].slice(0, MAX_CUSTOM_SWATCHES)
          await updateSettings({ bgColor: c, bgSwatches: next })
        }
      } else if (adding === 'accent') {
        if (c === ACCENT_BASE.v.toLowerCase()) {
          await updateSettings({ accent: ACCENT_BASE.v })
        } else {
          const next = accentSwatches.includes(c)
            ? accentSwatches
            : [...accentSwatches, c].slice(0, MAX_CUSTOM_SWATCHES)
          await updateSettings({ accent: c, accentSwatches: next })
        }
      }
    } finally {
      setAdding(null)
      setPreview(null)
    }
  }

  const removeBgSwatch = (color: string): void => {
    const c = color.toLowerCase()
    const next = bgSwatches.filter((x) => x !== c)
    if (bgColor === c) void updateSettings({ bgColor: BG_BASE.color, bgSwatches: next })
    else void updateSettings({ bgSwatches: next })
  }

  const removeAccentSwatch = (color: string): void => {
    const c = color.toLowerCase()
    const next = accentSwatches.filter((x) => x !== c)
    if (accent === c) void updateSettings({ accent: ACCENT_BASE.v, accentSwatches: next })
    else void updateSettings({ accentSwatches: next })
  }

  return (
    <div className="panel look-panel">
      <div className="look-section">
        <div className="look-color-line">
          <div className="look-color-group">
            <span className="kv-key">背景色</span>
            <div className="theme-row look-color-dots">
              <button
                type="button"
                title={`${BG_BASE.name}背景（默认）`}
                aria-label={`背景色 ${BG_BASE.name}`}
                aria-pressed={bgActive}
                className={`theme-dot theme-dot-solid${bgActive ? ' on' : ''}`}
                style={{ background: BG_BASE.color }}
                onClick={() => updateSettings({ bgColor: BG_BASE.color })}
              />
              {bgSwatches.map((c) => (
                <div className="theme-dot-wrap" key={c}>
                  <button
                    type="button"
                    title={`背景色 ${c.toUpperCase()}（右键删除）`}
                    aria-label={`背景色 ${c}`}
                    aria-pressed={bgColor === c}
                    className={`theme-dot theme-dot-solid${bgColor === c ? ' on' : ''}`}
                    style={{ background: c }}
                    onClick={() => updateSettings({ bgColor: c })}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      removeBgSwatch(c)
                    }}
                  />
                  <button
                    type="button"
                    className="theme-dot-del"
                    title="删除这个颜色"
                    aria-label={`删除背景色 ${c}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      removeBgSwatch(c)
                    }}
                  >
                    −
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="theme-add"
                disabled={bgSwatches.length >= MAX_CUSTOM_SWATCHES}
                title={bgSwatches.length >= MAX_CUSTOM_SWATCHES ? '最多保存 5 个自定义背景色' : '添加自定义背景色'}
                aria-label="添加自定义背景色"
                onClick={() => toggleAdding('bg')}
              >
                <Icon name="plus" size={11} />
              </button>
            </div>
          </div>

          <div className="look-color-group">
            <span className="kv-key">主题色</span>
            <div className="theme-row look-color-dots">
              <button
                type="button"
                title={`${ACCENT_BASE.name}主题色（默认）`}
                aria-label={`主题色 ${ACCENT_BASE.name}`}
                aria-pressed={accentActive}
                className={`theme-dot theme-dot-solid${accentActive ? ' on' : ''}`}
                style={{ background: ACCENT_BASE.v }}
                onClick={() => updateSettings({ accent: ACCENT_BASE.v })}
              />
              {accentSwatches.map((c) => (
                <div className="theme-dot-wrap" key={c}>
                  <button
                    type="button"
                    title={`主题色 ${c.toUpperCase()}（右键删除）`}
                    aria-label={`主题色 ${c}`}
                    aria-pressed={accent === c}
                    className={`theme-dot theme-dot-solid${accent === c ? ' on' : ''}`}
                    style={{ background: c }}
                    onClick={() => updateSettings({ accent: c })}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      removeAccentSwatch(c)
                    }}
                  />
                  <button
                    type="button"
                    className="theme-dot-del"
                    title="删除这个颜色"
                    aria-label={`删除主题色 ${c}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      removeAccentSwatch(c)
                    }}
                  >
                    −
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="theme-add"
                disabled={accentSwatches.length >= MAX_CUSTOM_SWATCHES}
                title={accentSwatches.length >= MAX_CUSTOM_SWATCHES ? '最多保存 5 个自定义主题色' : '添加自定义主题色'}
                aria-label="添加自定义主题色"
                onClick={() => toggleAdding('accent')}
              >
                <Icon name="plus" size={11} />
              </button>
            </div>
          </div>
        </div>
        {adding ? (
          <ColorAddPanel
            key={adding}
            title={adding === 'bg' ? '添加背景色' : '添加主题色'}
            initial={initialFor(adding)}
            onPreview={(c) => setPreview({ kind: adding, color: c })}
            onCancel={() => {
              setAdding(null)
              setPreview(null)
            }}
            onConfirm={(c) => void confirmAdd(c)}
          />
        ) : null}
      </div>

      <div className="look-section">
        <div className="look-section-head">
          <span className="kv-key">背景底图</span>
          <div className="bg-pick-row">
            <button type="button" className="btn btn-sm" disabled={picking} onClick={() => void chooseBg()}>
              <Icon name="file" size={13} /> {bgImage && !isBuiltin ? '更换图片' : '选择图片'}
            </button>
            {bgImage ? (
              <button
                type="button"
                role="switch"
                aria-checked={bgOn}
                aria-label="显示背景底图"
                title={bgOn ? '底图：显示中，点击临时关闭（不删除）' : '底图：已关闭，点击恢复显示'}
                className={`switch${bgOn ? ' on' : ''}`}
                onClick={() => updateSettings({ bgOn: !bgOn })}
              >
                <span />
              </button>
            ) : null}
            {bgImage && !isBuiltin ? (
              <button
                type="button"
                className="btn btn-sm"
                title="去掉自定义底图"
                onClick={() => updateSettings({ bgImage: '', bgOn: true })}
              >
                清除
              </button>
            ) : null}
          </div>
        </div>
        <div className="bg-builtin-row">
          {BUILTIN_BGS.map((b) => (
            <button
              key={b.key}
              type="button"
              className={`bg-builtin-thumb${bgImage === b.key ? ' on' : ''}`}
              title={`内置底图：${b.label}`}
              aria-pressed={bgImage === b.key}
              onClick={() => updateSettings({ bgImage: b.key, bgOn: true })}
            >
              <img src={b.src} alt={b.label} />
              <span>{b.label}</span>
            </button>
          ))}
        </div>
        <div className="look-sliders">
          <div className="bg-blur-row">
            <span className="bg-blur-label">显示强度</span>
            <input
              type="range"
              className="bg-blur-range"
              aria-label="背景底图显示强度"
              min={0}
              max={100}
              step={5}
              value={strength}
              disabled={!bgImage || !bgOn}
              onChange={(e) => updateSettings({ bgStrength: Number(e.target.value) })}
            />
            <span className="bg-blur-val">{strength}%</span>
          </div>
          <div className="bg-blur-row">
            <span className="bg-blur-label">背景模糊</span>
            <input
              type="range"
              className="bg-blur-range"
              aria-label="背景模糊值"
              min={0}
              max={30}
              step={1}
              value={blur}
              disabled={!bgImage || !bgOn}
              onChange={(e) => updateSettings({ bgBlur: Number(e.target.value) })}
            />
            <span className="bg-blur-val">{blur}px</span>
          </div>
        </div>
      </div>

      <div className="look-section">
        <div className="look-section-head">
          <span className="kv-key">全局画面</span>
        </div>
        <div className="look-sliders">
          <div className="bg-blur-row">
            <span className="bg-blur-label">全局亮度</span>
            <input
              type="range"
              className="bg-blur-range"
              aria-label="全局亮度"
              min={0}
              max={100}
              step={1}
              value={brightness}
              onChange={(e) => updateSettings({ bgBrightness: Number(e.target.value) })}
            />
            <span className="bg-blur-val">{brightness}%</span>
          </div>
          <div className="bg-blur-row">
            <span className="bg-blur-label">全局对比度</span>
            <input
              type="range"
              className="bg-blur-range"
              aria-label="全局对比度"
              min={-100}
              max={100}
              step={1}
              value={contrast}
              onChange={(e) => updateSettings({ bgContrast: Number(e.target.value) })}
            />
            <span className="bg-blur-val">{contrast > 0 ? `+${contrast}` : contrast}</span>
          </div>
          <div className="bg-blur-row">
            <span className="bg-blur-label">文字亮度</span>
            <input
              type="range"
              className="bg-blur-range"
              aria-label="文字亮度"
              min={0}
              max={100}
              step={1}
              value={textLevel}
              onChange={(e) => updateSettings({ textBrightness: Number(e.target.value) })}
            />
            <span className="bg-blur-val">{textLevel}%</span>
          </div>
        </div>
      </div>
    </div>
  )
}