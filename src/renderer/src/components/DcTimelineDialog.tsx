import { useEffect, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '@/components/Icon'
import {
  DC_TIMELINE,
  DC_TIMELINE_AS_OF,
  DC_TIMELINE_SOURCE_URL
} from '@/data/dcTimeline'
import { TimelineItemTitle } from '@/components/TimelineItemTitle'
import { useTimelineVods } from '@/lib/timelineMatch'

interface Props {
  open: boolean
  onClose: () => void
}

export { DC_TIMELINE_SOURCE_URL }

export function DcTimelineDialog({ open, onClose }: Props): JSX.Element | null {
  const { vods, ready } = useTimelineVods('dc', open)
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
        aria-label="DC 宇宙剧情时间线中英对照（粉丝整理版）"
      >
        <header className="mcu-tl-head">
          <div className="mcu-tl-titling">
            <h2>DC 宇宙 · 剧情时间线</h2>
            <p>
              DC Universe Timeline · 中英对照 · {DC_TIMELINE_AS_OF.zh} / {DC_TIMELINE_AS_OF.en}
            </p>
          </div>
          <div className="mcu-tl-head-actions">
            <button
              type="button"
              className="mcu-tl-link"
              title="打开 SlashFilm 关于这份粉丝时间线的报道"
              onClick={() => void window.api.openExternal(DC_TIMELINE_SOURCE_URL)}
            >
              <Icon name="link" size={12} />
              来源报道
            </button>
            <button type="button" className="mcu-tl-close" title="关闭" onClick={onClose}>
              <Icon name="close" size={16} />
            </button>
          </div>
        </header>

        <div className="mcu-tl-hint">
          <span>自上而下：剧情年代从早到晚 · 粉丝整理版</span>
          <span>Oldest → Newest · Fan-compiled</span>
        </div>

        <div className="mcu-tl-scroll">
          {DC_TIMELINE.map((row) => (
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
            <p>
              注：本表按 comicbookcollide 整理的粉丝时间线排列，詹姆斯·古恩曾评论“挺不错”，但不是
              DC Studios 官方发布的时间线表。
            </p>
            <p>
              Note: This fan-compiled timeline was praised by James Gunn as “pretty good,” but is not
              an official timeline released by DC Studios.
            </p>
            <p>
              其中《自杀小队》《和平使者》第一季与《蓝甲虫》属于旧 DCEU 作品，被软纳入 / 重设定进
              DCU；《绿灯侠》前半段设定在 2016 年，后半段跳至 2026 年。
            </p>
            <p className="mcu-tl-source">
              来源：SlashFilm 报道 / Source: SlashFilm report
            </p>
          </footer>
        </div>
      </div>
    </div>,
    document.body
  )
}