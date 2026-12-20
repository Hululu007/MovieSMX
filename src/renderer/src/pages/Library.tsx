import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Icon } from '@/components/Icon'
import { Poster } from '@/components/Poster'
import { CtxMenu } from '@/components/CtxMenu'
import type { CtxItem } from '@/components/CtxMenu'
import { loadLibrary, useStore } from '@/store'
import { cardMeta } from '@/lib/cardMeta'

export function Library(): JSX.Element {
  const favorites = useStore((s) => s.favorites)
  const [menu, setMenu] = useState<{ x: number; y: number; items: CtxItem[] } | null>(null)

  useEffect(() => {
    void loadLibrary()
  }, [])

  const dropFavorite = (siteId: string, vodId: string) => (): void => {
    void window.api.library.removeFavorite(siteId, vodId).then(() => void loadLibrary())
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">收藏</h1>
          <p className="page-sub">收藏 {favorites.length} 部</p>
        </div>
      </div>

      {favorites.length ? (
        <div className="poster-grid">
          {favorites.map((f) => (
            <div
              className="fav-item"
              key={`${f.siteId}-${f.vodId}`}
              onContextMenu={(e) => {
                e.preventDefault()
                setMenu({
                  x: e.clientX,
                  y: e.clientY,
                  items: [{ label: '取消收藏', danger: true, onClick: dropFavorite(f.siteId, f.vodId) }]
                })
              }}
            >
              <Link
                className="result-card"
                to={`/detail/${encodeURIComponent(f.siteId)}/${encodeURIComponent(f.vodId)}`}
                state={{
                  siteId: f.siteId,
                  siteName: f.siteName,
                  vodId: f.vodId,
                  name: f.name,
                  pic: f.pic,
                  year: f.year || '',
                  area: f.area || '',
                  typeName: f.typeName || '',
                  remarks: f.remarks
                }}
              >
                <div className="result-poster">
                  <Poster src={f.pic} name={f.name} year={f.year} siteId={f.siteId} vodId={f.vodId} />
                </div>
                <div className="result-name">{f.name}</div>
                <div className="result-sub">{cardMeta(f.remarks, f.year, f.siteName, f.area, f.typeName)}</div>
              </Link>
              <button
                type="button"
                className="icon-btn"
                title="取消收藏"
                onClick={dropFavorite(f.siteId, f.vodId)}
              >
                <Icon name="trash" size={14} />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty">
          <Icon name="star" size={24} />
          <p>还没收藏。详情页点一下「收藏」就会出现在这里。</p>
        </div>
      )}

      {menu ? <CtxMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} /> : null}
    </div>
  )
}
