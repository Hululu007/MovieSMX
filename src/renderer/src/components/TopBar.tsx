import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useStore } from '@/store'
import type { UpdateInfo } from '@shared/types'
import { Icon } from './Icon'
import { UpdateDialog } from './UpdateDialog'

/** 距上次检查超过这么久，窗口重新获得焦点时就静默再查一遍 */
const RECHECK_AFTER = 10 * 60_000

export function TopBar(): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const info = useStore((s) => s.info)
  const [wd, setWd] = useState('')
  const [updOpen, setUpdOpen] = useState(false)
  /** idle 还没查 / checking 查着 / new 有新版本 / latest 已经最新 / fail 查不到 */
  const [upd, setUpd] = useState<'idle' | 'checking' | 'new' | 'latest' | 'fail'>('idle')
  const [latest, setLatest] = useState('')
  const lastCheckAt = useRef(0)
  const inputRef = useRef<HTMLInputElement>(null)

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
    async (silent: boolean): Promise<void> => {
      lastCheckAt.current = Date.now()
      if (!silent) setUpd('checking')
      try {
        const r = await window.api.update.check()
        if (silent && !r.ok) return
        applyResult(r)
      } catch {
        if (!silent) setUpd('fail')
      }
    },
    [applyResult]
  )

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
      setWd(new URLSearchParams(location.search).get('wd') ?? '')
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
    navigate(`/search?wd=${encodeURIComponent(q)}`)
  }

  const updLabel =
    upd === 'checking'
      ? '检查中…'
      : upd === 'new'
        ? '有更新版本'
        : upd === 'latest'
          ? '已最新版本'
          : '检查更新'

  return (
    <header className="topbar">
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
      </div>

      <div className="topbar-spacer" />

      <button
        type="button"
        className={`upd-btn${upd === 'new' ? ' is-new' : upd === 'latest' ? ' is-ok' : ''}`}
        title={
          upd === 'new'
            ? `发现新版本${latest ? ` v${latest}` : ''}，点开看更新内容`
            : upd === 'latest'
              ? '已经是最新版本，点开可以手动再查一次'
              : '检查更新（从 GitHub 下载新版）'
        }
        onClick={() => setUpdOpen(true)}
      >
        <Icon name="download" size={13} />
        <span>{updLabel}</span>
      </button>

      <span className="ver-tag">v{info?.version ?? '0.1.0'}</span>
      {upd === 'new' && latest ? <span className="ver-new">→ v{latest}</span> : null}

      {updOpen ? (
        <UpdateDialog
          onClose={() => {
            setUpdOpen(false)
          }}
          onResult={applyResult}
        />
      ) : null}
    </header>
  )
}
