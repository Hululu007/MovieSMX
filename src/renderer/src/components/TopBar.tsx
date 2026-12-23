import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useStore } from '@/store'
import type { UpdateInfo } from '@shared/types'
import { Icon } from './Icon'
import { UpdateDialog } from './UpdateDialog'
import { FeedbackDialog } from './FeedbackDialog'

/** 距上次检查超过这么久，窗口重新获得焦点时就静默再查一遍 */
const RECHECK_AFTER = 10 * 60_000

export function TopBar(): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const info = useStore((s) => s.info)
  const [wd, setWd] = useState('')
  const [nasSearch, setNasSearch] = useState<boolean>(() => {
    try {
      return localStorage.getItem('moviesmx.searchNas') === '1'
    } catch {
      return false
    }
  })
  const [updOpen, setUpdOpen] = useState(false)
  const [fbOpen, setFbOpen] = useState(false)
  /** idle 还没查 / checking 查着 / new 有新版本 / latest 已经最新 / fail 查不到 */
  const [upd, setUpd] = useState<'idle' | 'checking' | 'new' | 'latest' | 'fail'>('idle')
  const [latest, setLatest] = useState('')
  /** 版本号底下那个小气泡的文案，空串表示不显示 */
  const [tip, setTip] = useState('')
  /** 最近一次查到的新版本信息，点开面板时直接拿来渲染 */
  const [prefetched, setPrefetched] = useState<UpdateInfo | null>(null)
  const tipTimer = useRef<number | null>(null)
  const lastCheckAt = useRef(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const showTip = useCallback((text: string): void => {
    setTip(text)
    if (tipTimer.current) window.clearTimeout(tipTimer.current)
    tipTimer.current = window.setTimeout(() => setTip(''), 2400)
  }, [])

  useEffect(() => {
    return () => {
      if (tipTimer.current) window.clearTimeout(tipTimer.current)
    }
  }, [])

  const applyResult = useCallback((r: UpdateInfo | null): void => {
    if (!r) {
      setUpd('fail')
      return
    }
    if (r.hasUpdate) {
      // tag 本身是 v1.0.5，界面已经自带一个 v，这里去掉前导 v
      setLatest((r.latest ?? '').replace(/^v/i, ''))
      setUpd('new')
    } else {
      setUpd(r.ok ? 'latest' : 'fail')
    }
  }, [])

  // silent：后台复查，失败就别把顶栏刷成红色，保持上次结果
  const runCheck = useCallback(
    async (silent: boolean): Promise<UpdateInfo | null> => {
      lastCheckAt.current = Date.now()
      if (!silent) setUpd('checking')
      try {
        const r = await window.api.update.check()
        if (silent && !r.ok) return r
        applyResult(r)
        // 顺手存下来，点开面板就能直接出内容，不用再转一圈 loading
        if (r.ok && r.hasUpdate) setPrefetched(r)
        return r
      } catch {
        if (!silent) setUpd('fail')
        return null
      }
    },
    [applyResult]
  )

  /*
   * 点版本号：真没新版就只在版本号底下冒一句「已是最新版」，
   * 别拿大弹窗糊一脸；只有确实有新版本才开更新面板。
   */
  const onVersionClick = useCallback(async (): Promise<void> => {
    if (upd === 'new') {
      setUpdOpen(true)
      return
    }
    const r = await runCheck(false)
    if (r && r.hasUpdate) {
      setPrefetched(r)
      setUpdOpen(true)
      return
    }
    if (!r || !r.ok) {
      showTip('连不上 GitHub，检查失败')
      return
    }
    showTip('已是最新版')
  }, [upd, runCheck, showTip])

  // 每次开软件都先查一遍，界面不用点
  useEffect(() => {
    const timer = setTimeout(() => {
      void runCheck(false)
    }, 900)
    return () => clearTimeout(timer)
  }, [runCheck])

  /*
   * 顶栏的「已是最新」是开机那一刻的快照，之后发了新版它自己不会知道，
   * 于是会出现「顶栏已是最新、点开却真有新版」。窗口重新获得焦点、
   * 或者长时间挂着时静默复查一次。
   */
  useEffect(() => {
    const maybe = (): void => {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - lastCheckAt.current < RECHECK_AFTER) return
      void runCheck(true)
    }
    window.addEventListener('focus', maybe)
    document.addEventListener('visibilitychange', maybe)
    const timer = setInterval(maybe, 30 * 60_000)
    return () => {
      window.removeEventListener('focus', maybe)
      document.removeEventListener('visibilitychange', maybe)
      clearInterval(timer)
    }
  }, [runCheck])

  useEffect(() => {
    if (location.pathname === '/search') {
      const p = new URLSearchParams(location.search)
      setWd(p.get('wd') ?? '')
      setNasSearch(p.get('nas') === '1')
    }
  }, [location])

  // / 直接进搜索框
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement | null
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
      if (typing || e.key !== '/') return
      e.preventDefault()
      inputRef.current?.focus()
      inputRef.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function submit(): void {
    const q = wd.trim()
    if (!q) return
    navigate(`/search?wd=${encodeURIComponent(q)}${nasSearch ? '&nas=1' : ''}`)
  }

  function toggleNasSearch(checked: boolean): void {
    setNasSearch(checked)
    try {
      localStorage.setItem('moviesmx.searchNas', checked ? '1' : '0')
    } catch {
      /* 存不了就只在本次会话生效 */
    }
  }

  return (
    <header className="topbar">
      <div className="search-wrap">
        <div className="search-box">
          <span className="search-icon">
            <Icon name="search" size={15} />
          </span>
          <input
            ref={inputRef}
            value={wd}
            placeholder="搜片名"
            onChange={(e) => setWd(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit()
              if (e.key === 'Escape') {
                setWd('')
                e.currentTarget.blur()
              }
            }}
          />
          <span className="search-kbd">/</span>
          <button
            type="button"
            className="search-submit"
            title="搜索"
            aria-label="搜索"
            onClick={submit}
          >
            搜索
          </button>
        </div>
        <button
          type="button"
          className={`search-nas${nasSearch ? ' is-on' : ''}`}
          title={
            nasSearch
              ? '已开启：搜索时同时搜索 NAS 片库里的视频'
              : '点击开启：搜索时同时搜索 NAS 片库里的视频'
          }
          aria-pressed={nasSearch}
          onClick={() => toggleNasSearch(!nasSearch)}
        >
          <span className="search-nas-ic" aria-hidden="true">
            <Icon name="nas" size={15} strokeWidth={1.8} />
          </span>
          <span className="search-nas-text">NAS 片库</span>
        </button>
      </div>

      <div className="topbar-spacer" />

      <div className="ver-wrap">
        <button
          type="button"
          className="ver-link fb-top-btn"
          title="意见反馈：问题、建议都可以直接发给开发者"
          onClick={() => setFbOpen(true)}
        >
          意见反馈
        </button>
        <button
          type="button"
          className={`ver-link${upd === 'new' ? ' is-new' : upd === 'latest' ? ' is-ok' : ''}`}
          title={
            upd === 'new'
              ? `发现新版本${latest ? ` v${latest}` : ''}，点开看更新内容`
              : upd === 'latest'
                ? `已经是最新版本 v${info?.version ?? ''}，点一下可以再查一次`
                : '点一下检查更新'
          }
          onClick={() => void onVersionClick()}
        >
          {upd === 'new'
            ? '有更新版本'
            : upd === 'checking'
              ? '检查中…'
              : `v${info?.version ?? '0.1.0'}`}
        </button>
        {tip ? <span className="ver-tip">{tip}</span> : null}
      </div>

      {updOpen ? (
        <UpdateDialog
          initial={prefetched}
          onClose={() => {
            setUpdOpen(false)
          }}
          onResult={applyResult}
        />
      ) : null}

      {fbOpen ? <FeedbackDialog onClose={() => setFbOpen(false)} /> : null}
    </header>
  )
}
