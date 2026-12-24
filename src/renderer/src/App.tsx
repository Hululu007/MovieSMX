import { useEffect, useState } from 'react'
import { HashRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { followHasUpdate } from '@shared/follow'
import { Sidebar } from '@/components/Sidebar'
import { TopBar } from '@/components/TopBar'
import { WinBar } from '@/components/WinBar'
import { FrostBand } from '@/components/FrostBand'
import { ScrollRail } from '@/components/ScrollRail'
import { CloseConfirm } from '@/components/CloseConfirm'
import { DoubanMarkProvider } from '@/components/DoubanMarkMenu'
import { DropZone } from '@/components/DropZone'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { AiChat } from '@/pages/AiChat'
import { Detail } from '@/pages/Detail'
import { Douban } from '@/pages/Douban'
import { Bangumi } from '@/pages/Bangumi'
import { Categories, warmCategoryFeeds } from '@/pages/Categories'
import { Continue } from '@/pages/Continue'
import { Live } from '@/pages/Live'
import { Local } from '@/pages/Local'
import { LibraryHome } from '@/pages/LibraryHome'
import { Nas } from '@/pages/Nas'
import { Privacy } from '@/pages/Privacy'
import { Downloads } from '@/pages/Downloads'
import { Player } from '@/pages/Player'
import { Search } from '@/pages/Search'
import { Settings } from '@/pages/Settings'
import { init, useStore } from '@/store'
import { applyLookTheme } from '@/lib/lookTheme'
import bgStars from '@/assets/bg-stars.jpg'
import bgMist from '@/assets/bg-mist.jpg'
import bgCity from '@/assets/bg-city.jpg'
import bgSilk from '@/assets/bg-silk.jpg'
import bgForest from '@/assets/bg-forest.jpg'
import bgNebula from '@/assets/bg-nebula.jpg'
import bgSunset from '@/assets/bg-sunset.jpg'
import bgGold from '@/assets/bg-gold.jpg'
import bgAurora from '@/assets/bg-aurora.jpg'
import bgSakura from '@/assets/bg-sakura.jpg'

function clampNum(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw)
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback
}

function HomeRoute(): JSX.Element {
  const libraryMode = useStore((s) => s.settings.libraryMode === true)
  return libraryMode ? <LibraryHome /> : <Categories />
}

function LibraryRoute(): JSX.Element {
  const libraryMode = useStore((s) => s.settings.libraryMode === true)
  return libraryMode ? <LibraryHome /> : <Navigate to="/" replace />
}

/** 在线找片相关页面：自有片库模式下统一回「我的片库」 */
function OnlineOnly({ children }: { children: JSX.Element }): JSX.Element {
  const libraryMode = useStore((s) => s.settings.libraryMode === true)
  return libraryMode ? <Navigate to="/" replace /> : children
}

