import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { toast, useStore } from '@/store'
import type { UpdateInfo } from '@shared/types'
import { IP_RULES } from '@shared/ipdb'
import { Icon } from './Icon'
import { UpdateDialog } from './UpdateDialog'
import { FeedbackDialog } from './FeedbackDialog'

/** 距上次检查超过这么久，窗口重新获得焦点时就静默再查一遍 */
const RECHECK_AFTER = 10 * 60_000

let localPoolCache: { at: number; names: string[] } | null = null

/** 首页/分类页的本地缓存里已经有一大批片名，先拿来秒出联想 */
function readLocalSuggestPool(): string[] {
  if (localPoolCache && Date.now() - localPoolCache.at < 15_000) return localPoolCache.names
  const names = new Set<string>()
  const addList = (list: unknown): void => {
    if (!Array.isArray(list)) return
    for (const v of list) {
      const name = String((v as { name?: unknown })?.name ?? '').trim()
      if (name) names.add(name)
    }
  }
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k || !k.startsWith('moviesmx.feed.')) continue
      const db = JSON.parse(localStorage.getItem(k) || 'null') as { items?: unknown } | null
      addList(db?.items)
    }
    const showcase = JSON.parse(localStorage.getItem('moviesmx.homeShowcase.feeds.v1') || 'null') as {
      feeds?: Record<string, unknown>
    } | null
    for (const list of Object.values(showcase?.feeds ?? {})) addList(list)
  } catch {
    /* 本地缓存读坏就只靠接口联想 */
  }
  localPoolCache = { at: Date.now(), names: [...names] }
  return localPoolCache.names
}

function rankSuggest(pool: string[], q: string, limit = 10): string[] {
  const low = q.toLowerCase()
  const seen = new Set<string>()
  const out: string[] = []
  for (const name of pool) {
    if (!name || seen.has(name)) continue
    if (!name.toLowerCase().includes(low)) continue
    seen.add(name)
    out.push(name)
  }
  return out
    .sort((a, b) => {
      const ap = a.toLowerCase().startsWith(low) ? 0 : 1
      const bp = b.toLowerCase().startsWith(low) ? 0 : 1
      return ap - bp || a.length - b.length || a.localeCompare(b, 'zh-CN', { numeric: true })
    })
    .slice(0, limit)
}

/** 内置漫威/DC 片单也参与联想，像「复仇者联盟」这种系列能整组带出来 */
function ipSuggestTitles(q: string): string[] {
  const low = q.toLowerCase()
  const set = new Set<string>()
  for (const r of IP_RULES) {
    const base = String(r.series ?? '').trim()
    if (!base) continue
    const names = [base]
    if (r.kind === 'movie' && r.no && r.no > 1) names.push(`${base}${r.no}`)
    for (const name of names) {
      if (name.toLowerCase().includes(low)) set.add(name)
    }
  }
  return [...set].sort((a, b) => {
    const ap = a.toLowerCase().startsWith(low) ? 0 : 1
    const bp = b.toLowerCase().startsWith(low) ? 0 : 1
    return ap - bp || a.length - b.length || a.localeCompare(b, 'zh-CN', { numeric: true })
  })
}

function SuggestHit({ name, q }: { name: string; q: string }): JSX.Element {
  const idx = q ? name.toLowerCase().indexOf(q.toLowerCase()) : -1
  if (idx < 0) return <>{name}</>
  return (
    <>
      {name.slice(0, idx)}
      <mark className="search-sug-hit">{name.slice(idx, idx + q.length)}</mark>
      {name.slice(idx + q.length)}
    </>
  )
}

