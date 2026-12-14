import { NavLink, useLocation } from 'react-router-dom'
import { useStore } from '@/store'
import { Icon } from './Icon'
import logo64 from '@/assets/logo-64.png'
import logo128 from '@/assets/logo-128.png'

const NAV = [
  { to: '/', label: '首页', icon: 'home' as const, end: true },
  { to: '/ai', label: 'AI 搜剧', icon: 'chat' as const },
  { to: '/continue', label: '继续观看', icon: 'continue' as const },
  { to: '/live', label: '电视直播', icon: 'live' as const },
  { to: '/local', label: '本地视频', icon: 'folder' as const },
  { to: '/downloads', label: '下载', icon: 'download' as const },
  { to: '/library', label: '收藏', icon: 'star' as const },
  { to: '/douban', label: '豆瓣', icon: 'douban' as const },
  { to: '/settings', label: '设置', icon: 'settings' as const }
]

/** 详情页、搜索结果算「首页」那一路，导航别丢了选中态 */
const AS_HOME = [/^\/detail\//, /^\/search/, /^\/play\//, /^\/categories/]

const REPO = 'https://github.com/sunmanxu/MovieSMX'

export function Sidebar(): JSX.Element {
  const subs = useStore((s) => s.subs)
  const favorites = useStore((s) => s.favorites)
  const path = useLocation().pathname
  const siteCount = subs.filter((s) => s.enabled).reduce((n, s) => n + s.sites.length, 0)

  return (
    <aside className="sidebar">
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
            className={({ isActive }) => {
              const hit = isActive || (item.to === '/' && AS_HOME.some((re) => re.test(path)))
              return `nav-item${hit ? ' active' : ''}`
            }}
          >
            <Icon name={item.icon} size={17} />
            <span>{item.label}</span>
            {item.to === '/library' && favorites.length ? (
              <span className="nav-count">{favorites.length}</span>
            ) : null}
          </NavLink>
        ))}
      </nav>
    </aside>
  )
}
