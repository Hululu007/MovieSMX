import { useEffect, useState, type ComponentProps } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { useStore } from '@/store'
import { followHasUpdate } from '@shared/follow'
import { Icon } from './Icon'
import logo64 from '@/assets/logo-64.png'
import logo128 from '@/assets/logo-128.png'

type NavIcon = ComponentProps<typeof Icon>['name']

const NAV: { to: string; label: string; icon?: NavIcon; glyph?: string; end?: boolean }[] = [
  { to: '/', label: '首页', icon: 'home', end: true },
  { to: '/continue', label: '继续观看', icon: 'continue' },
  { to: '/follow', label: '追剧', icon: 'bell' },
  { to: '/ai', label: 'AI 找片', glyph: 'AI' },
  { to: '/live', label: '电视直播', icon: 'live' },
  { to: '/local', label: '本地视频', icon: 'folder' },
  { to: '/nas', label: 'NAS 片库', icon: 'layers' },
  { to: '/downloads', label: '下载', icon: 'download' },
  { to: '/library', label: '收藏', icon: 'star' },
  { to: '/douban', label: '豆瓣', glyph: '豆' },
  { to: '/privacy', label: '隐私空间', icon: 'lock' },
  { to: '/settings', label: '设置', icon: 'settings' }
]

/** 详情页、搜索结果算「首页」那一路，导航别丢了选中态 */
const AS_HOME = [/^\/detail\//, /^\/search/, /^\/play\//, /^\/categories/]

const SIDEBAR_KEY = 'moviesmx.sidebarExpanded'
const REPO = 'https://github.com/sunmanxu/MovieSMX'

export function Sidebar(): JSX.Element {
  const subs = useStore((s) => s.subs)
  const favorites = useStore((s) => s.favorites)
  const follows = useStore((s) => s.follows)
  const followUpdates = follows.filter((f) => !f.paused && followHasUpdate(f)).length
  const path = useLocation().pathname
  const siteCount = subs.filter((s) => s.enabled && !s.hidden).reduce((n, s) => n + s.sites.length, 0)
  const [expanded, setExpanded] = useState(() => localStorage.getItem(SIDEBAR_KEY) === '1')

  useEffect(() => {
    localStorage.setItem(SIDEBAR_KEY, expanded ? '1' : '0')
  }, [expanded])

  return (
    <aside className={`sidebar${expanded ? ' expanded' : ''}`}>
      <div className="sidebar-brand">
        <button
          type="button"
          className="logo-btn"
          title="在浏览器里打开 GitHub 仓库"
          aria-label="打开 MovieSMX 的 GitHub 仓库"
          onClick={() => void window.api.openExternal(REPO)}
        >
          <img src={logo64} srcSet={`${logo64} 1x, ${logo128} 2x`} alt="MovieSMX" draggable={false} />
        </button>
        <div className="brand-text">
          <div className="brand-name">MovieSMX</div>
          <div className="brand-sub">{siteCount} 个站点在线</div>
        </div>
      </div>

      <nav className="sidebar-nav">
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            title={item.label}
            className={({ isActive }) => {
              const hit = isActive || (item.to === '/' && AS_HOME.some((re) => re.test(path)))
              return `nav-item${hit ? ' active' : ''}`
            }}
          >
            {item.glyph ? (
              <span className={`nav-glyph${item.glyph.length > 1 ? ' is-word' : ''}`}>{item.glyph}</span>
            ) : (
              <Icon name={item.icon ?? 'home'} size={17} />
            )}
            <span className="nav-label">{item.label}</span>
            {item.to === '/library' && favorites.length ? (
              <span className="nav-count">{favorites.length}</span>
            ) : null}
            {item.to === '/follow' && followUpdates > 0 ? (
              <span className="nav-count nav-count-alert" title={`${followUpdates} 部有更新`}>
                {followUpdates}
              </span>
            ) : null}
          </NavLink>
        ))}
      </nav>

      <div className="sidebar-foot">
        <button
          type="button"
          className="sidebar-toggle"
          title={expanded ? '收起侧栏' : '展开侧栏'}
          aria-label={expanded ? '收起侧栏' : '展开侧栏'}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <Icon name={expanded ? 'chevron-left' : 'chevron-right'} size={17} />
          <span className="nav-label">收起侧栏</span>
        </button>
      </div>
    </aside>
  )
}