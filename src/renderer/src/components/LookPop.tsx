import { useState } from 'react'
import { BG_THEMES, THEMES, bgThemeFor, isHexColor, legacyBgFor, themeFor } from '@/lib/themes'
import { updateSettings, useStore } from '@/store'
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

/** 个性化：背景色 + 主题色 / 内置底图 / 显示强度与全局亮度、对比度 */
export function LookPanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const accent = settings.accent || '#3b82f6'
  const theme = themeFor(accent)
  const bgColor = settings.bgColor || legacyBgFor(accent)
  const bgTheme = bgThemeFor(bgColor)
  const bgActive = BG_THEMES.some((t) => t.color.toLowerCase() === bgColor.toLowerCase())
  const accentActive = THEMES.some((t) => t.v.toLowerCase() === theme.v.toLowerCase())
  const [picking, setPicking] = useState(false)
  const blur = clampNum(settings.bgBlur, 0, 0, 30)
  const strength = clampNum(settings.bgStrength, 100, 0, 100)
  const brightness = clampNum(settings.bgBrightness, 50, 0, 100)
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

  return (
    <div className="panel look-panel">
      <div className="look-section">
        <div className="look-color-line">
          <div className="look-color-group">
            <span className="kv-key">背景色</span>
            <div className="theme-row look-color-dots">
              {BG_THEMES.map((t) => (
                <button
                  key={t.name}
                  type="button"
                  title={`${t.name}背景`}
                  aria-label={`背景色 ${t.name}`}
                  aria-pressed={bgActive && bgColor.toLowerCase() === t.color.toLowerCase()}
                  className={`theme-dot theme-dot-solid${bgActive && bgColor.toLowerCase() === t.color.toLowerCase() ? ' on' : ''}`}
                  style={{ background: t.color }}
                  onClick={() => updateSettings({ bgColor: t.color })}
                />
              ))}
            </div>
            <label
              className="theme-pick-wrap look-color-pick"
              title={`自定义背景色（当前 ${bgTheme.color.toUpperCase()}）`}
            >
              <input
                type="color"
                aria-label="自定义背景色"
                value={isHexColor(bgColor) ? bgColor : '#0a1122'}
                onChange={(e) => updateSettings({ bgColor: e.target.value.toLowerCase() })}
              />
              <span className={`theme-pick-swatch mosaic${!bgActive ? ' on' : ''}`} aria-hidden />
            </label>
          </div>

          <div className="look-color-group">
            <span className="kv-key">主题色</span>
            <div className="theme-row look-color-dots">
              {THEMES.map((t) => (
                <button
                  key={t.name}
                  type="button"
                  title={`${t.name}主题色`}
                  aria-label={`主题色 ${t.name}`}
                  aria-pressed={accentActive && theme.v.toLowerCase() === t.v.toLowerCase()}
                  className={`theme-dot theme-dot-solid${accentActive && theme.v.toLowerCase() === t.v.toLowerCase() ? ' on' : ''}`}
                  style={{ background: t.v }}
                  onClick={() => updateSettings({ accent: t.v })}
                />
              ))}
            </div>
            <label
              className="theme-pick-wrap look-color-pick"
              title={`自定义主题色（当前 ${theme.v.toUpperCase()}）`}
            >
              <input
                type="color"
                aria-label="自定义主题色"
                value={isHexColor(theme.v) ? theme.v : '#3b82f6'}
                onChange={(e) => updateSettings({ accent: e.target.value.toLowerCase() })}
              />
              <span
                className={`theme-pick-swatch${accentActive ? '' : ' on'}`}
                style={{ background: theme.v }}
              />
            </label>
          </div>
        </div>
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