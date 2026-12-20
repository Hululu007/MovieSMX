import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { CtxMenu } from '@/components/CtxMenu'
import type { CtxItem } from '@/components/CtxMenu'
import { fmtTime, relativeTime, watchPercent } from '@/lib/format'
import { cardMeta } from '@/lib/cardMeta'
import { loadLibrary, useStore } from '@/store'

type View = 'card' | 'list'

const VIEW_KEY = 'moviesmx.continue.view'

export function Continue(): JSX.Element {
  const history = useStore((s) => s.history)
  const [view, setView] = useState<View>(() => (localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'card'))
  const [menu, setMenu] = useState<{ x: number; y: number; items: CtxItem[] } | null>(null)

  const pick = (v: View): void => {
    setView(v)
    localStorage.setItem(VIEW_KEY, v)
  }

  return (
    <div className="page">
      <div className="cat-bar">
        <h2 className="page-title">继续观看</h2>
        <div className="cat-tools">
          {history.length ? <span className="cat-count">{history.length} 部</span> : null}
          <div className="seg seg-sm" role="group" aria-label="展示方式">
            <button
              type="button"
              className={view === 'card' ? 'on' : ''}
              title="海报网格"
              onClick={() => pick('card')}
            >
              <Icon name="grid" size={14} /> 海报
            </button>
            <button
              type="button"
              className={view === 'list' ? 'on' : ''}
              title="列表：带上次观看时间、片源和进度"
              onClick={() => pick('list')}
            >
              <Icon name="list" size={14} /> 列表
            </button>
          </div>
        </div>
      </div>

      {history.length ? (
        view === 'card' ? (
          <div className="continue-grid">
            {history.map((group) => {
              const item = group.items[0]
              const p = watchPercent(item)
              return (
                <Link
                  className="continue-card"
                  key={group.key}
                  to={`/play/${encodeURIComponent(item.siteId)}/${encodeURIComponent(item.vodId)}/${item.lineIndex}/${item.epIndex}?n=${encodeURIComponent(group.name)}`}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setMenu({
                      x: e.clientX,
                      y: e.clientY,
                      items: [
                        {
                          label: '删除记录',
                          danger: true,
                          onClick: () => {
                            void window.api.library
                              .removeHistory(item.siteId, item.vodId)
                              .then(() => void loadLibrary())
                          }
                        }
                      ]
                    })
                  }}
                >
                  <div className="continue-poster">
                    <Poster
                      src={item.pic || group.pic}
                      name={group.name}
                      siteId={item.siteId}
                      vodId={item.vodId}
                      noBadge
                    />
                    <span className="continue-play">
                      <Icon name="play" size={18} />
                    </span>
                    <span className="continue-ep">{item.epName || `第 ${item.epIndex + 1} 集`}</span>
                    {p !== null ? (
                      <span className="continue-bar">
                        <span style={{ width: `${Math.max(2, p)}%` }} />
                      </span>
                    ) : null}
                  </div>
                  <div className="continue-title" title={group.name}>
                    {group.name}
                  </div>
                  <div className="continue-sub">
                    {[
                      item.duration > item.position
                        ? `还剩 ${fmtTime(item.duration - item.position)}`
                        : relativeTime(item.updatedAt),
                      cardMeta('', item.year, '', item.area, item.typeName)
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </Link>
              )
            })}
          </div>
        ) : (
          <div className="cw-list">
            <div className="cw-head">
              <span className="cw-c1">影片</span>
              <span className="cw-c2">集数</span>
              <span className="cw-c3">进度</span>
              <span className="cw-c4">片源</span>
              <span className="cw-c5">上次观看</span>
              <span className="cw-c6" />
            </div>
            {history.map((group) => {
              const item = group.items[0]
              const p = watchPercent(item)
              return (
                <Link
                  className="cw-row"
                  key={group.key}
                  to={`/play/${encodeURIComponent(item.siteId)}/${encodeURIComponent(item.vodId)}/${item.lineIndex}/${item.epIndex}?n=${encodeURIComponent(group.name)}`}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setMenu({
                      x: e.clientX,
                      y: e.clientY,
                      items: [
                        {
                          label: '删除记录',
                          danger: true,
                          onClick: () => {
                            void window.api.library
                              .removeHistory(item.siteId, item.vodId)
                              .then(() => void loadLibrary())
                          }
                        }
                      ]
                    })
                  }}
                >
                  <span className="cw-c1 cw-title">
                    <span className="cw-poster">
                      <Poster
                        src={item.pic || group.pic}
                        name={group.name}
                        siteId={item.siteId}
                        vodId={item.vodId}
                        noBadge
                      />
                    </span>
                    <span className="cw-name">{group.name}</span>
                  </span>
                  <span className="cw-c2">{item.epName || `第 ${item.epIndex + 1} 集`}</span>
                  <span className="cw-c3">
                    {p !== null ? (
                      <span className="cw-prog">
                        <span className="cw-bar">
                          <span style={{ width: `${Math.max(2, p)}%` }} />
                        </span>
                        <span className="cw-pct">{Math.round(p)}%</span>
                      </span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </span>
                  <span className="cw-c4">{item.siteName || '—'}</span>
                  <span className="cw-c5">{relativeTime(item.updatedAt)}</span>
                  <span className="cw-c6">
                    {item.duration > item.position ? `还剩 ${fmtTime(item.duration - item.position)}` : '已看完'}
                  </span>
                </Link>
              )
            })}
          </div>
        )
      ) : (
        <div className="empty">
          <Icon name="continue" size={24} />
          <p>还没有播放记录，先去看一部。</p>
          <Link className="btn btn-primary" to="/">
            去首页
          </Link>
        </div>
      )}

      {menu ? <CtxMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} /> : null}
    </div>
  )
}
