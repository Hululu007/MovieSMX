import { useState } from 'react'
import { THEMES, themeFor } from '@/lib/themes'
import { updateSettings, useStore } from '@/store'
import { Icon } from '@/components/Icon'
import bgStars from '@/assets/bg-stars.jpg'
import bgMist from '@/assets/bg-mist.jpg'
import bgCity from '@/assets/bg-city.jpg'
import bgSilk from '@/assets/bg-silk.jpg'

/** 内置底图：key 写进 settings.bgImage，与本地路径同一个字段。 */
const BUILTIN_BGS: { key: string; label: string; src: string }[] = [
  { key: 'star', label: '夜空', src: bgStars },
  { key: 'mist', label: '雾山', src: bgMist },
  { key: 'city', label: '夜城', src: bgCity },
  { key: 'silk', label: '流光', src: bgSilk }
]

/** 个性化：黑白灰深蓝四套基础主题 + 自定义取色 / 内置或本地底图（可临时关闭不清除）+ 模糊值 / 氛围光 / 毛玻璃。 */
export function LookPanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const accent = settings.accent || '#3b82f6'
  const theme = themeFor(accent)
  const activeName = THEMES.some((t) => t.name === theme.name) ? theme.name : ''
  const [picking, setPicking] = useState(false)
  const blur = Math.max(0, Math.min(30, Number(settings.bgBlur ?? 8) || 0))
  const bgImage = settings.bgImage || ''
  const bgOn = settings.bgOn !== false
  const isBuiltin = BUILTIN_BGS.some((b) => b.key === bgImage)
  const bgName = isBuiltin
    ? BUILTIN_BGS.find((b) => b.key === bgImage)?.label || ''
    : bgImage
      ? bgImage.split(/[\\/]/).pop() || bgImage
      : ''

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
      <div className="kv kv-col">
        <div className="kv-key">基础主题</div>
        <div className="kv-value">
          <div className="theme-row theme-row-basic">
            {THEMES.map((t) => (
              <button
                key={t.name}
                type="button"
                title={`${t.name}主题`}
                aria-label={`主题 ${t.name}`}
                aria-pressed={activeName === t.name}
                className={`theme-dot theme-dot-lg${activeName === t.name ? ' on' : ''}`}
                style={{
                  background:
                    t.name === '白'
                      ? `linear-gradient(135deg, #ffffff 0 48%, ${t.v} 48% 100%)`
                      : `linear-gradient(135deg, ${t.bg} 0 48%, ${t.v} 48% 100%)`
                }}
                onClick={() => updateSettings({ accent: t.v })}
              >
                <span>{t.name}</span>
              </button>
            ))}
          </div>
          <div className="theme-custom">
            <span className="theme-custom-label">自定义颜色</span>
            <label className="theme-pick-wrap" title="选一个喜欢的颜色，界面底色和按钮都会跟着变">
              <input
                type="color"
                aria-label="自定义主题色"
                value={/^#[0-9a-f]{6}$/i.test(theme.v) ? theme.v : '#3b82f6'}
                onChange={(e) => updateSettings({ accent: e.target.value.toLowerCase() })}
              />
              <span className={`theme-pick-swatch${activeName ? '' : ' on'}`} style={{ background: theme.v }} />
              <span className="theme-pick-hex">{theme.v.toUpperCase()}</span>
            </label>
          </div>
          <span className="muted kv-hint">
            背景底色、面板、按钮和进度条一起变色；白色是整套浅色界面。播放画面不受影响。
          </span>
        </div>
      </div>

      <div className="kv kv-col">
        <div className="kv-key">背景底图</div>
        <div className="kv-value">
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
          <div className="bg-pick-row">
            <button type="button" className="btn btn-sm" disabled={picking} onClick={() => void chooseBg()}>
              <Icon name="file" size={13} /> {bgImage && !isBuiltin ? '更换图片' : '选择本地图片'}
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
            <span className="bg-pick-name muted" title={bgName || '还没选底图'}>
              {bgName || '未设置'}
            </span>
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
          <span className="muted kv-hint">内置四张直接点选，或选一张本地图片铺在软件后面；开关只隐藏不删除，模糊随时调（0=清晰）。</span>
        </div>
      </div>

      <div className="kv">
        <div className="kv-key">背景氛围光</div>
        <div className="kv-value">
          <div className="seg seg-sm" role="group" aria-label="背景氛围光">
            {[
              { v: 0, label: '关' },
              { v: 1, label: '轻' },
              { v: 2, label: '强' }
            ].map((o) => (
              <button
                key={o.v}
                type="button"
                className={(settings.ambient ?? 1) === o.v ? 'on' : ''}
                onClick={() => updateSettings({ ambient: o.v })}
              >
                {o.label}
              </button>
            ))}
          </div>
          <span className="muted kv-hint">界面背后的一层主题色柔光。</span>
        </div>
      </div>

      <div className="kv">
        <div className="kv-key">面板毛玻璃</div>
        <div className="kv-value">
          <button
            type="button"
            role="switch"
            aria-checked={settings.glass !== false}
            aria-label="面板毛玻璃"
            title={settings.glass !== false ? '毛玻璃：开' : '毛玻璃：关'}
            className={`switch${settings.glass !== false ? ' on' : ''}`}
            onClick={() => updateSettings({ glass: settings.glass === false })}
          >
            <span />
          </button>
          <span className="muted kv-hint">卡片、弹窗、菜单用半透明磨砂底。</span>
        </div>
      </div>
    </div>
  )
}