import { THEMES } from '@/lib/themes'
import { updateSettings, useStore } from '@/store'

/** 个性化：氛围主题 / 背景氛围光 / 面板毛玻璃。
 *  原来放在设置页里，现在收进顶栏衣服按钮的浮层面板。 */
export function LookPanel(): JSX.Element {
  const settings = useStore((s) => s.settings)
  const accent = settings.accent || '#3b82f6'
  return (
    <div className="panel look-panel">
      <div className="kv kv-col">
        <div className="kv-key">氛围主题</div>
        <div className="kv-value">
          <div className="theme-row">
            {THEMES.map((t) => (
              <button
                key={t.v}
                type="button"
                title={t.name}
                aria-label={`氛围主题 ${t.name}`}
                className={`theme-dot${accent.toLowerCase() === t.v.toLowerCase() ? ' on' : ''}`}
                style={{ background: `linear-gradient(135deg, ${t.bg} 0 48%, ${t.v} 48% 100%)` }}
                onClick={() => updateSettings({ accent: t.v })}
              >
                <span>{t.name}</span>
              </button>
            ))}
          </div>
          <span className="muted kv-hint">
            按钮、选中态、进度条换色，整个界面的底色和氛围光也跟着换。播放画面不受影响。
          </span>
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
          <span className="muted kv-hint">侧栏和内容区背后的一层主题色柔光，关掉就是纯黑背景。</span>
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
          <span className="muted kv-hint">卡片、弹窗、菜单用半透明磨砂底；关掉是实心深灰。</span>
        </div>
      </div>
    </div>
  )
}