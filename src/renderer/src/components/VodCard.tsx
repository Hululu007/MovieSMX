import { Link } from 'react-router-dom'
import type { Vod } from '@shared/types'
import { useStore } from '@/store'
import { Poster } from './Poster'
import { specOf } from '@/lib/spec'
import { cardMeta } from '@/lib/cardMeta'
import { useDoubanMark } from './DoubanMarkMenu'

export function VodCard({ vod, eager }: { vod: Vod; eager?: boolean }): JSX.Element {
  const to = `/detail/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}`
  const showSpec = useStore((s) => s.settings.specBadges !== false)
  const specs = showSpec ? specOf(vod.name, vod.remarks, vod.sub) : []
  const { openMenu } = useDoubanMark()
  // 顺带把这张卡的资料带到详情页，先铺版面再去补简介/选集
  return (
    <Link
      className="vod-card"
      to={to}
      state={vod}
      title={vod.name}
      onContextMenu={(e) => openMenu(vod, e)}
    >
      <Poster
        src={vod.pic}
        name={vod.name}
        year={vod.year}
        sub={vod.sub}
        siteId={vod.siteId}
        vodId={vod.vodId}
        eager={eager}
      />
      {specs.length ? (
        <div className="spec-badges" aria-hidden>
          {specs.map((s) => (
            <span key={s.key} className={`spec-badge is-${s.key}`}>
              {s.label}
            </span>
          ))}
        </div>
      ) : null}
      <div className="vod-card-body">
        <div className="vod-card-name">{vod.name}</div>
        <div className="vod-card-sub">{cardMeta(vod.remarks, vod.year, vod.siteName, vod.area, vod.typeName)}</div>
      </div>
    </Link>
  )
}