import { useEffect, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '@/components/Icon'
import { MCU_TIMELINE, MCU_TIMELINE_AS_OF } from '@/data/mcuTimeline'
import { TimelineItemTitle } from '@/components/TimelineItemTitle'
import { useTimelineVods } from '@/lib/timelineMatch'

export const MCU_TIMELINE_SOURCE_URL =
  'https://www.marvel.com/articles/movies/mcu-timeline-order-disney-plus'

interface Props {
  open: boolean
  onClose: () => void
}

export function McuTimelineDialog({ open, onClose }: Props): JSX.Element | null {
  const { vods, ready } = useTimelineVods('marvel', open)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, onClose])

  if (!open) return null

  return createPortal(
    <div
      className="mcu-tl-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="mcu-tl-panel"
        role="dialog"
        aria-modal="true"
        aria-label="漫威电影宇宙官方时间线中英对照"
      >
        <header className="mcu-tl-head">
          <div className="mcu-tl-titling">
            <h2>漫威电影宇宙 · 官方时间线</h2>
            <p>
              Marvel Cinematic Universe Timeline · 中英对照 · {MCU_TIMELINE_AS_OF.zh} /{' '}
              {MCU_TIMELINE_AS_OF.en}
            </p>
          </div>
          <div className="mcu-tl-head-actions">
            <button
              type="button"
              className="mcu-tl-link"
              title="打开 Marvel 官方时间线页面"
              onClick={() => void window.api.openExternal(MCU_TIMELINE_SOURCE_URL)}
            >
              <Icon name="link" size={12} />
              官方原网页
            </button>
            <button type="button" className="mcu-tl-close" title="关闭" onClick={onClose}>
              <Icon name="close" size={16} />
            </button>
          </div>
        </header>

        <div className="mcu-tl-hint">
          <span>自上而下：剧情年代从早到晚</span>
          <span>Oldest → Newest</span>
        </div>

        <div className="mcu-tl-scroll">
          {MCU_TIMELINE.map((row) => (
            <section className="mcu-tl-year" key={row.year}>
              <div className="mcu-tl-year-label">{row.year}</div>
              <div className="mcu-tl-items">
                {row.items.map((item) => (
                  <div className="mcu-tl-item" key={item.en}>
                    <TimelineItemTitle item={item} vods={vods} ready={ready} />
                    <div className="mcu-tl-en">{item.en}</div>
                  </div>
                ))}
              </div>
            </section>
          ))}

          <footer className="mcu-tl-note">
            <p>注：《洛基》与《假如…？》发生在主时间线之外，未列入本表。</p>
            <p>
              Note: <em>Loki</em> and <em>What If...?</em> take place outside the main timeline and are
              not listed above.
            </p>
            <p className="mcu-tl-source">
              整理自 Marvel 官方《See the Complete MCU Timeline on Disney+》 / Compiled from Marvel’s
              official MCU timeline
            </p>
          </footer>
        </div>
      </div>
    </div>,
    document.body
  )
}