export function TopBar(): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const info = useStore((s) => s.info)
  const libraryMode = useStore((s) => s.settings.libraryMode === true)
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
  const [aiReady, setAiReady] = useState(false)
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
  const searchWrapRef = useRef<HTMLDivElement>(null)
  const ctxRef = useRef<HTMLDivElement>(null)
  /** 搜索框右键小气泡的位置；null 表示不显示 */
  const [ctxPos, setCtxPos] = useState<{ x: number; y: number } | null>(null)
  const [focused, setFocused] = useState(false)
  const [sugs, setSugs] = useState<string[]>([])
  const [sugOpen, setSugOpen] = useState(false)
  const [sugLoading, setSugLoading] = useState(false)
  const [sugActive, setSugActive] = useState(-1)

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

  useEffect(() => {
    let alive = true
    const refreshAi = (): void => {
      window.api.ai
        .config()
        .then((c) => {
          if (alive) setAiReady(Boolean(c?.hasKey))
        })
        .catch(() => {
          if (alive) setAiReady(false)
        })
    }
    refreshAi()
    window.addEventListener('moviesmx:ai-config', refreshAi)
    window.addEventListener('focus', refreshAi)
    return () => {
      alive = false
      window.removeEventListener('moviesmx:ai-config', refreshAi)
      window.removeEventListener('focus', refreshAi)
    }
  }, [])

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
    } else if (location.pathname === '/' || location.pathname === '/library') {
      setWd(new URLSearchParams(location.search).get('q') ?? '')
    }
  }, [location])

  // 输入联想：先用本地片单秒出，再等 260ms 去各站点补全
  useEffect(() => {
    const q = wd.trim()
    if (!focused || !q || libraryMode) {
      setSugs([])
      setSugOpen(false)
      setSugLoading(false)
      setSugActive(-1)
      return
    }
    let alive = true
    const ipHits = ipSuggestTitles(q)
    const localExtra = rankSuggest(readLocalSuggestPool(), q)
    const local = [...new Set([...ipHits, ...localExtra])].slice(0, 10)
    setSugs(local)
    setSugOpen(true)
    setSugActive(-1)
    setSugLoading(local.length === 0)
    const timer = window.setTimeout(() => {
      window.api
        .suggest(q)
        .then((live) => {
          if (!alive) return
          const low = q.toLowerCase()
          const seen = new Set<string>()
          const merged: string[] = []
          // 内置系列排前，其次是接口按来源热度排好的结果，本地缓存里的其余匹配补在后面
          for (const name of [...ipHits, ...live, ...localExtra]) {
            if (!name || seen.has(name) || !name.toLowerCase().includes(low)) continue
            seen.add(name)
            merged.push(name)
            if (merged.length >= 10) break
          }
          setSugs(merged)
          setSugLoading(false)
          if (!merged.length) setSugOpen(false)
        })
        .catch(() => {
          if (alive) setSugLoading(false)
        })
    }, 260)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [wd, focused, libraryMode])

  // 点搜索区域外收起联想
  useEffect(() => {
    if (!sugOpen) return
    const onDown = (e: MouseEvent): void => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setFocused(false)
        setSugOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [sugOpen])

  // 搜索框右键气泡：点空白 / Esc / 滚动 / 窗口失焦都收起
  useEffect(() => {
    if (!ctxPos) return
    const onDown = (e: PointerEvent): void => {
      if (ctxRef.current && ctxRef.current.contains(e.target as Node)) return
      setCtxPos(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setCtxPos(null)
    }
    const onClose = (): void => setCtxPos(null)
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', onClose)
    window.addEventListener('blur', onClose)
    document.querySelector('.app-content')?.addEventListener('scroll', onClose)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('blur', onClose)
      document.querySelector('.app-content')?.removeEventListener('scroll', onClose)
    }
  }, [ctxPos])

  // 方向键选中项滚动到可见
  useEffect(() => {
    if (sugActive < 0) return
    const el = searchWrapRef.current?.querySelector<HTMLElement>(`.search-sug-item[data-idx="${sugActive}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [sugActive])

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

  function goSearch(q: string): void {
    const kw = q.trim()
    if (!kw) return
    setFocused(false)
    setSugOpen(false)
    setSugActive(-1)
    inputRef.current?.blur()
    if (libraryMode) {
      navigate(`/library?q=${encodeURIComponent(kw)}`)
      return
    }
    navigate(`/search?wd=${encodeURIComponent(kw)}${nasSearch ? '&nas=1' : ''}`)
  }

  function submit(): void {
    goSearch(wd)
  }

  function pickSuggestion(name: string): void {
    setWd(name)
    goSearch(name)
  }

  function toggleNasSearch(checked: boolean): void {
    setNasSearch(checked)
    try {
      localStorage.setItem('moviesmx.searchNas', checked ? '1' : '0')
    } catch {
      /* 存不了就只在本次会话生效 */
    }
  }

  /** 顶栏 AI 搜索：搜索框有字就把关键词带到 AI 找片页，空着点直接进 */
  function goAiSearch(): void {
    const q = wd.trim()
    setCtxPos(null)
    setFocused(false)
    setSugOpen(false)
    setSugActive(-1)
    inputRef.current?.blur()
    navigate(q ? `/ai?q=${encodeURIComponent(q)}` : '/ai')
  }

  function openSearchCtx(e: ReactMouseEvent<HTMLInputElement>): void {
    e.preventDefault()
    e.stopPropagation()
    const width = 116
    const height = 82
    setCtxPos({
      x: Math.max(6, Math.min(e.clientX, window.innerWidth - width - 6)),
      y: Math.max(6, Math.min(e.clientY, window.innerHeight - height - 6))
    })
  }

  async function pasteToSearch(): Promise<void> {
    const el = inputRef.current
    const start = el?.selectionStart ?? wd.length
    const end = el?.selectionEnd ?? wd.length
    setCtxPos(null)
    try {
      const raw = await window.api.readClipboard()
      const text = String(raw ?? '')
        .replace(/\r?\n+/g, ' ')
        .trim()
      if (!text) {
        toast('剪贴板里没有文字')
        return
      }
      const next = wd.slice(0, start) + text + wd.slice(end)
      setWd(next)
      requestAnimationFrame(() => {
        const cap = inputRef.current
        if (!cap) return
        cap.focus()
        const pos = start + text.length
        cap.setSelectionRange(pos, pos)
        setFocused(true)
      })
    } catch {
      toast('读取剪贴板失败')
    }
  }

  function clearSearch(): void {
    setCtxPos(null)
    setWd('')
    setSugOpen(false)
    setSugActive(-1)
    requestAnimationFrame(() => {
      const cap = inputRef.current
      if (!cap) return
      cap.focus()
      cap.setSelectionRange(0, 0)
    })
  }

  return (
    <header className="topbar">
      {/* 顶栏空白处是窗口拖动区，点它时原生不派发 mousedown；铺一层透明遮罩，专门接住这类点击来收起联想 */}
      {sugOpen && focused && (sugs.length > 0 || sugLoading) ? (
        <div
          className="search-sug-mask"
          aria-hidden="true"
          onMouseDown={() => {
            setFocused(false)
            setSugOpen(false)
            setSugActive(-1)
            inputRef.current?.blur()
          }}
        />
      ) : null}
      <div className="search-wrap" ref={searchWrapRef}>
        <div className="search-box">
          <span className="search-icon">
            <Icon name="search" size={15} />
          </span>
          <input
            ref={inputRef}
            value={wd}
            placeholder={libraryMode ? '搜本地视频 / NAS 片库' : '搜片名'}
            onChange={(e) => setWd(e.target.value)}
            onFocus={() => setFocused(true)}
            onContextMenu={openSearchCtx}
            onKeyDown={(e) => {
              if (sugOpen && sugs.length && e.key === 'ArrowDown') {
                e.preventDefault()
                setSugActive((i) => (i < sugs.length - 1 ? i + 1 : i))
                return
              }
              if (sugOpen && sugs.length && e.key === 'ArrowUp') {
                e.preventDefault()
                setSugActive((i) => (i > 0 ? i - 1 : -1))
                return
              }
              if (e.key === 'Enter') {
                if (sugOpen && sugActive >= 0 && sugs[sugActive]) {
                  e.preventDefault()
                  pickSuggestion(sugs[sugActive])
                } else {
                  submit()
                }
              }
              if (e.key === 'Escape') {
                setWd('')
                setFocused(false)
                setSugOpen(false)
                e.currentTarget.blur()
              }
            }}
          />
          <button
            type="button"
            className="search-submit"
            title="搜索"
            aria-label="搜索"
            onClick={submit}
          >
            搜索
          </button>
          {sugOpen && focused && (sugs.length > 0 || sugLoading) ? (
            <div className="search-suggest" role="listbox" aria-label="搜索联想">
              {sugs.map((name, i) => (
                <button
                  key={name}
                  type="button"
                  role="option"
                  aria-selected={i === sugActive}
                  data-idx={i}
                  className={`search-sug-item${i === sugActive ? ' is-active' : ''}`}
                  title={name}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setSugActive(i)}
                  onClick={() => pickSuggestion(name)}
                >
                  <span className="search-sug-ic" aria-hidden="true">
                    <Icon name="search" size={12} />
                  </span>
                  <span className="search-sug-text">
                    <SuggestHit name={name} q={wd.trim()} />
                  </span>
                </button>
              ))}
              {sugLoading && !sugs.length ? <div className="search-sug-state">正在联想…</div> : null}
            </div>
          ) : null}
        </div>
        {!libraryMode ? (
          <button
            type="button"
            className={`search-ai${aiReady ? ' is-ready' : ''}`}
            title={
              !aiReady
                ? '未配置 API Key，点击去 AI 找片设置'
                : wd.trim()
                  ? `用 AI 找「${wd.trim()}」`
                  : 'AI 找片'
            }
            onClick={goAiSearch}
          >
            <Icon name="sparkle" size={14} strokeWidth={1.8} />
            <span className="search-ai-text">AI 搜索</span>
          </button>
        ) : null}
        {libraryMode ? (
          <button
            type="button"
            className="search-nas is-on"
            title="打开 NAS 片库"
            onClick={() => navigate('/nas')}
          >
            <span className="search-nas-ic" aria-hidden="true">
              <Icon name="nas" size={15} strokeWidth={1.8} />
            </span>
            <span className="search-nas-text">NAS 片库</span>
          </button>
        ) : (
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
        )}
      </div>
      {ctxPos ? (
        <div
          ref={ctxRef}
          className="search-ctx"
          role="menu"
          aria-label="搜索框操作"
          style={{ left: ctxPos.x, top: ctxPos.y }}
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
          }}
        >
          <button type="button" className="ctx-item search-ctx-item" role="menuitem" onClick={() => void pasteToSearch()}>
            <Icon name="copy" size={13} /> 粘贴
          </button>
          <button
            type="button"
            className="ctx-item search-ctx-item danger"
            role="menuitem"
            disabled={!wd}
            onClick={clearSearch}
          >
            <Icon name="trash" size={13} /> 清空
          </button>
        </div>
      ) : null}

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
