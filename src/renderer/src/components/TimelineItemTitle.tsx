import type { JSX } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Vod } from '@shared/types'
import { matchTimelineVod, timelineSearchWord, type TimelineItemLike } from '@/lib/timelineMatch'

interface Props {
  item: TimelineItemLike
  vods: Vod[]
  ready: boolean
}

/** 时间线里的片名：有片源时跳详情，没片源时给搜索入口 */
export function TimelineItemTitle({ item, vods, ready }: Props): JSX.Element {
  const navigate = useNavigate()
  const vod = ready ? matchTimelineVod(vods, item) : null
  const searchWord = timelineSearchWord(item.zh)

  return (
    <div className="mcu-tl-zh">
      {vod ? (
        <button
          type="button"
          className="mcu-tl-title-link"
          title={`查看《${vod.name}》详情`}
          onClick={() =>
            navigate(`/detail/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}`)
          }
        >
          {item.zh}
        </button>
      ) : (
        <span>{item.zh}</span>
      )}
      {ready && !vod ? (
        <button
          type="button"
          className="mcu-tl-search-link"
          title={`去搜索页搜「${searchWord}」`}
          onClick={() => navigate(`/search?wd=${encodeURIComponent(searchWord)}`)}
        >
          未找到片源，搜索一下？
        </button>
      ) : null}
      {item.note ? <span className="mcu-tl-tag">{item.note}</span> : null}
    </div>
  )
}