function Layout(): JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const toastText = useStore((s) => s.toast)
  const settings = useStore((s) => s.settings)
  const libraryMode = settings.libraryMode === true
  const inPlayer = /^\/play\//.test(location.pathname)
  const follows = useStore((s) => s.follows)
  const [followBannerClosed, setFollowBannerClosed] = useState(false)
  const updatedFollows = follows.filter((f) => !f.paused && followHasUpdate(f))
  // 开屏追剧更新提示：当天点过「忽略」就不再弹，第二天重新提醒
  useEffect(() => {
    try {
      const closedOn = localStorage.getItem('smx.followBannerClosed')
      const today = new Date().toISOString().slice(0, 10)
      if (closedOn === today) setFollowBannerClosed(true)
    } catch {
      /* ignore */
    }
  }, [])
  /* 本地视频播放中也是满屏画面：?p= 有值就按播放态处理，侧栏和顶栏让位 */
  const inLocalPlay =
    location.pathname === '/local' && Boolean(new URLSearchParams(location.search).get('p'))
  const bare = inPlayer || inLocalPlay

  // 开机就把五个分类的首屏摸进内存，切过去不用等；自有片库模式不碰在线源
  useEffect(() => {
    if (libraryMode) return
    warmCategoryFeeds()
  }, [libraryMode])

  /*
   * 主题色 / 氛围光 / 毛玻璃：设置一改立刻落到 :root 上，
   * 全站都用 var(--accent) 这一套变量，不用逐个组件传色值。
   */
  useEffect(() => {
    const root = document.documentElement
    applyLookTheme(root, settings)
    root.dataset.glass = settings.glass === false ? 'off' : 'on'

    // 个性化底图：内置底图名 → 包内 assets；本地图片路径 → file:// URL。
    // bgOn=false 时只临时关闭显示，不清空所选底图。
    const bgRaw = String(settings.bgImage ?? '').trim()
    const bgOn = settings.bgOn !== false
    root.dataset.bgimage = bgRaw && bgOn ? 'on' : 'off'
    let bgCss = 'none'
    if (bgRaw && bgOn) {
      // 内置底图：import 拿 Vite 哈希后的真实 URL（写死 assets/*.jpg 在打包后是 404）
      const builtin: Record<string, string> = {
        star: bgStars,
        mist: bgMist,
        city: bgCity,
        silk: bgSilk,
        forest: bgForest,
        nebula: bgNebula,
        sunset: bgSunset,
        gold: bgGold,
        aurora: bgAurora,
        sakura: bgSakura
      }
      const key = bgRaw.toLowerCase()
      if (builtin[key]) {
        bgCss = `url("${builtin[key]}")`
      } else {
        let norm = bgRaw.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
        if (/^[a-zA-Z]:\//.test(norm)) norm = '/' + norm
        else if (!norm.startsWith('/')) norm = '/' + norm
        try {
          const safe = norm
            .split('/')
            .map((seg, i) => (i <= 2 ? seg : encodeURIComponent(seg)))
            .join('/')
          bgCss = `url("${'file://' + safe}")`
        } catch {
          bgCss = 'none'
        }
      }
    }
    const blur = clampNum(settings.bgBlur, 7, 0, 30)
    // 强度 0~100 → 底图透明度：0.15~0.95，中档就有明显变化
    const strength = clampNum(settings.bgStrength, 100, 0, 100)
    const bgOp = (0.15 + (strength / 100) * 0.8).toFixed(3)
    root.style.setProperty('--bg-image', bgCss)
    root.style.setProperty('--bg-blur', `${blur}px`)
    root.style.setProperty('--bg-op', bgOp)
    // 全局亮度 0~100：50 原样，0 盖纯黑，100 盖纯白；只压背景和底图，不洗文字
    const brightness = clampNum(settings.bgBrightness, 26, 0, 100)
    const toneAlpha = Math.abs(brightness - 50) / 50
    const toneRgb = brightness < 50 ? '0, 0, 0' : '255, 255, 255'
    root.style.setProperty('--bg-tone', `rgba(${toneRgb}, ${toneAlpha.toFixed(3)})`)
    // 全局对比度 -100~100：0 原样，-100 平掉，+100 翻倍
    const contrast = clampNum(settings.bgContrast, 0, -100, 100)
    root.style.setProperty('--bg-contrast', String(1 + contrast / 100))
  }, [
    settings.accent,
    settings.bgColor,
    settings.ambient,
    settings.glass,
    settings.bgImage,
    settings.bgOn,
    settings.bgBlur,
    settings.bgStrength,
    settings.bgBrightness,
    settings.bgContrast,
    settings.textBrightness
  ])

  // 点系统通知 / 托盘通知：直接进继续观看的「追剧中」筛选
  useEffect(() => {
    return window.api.follow.onOpen(() => navigate('/continue?tab=follow'))
  }, [navigate])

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
      {!bare ? (
        <>
          <div className="app-stage" aria-hidden>
            {settings.bgImage && settings.bgOn !== false ? <div className="app-backdrop" /> : null}
          </div>
          <div className="app-tone" aria-hidden />
        </>
      ) : null}
      {!bare ? <Sidebar /> : null}
      <main className="app-main">
        {!bare ? <TopBar /> : null}
        {/* 开屏追剧更新提示：有更新才出现，不抢首页内容太多高度 */}
        {!bare &&
        !libraryMode &&
        !followBannerClosed &&
        updatedFollows.length > 0 &&
        !(location.pathname === '/continue' && new URLSearchParams(location.search).get('tab') === 'follow') ? (
          <div className="follow-banner" role="status">
            <button
              type="button"
              className="follow-banner-main"
              onClick={() => navigate('/continue?tab=follow')}
            >
              <span className="follow-banner-bell" aria-hidden>
                🔔
              </span>
              <span className="follow-banner-text">
                追剧有更新：<b>{updatedFollows.slice(0, 3).map((f) => f.name).join('、')}</b>
                {updatedFollows.length > 3 ? ` 等 ${updatedFollows.length} 部` : ` 共 ${updatedFollows.length} 部`}
              </span>
              <span className="follow-banner-go">去看看</span>
            </button>
            <button
              type="button"
              className="follow-banner-close"
              title="今天不再提示"
              onClick={() => {
                setFollowBannerClosed(true)
                try {
                  localStorage.setItem('smx.followBannerClosed', new Date().toISOString().slice(0, 10))
                } catch {
                  /* ignore */
                }
              }}
            >
              忽略
            </button>
          </div>
        ) : null}
        {/* 分类栏挂载点：把 .cat-bar 提出滚动容器，滚动容器的顶部渐隐遮罩就不会连带淡化按钮 */}
        {!bare ? <div id="catbar-host" className="catbar-host" /> : null}
        <div className="app-content">
          <ErrorBoundary resetKey={location.pathname + location.search}>
            <Routes>
              <Route path="/" element={<HomeRoute />} />
              <Route path="/categories" element={<OnlineOnly><Categories /></OnlineOnly>} />
              <Route path="/continue" element={<Continue />} />
              <Route path="/follow" element={<Navigate to="/continue?tab=follow" replace />} />
              <Route path="/search" element={<OnlineOnly><Search /></OnlineOnly>} />
              <Route path="/detail/:siteId/:vodId" element={<Detail />} />
              <Route path="/play/:siteId/:vodId/:line/:ep" element={<Player />} />
              <Route path="/live" element={<OnlineOnly><Live /></OnlineOnly>} />
              <Route path="/local" element={<Local />} />
              <Route path="/nas" element={<Nas />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/downloads" element={<OnlineOnly><Downloads /></OnlineOnly>} />
              <Route path="/library" element={<LibraryRoute />} />
              <Route path="/douban" element={<OnlineOnly><Douban /></OnlineOnly>} />
              <Route path="/bangumi" element={<OnlineOnly><Bangumi /></OnlineOnly>} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/ai" element={<OnlineOnly><AiChat /></OnlineOnly>} />
              {/* 地址栏填了不认识的路径（旧书签、手敲 #/tv 之类）就别白屏，回首页 */}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </ErrorBoundary>
        </div>
      </main>
      <WinBar />
      {!bare ? <FrostBand /> : null}
      {!bare ? <ScrollRail /> : null}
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
      <DoubanMarkProvider>
        <Layout />
      </DoubanMarkProvider>
    </HashRouter>
  )
}
