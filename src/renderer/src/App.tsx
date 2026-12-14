import { useEffect } from 'react'
import { HashRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { Sidebar } from '@/components/Sidebar'
import { TopBar } from '@/components/TopBar'
import { WinBar } from '@/components/WinBar'
import { CloseConfirm } from '@/components/CloseConfirm'
import { DropZone } from '@/components/DropZone'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { AiChat } from '@/pages/AiChat'
import { Detail } from '@/pages/Detail'
import { Douban } from '@/pages/Douban'
import { Categories, warmCategoryFeeds } from '@/pages/Categories'
import { Continue } from '@/pages/Continue'
import { Library } from '@/pages/Library'
import { Live } from '@/pages/Live'
import { Local } from '@/pages/Local'
import { Downloads } from '@/pages/Downloads'
import { Player } from '@/pages/Player'
import { Search } from '@/pages/Search'
import { Settings } from '@/pages/Settings'
import { init, useStore } from '@/store'

function Layout(): JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const toastText = useStore((s) => s.toast)
  const inPlayer = /^\/play\//.test(location.pathname)
  /* 本地视频播放中也是满屏画面：?p= 有值就按播放态处理，侧栏和顶栏让位 */
  const inLocalPlay =
    location.pathname === '/local' && Boolean(new URLSearchParams(location.search).get('p'))
  const bare = inPlayer || inLocalPlay

  // 开机就把五个分类的首屏摸进内存，切过去不用等
  useEffect(() => {
    warmCategoryFeeds()
  }, [])

  // 鼠标侧键：上侧键后退、下侧键前进。
  // 首页时 history.state.idx 是 0，后退直接忽略，不会退到空白页；
  // 已经最新时前进是 no-op（history 库自己处理越界）。
  useEffect(() => {
    return window.api.win.onMouseNav((dir) => {
      const idx = Number((window.history.state as { idx?: number } | null)?.idx ?? 0)
      if (dir === 'back') {
        if (idx > 0) navigate(-1)
        return
      }
      navigate(1)
    })
  }, [navigate])

  // 换页回到顶部：.app-content 是同一个滚动容器，不重置的话
  // 新页面一进来就停在上一页滚到的位置，看着像一片空白没内容
  useEffect(() => {
    if (bare) return
    const el = document.querySelector('.app-content')
    if (el) el.scrollTop = 0
  }, [location.pathname, location.search, bare])

  return (
    <div className={`app${bare ? ' app-player' : ''}`}>
      {!bare ? <Sidebar /> : null}
      <main className="app-main">
        {!bare ? <TopBar /> : null}
        <div className="app-content">
          <ErrorBoundary resetKey={location.pathname + location.search}>
            <Routes>
              <Route path="/" element={<Categories />} />
              <Route path="/categories" element={<Categories />} />
              <Route path="/continue" element={<Continue />} />
              <Route path="/search" element={<Search />} />
              <Route path="/detail/:siteId/:vodId" element={<Detail />} />
              <Route path="/play/:siteId/:vodId/:line/:ep" element={<Player />} />
              <Route path="/live" element={<Live />} />
              <Route path="/local" element={<Local />} />
              <Route path="/downloads" element={<Downloads />} />
              <Route path="/library" element={<Library />} />
              <Route path="/douban" element={<Douban />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/ai" element={<AiChat />} />
              {/* 地址栏填了不认识的路径（旧书签、手敲 #/tv 之类）就别白屏，回首页 */}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </ErrorBoundary>
        </div>
      </main>
      <WinBar />
      <CloseConfirm />
      <DropZone />
      {toastText ? <div className="toast">{toastText}</div> : null}
    </div>
  )
}

export function App(): JSX.Element {
  useEffect(() => {
    void init()
  }, [])

  return (
    <HashRouter>
      <Layout />
    </HashRouter>
  )
}
