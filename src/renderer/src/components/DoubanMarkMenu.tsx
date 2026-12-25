import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode
} from 'react'
import { useNavigate } from 'react-router-dom'
import type { BangumiStatus, DoubanStatus } from '@shared/types'
import { markDoubanCard, toast, useStore } from '@/store'

export interface DoubanMarkCard {
  name: string
  year?: string
  sub?: string
  doubanId?: string
  /** Bangumi 条目 id（从 Bangumi 追番页右键时带上，避免重新搜索） */
  bangumiId?: number
  /** 打开右键菜单时默认展示哪一栏 */
  defaultTab?: 'douban' | 'bangumi'
  /** 豆瓣标记或取消成功后回报新状态 */
  onChanged?: (status: DoubanStatus | 'none', id?: string) => void
  /** Bangumi 标记或取消成功后回报新状态 */
  onBangumiChanged?: (status: BangumiStatus | 'none', id?: number) => void
}

export interface DoubanMarkExtra {
  label: string
  danger?: boolean
  onClick: () => void
}

type MenuTab = 'douban' | 'bangumi'

interface DoubanMenuState {
  loading: boolean
  saving: boolean
  error: string
  needLogin: boolean
  status: DoubanStatus | 'none'
  id?: string
}

interface BangumiMenuState {
  loading: boolean
  saving: boolean
  error: string
  status: BangumiStatus | 'none'
  id?: number
}

interface OpenMenu {
  x: number
  y: number
  card: DoubanMarkCard
  onChanged?: (status: DoubanStatus | 'none', id?: string) => void
  onBangumiChanged?: (status: BangumiStatus | 'none', id?: number) => void
  extras: DoubanMarkExtra[]
  tab: MenuTab
  douban: DoubanMenuState
  bangumi: BangumiMenuState
}

interface Api {
  openMenu: (card: DoubanMarkCard, e: ReactMouseEvent | MouseEvent, extras?: DoubanMarkExtra[]) => void
}

const Ctx = createContext<Api | null>(null)

export function useDoubanMark(): Api {
  const ctx = useContext(Ctx)
  if (!ctx) {
    // 理论上 App 根部已挂 Provider；没挂时给个安全空实现，不让卡片崩掉
    return { openMenu: () => undefined }
  }
  return ctx
}

const OPTIONS: { key: DoubanStatus; label: string }[] = [
  { key: 'mark', label: '想看' },
  { key: 'doing', label: '在看' },
  { key: 'done', label: '看过' }
]

const BG_OPTIONS: { key: BangumiStatus; label: string }[] = [
  { key: 'want', label: '想看' },
  { key: 'doing', label: '在看' },
  { key: 'done', label: '看过' },
  { key: 'hold', label: '搁置' },
  { key: 'drop', label: '抛弃' }
]

const EMPTY_DOUBAN: DoubanMenuState = {
  loading: true,
  saving: false,
  error: '',
  needLogin: false,
  status: 'none'
}

const EMPTY_BANGUMI: BangumiMenuState = {
  loading: true,
  saving: false,
  error: '',
  status: 'none'
}

export function DoubanMarkProvider({ children }: { children: ReactNode }): JSX.Element {
  const navigate = useNavigate()
  const hideWatched = useStore((s) => s.settings.doubanHideWatched === true)
  const [menu, setMenu] = useState<OpenMenu | null>(null)
  const seq = useRef(0)

  const openMenu = useCallback(
    (card: DoubanMarkCard, e: ReactMouseEvent | MouseEvent, extras: DoubanMarkExtra[] = []): void => {
      e.preventDefault()
      e.stopPropagation()
      const token = ++seq.current
      const { onChanged, onBangumiChanged, defaultTab, ...cardFields } = card
      const ref: DoubanMarkCard = {
        name: cardFields.name,
        year: cardFields.year ?? '',
        sub: cardFields.sub ?? '',
        doubanId: cardFields.doubanId,
        bangumiId: cardFields.bangumiId
      }
      setMenu({
        x: e.clientX,
        y: e.clientY,
        card: ref,
        onChanged,
        onBangumiChanged,
        extras,
        tab: defaultTab ?? 'douban',
        douban: { ...EMPTY_DOUBAN },
        bangumi: { ...EMPTY_BANGUMI }
      })

      void window.api
        .doubanCardStatus(ref)
        .then((r) => {
          if (seq.current !== token) return
          setMenu((m) => {
            if (!m) return m
            return {
              ...m,
              douban: {
                ...m.douban,
                loading: false,
                status: r.ok ? r.status : 'none',
                id: r.id,
                error: r.ok ? '' : r.error || '',
                needLogin: Boolean(r.needLogin)
              }
            }
          })
        })
        .catch(() => {
          if (seq.current !== token) return
          setMenu((m) =>
            m
              ? {
                  ...m,
                  douban: {
                    ...m.douban,
                    loading: false,
                    error: '读取豆瓣状态失败',
                    needLogin: false
                  }
                }
              : m
          )
        })

      void window.api.bangumi
        .cardStatus(ref)
        .then((r) => {
          if (seq.current !== token) return
          setMenu((m) => {
            if (!m) return m
            return {
              ...m,
              bangumi: {
                ...m.bangumi,
                loading: false,
                status: r.ok ? r.status : 'none',
                id: r.id,
                error: r.ok ? '' : r.error || ''
              }
            }
          })
        })
        .catch(() => {
          if (seq.current !== token) return
          setMenu((m) =>
            m
              ? {
                  ...m,
                  bangumi: {
                    ...m.bangumi,
                    loading: false,
                    error: '读取 Bangumi 状态失败'
                  }
                }
              : m
          )
        })
    },
    []
  )

  // 点空白 / 滚动 / Esc / 窗口失焦都收起，跟普通右键菜单一致
  useEffect(() => {
    if (!menu) return
    const onClose = (): void => setMenu(null)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('pointerdown', onClose)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', onClose)
    window.addEventListener('blur', onClose)
    const scroller = document.querySelector('.app-content')
    scroller?.addEventListener('scroll', onClose)
    return () => {
      window.removeEventListener('pointerdown', onClose)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('blur', onClose)
      scroller?.removeEventListener('scroll', onClose)
    }
  }, [menu])

  const choose = async (key: DoubanStatus): Promise<void> => {
    if (!menu || menu.douban.saving || menu.douban.loading) return
    const chosen: DoubanStatus | 'none' = menu.douban.status === key ? 'none' : key
    setMenu((m) => (m ? { ...m, douban: { ...m.douban, saving: true, error: '' } } : m))
    try {
      const r = await markDoubanCard(menu.card, chosen)
      if (!r.ok) {
        setMenu((m) =>
          m
            ? {
                ...m,
                douban: {
                  ...m.douban,
                  saving: false,
                  error: r.error || '同步豆瓣失败',
                  needLogin: Boolean(r.needLogin),
                  status: m.douban.status
                }
              }
            : m
        )
        return
      }
      if (chosen === 'none') {
        toast('已取消豆瓣标记')
      } else {
        const label = OPTIONS.find((o) => o.key === chosen)?.label || ''
        const hidden = chosen === 'done' && hideWatched
        toast(`已标为豆瓣「${label}」${hidden ? '，首页已按设置隐藏' : ''}`)
      }
      menu.onChanged?.(chosen, r.id ?? menu.douban.id)
      setMenu(null)
    } catch {
      setMenu((m) =>
        m
          ? { ...m, douban: { ...m.douban, saving: false, error: '同步豆瓣失败，请稍后再试' } }
          : m
      )
    }
  }

  const chooseBangumi = async (key: BangumiStatus): Promise<void> => {
    if (!menu || menu.bangumi.saving || menu.bangumi.loading) return
    const prev = menu.bangumi.status
    const prevId = menu.bangumi.id
    const chosen: BangumiStatus | 'none' = prev === key ? 'none' : key
    const card = menu.card
    const onBangumiChanged = menu.onBangumiChanged
    // 先本地切状态并收起菜单，不等 Bangumi 写回接口（含节流等待）返回
    onBangumiChanged?.(chosen, prevId)
    setMenu(null)
    try {
      const r = await window.api.bangumi.cardMark(card, chosen)
      if (!r.ok) {
        if (prev !== 'none') onBangumiChanged?.(prev, r.id ?? prevId)
        toast(r.error || '同步 Bangumi 失败')
        return
      }
      const label = BG_OPTIONS.find((o) => o.key === key)?.label || ''
      if (r.error) toast(r.error)
      else if (chosen === 'none') toast(`已取消 Bangumi「${label}」`)
      else toast(`已标为 Bangumi「${label}」`)
    } catch {
      if (prev !== 'none') onBangumiChanged?.(prev, prevId)
      toast('同步 Bangumi 失败，请稍后再试')
    }
  }

  const api = useMemo<Api>(() => ({ openMenu }), [openMenu])

  const width = 214
  const extraH = menu && menu.extras.length ? menu.extras.length * 34 + 11 : 0
  const bodyH = !menu
    ? 0
    : menu.tab === 'douban'
      ? menu.douban.loading
        ? 118
        : menu.douban.needLogin
          ? 128
          : 182
      : menu.bangumi.loading
        ? 118
        : 5 * 36 + 64
  const height = menu ? 74 + bodyH + extraH : 0
  const left = menu ? Math.max(6, Math.min(menu.x, window.innerWidth - width - 8)) : 0
  const top = menu ? Math.max(6, Math.min(menu.y, window.innerHeight - height - 8)) : 0

  return (
    <Ctx.Provider value={api}>
      {children}
      {menu ? (
        <div
          className="ctx-menu dcm-menu"
          style={{ left, top, width, maxHeight: 'calc(100vh - 12px)', overflowY: 'auto' }}
          role="menu"
          aria-label={`标记：${menu.card.name}`}
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
          }}
        >
          <div className="dcm-title" title={menu.card.name}>
            {menu.card.name}
          </div>
          <div className="dcm-tabs" role="tablist" aria-label="标记来源">
            <button
              type="button"
              role="tab"
              aria-selected={menu.tab === 'douban'}
              className={menu.tab === 'douban' ? 'on' : ''}
              onClick={() => setMenu((m) => (m ? { ...m, tab: 'douban' } : m))}
            >
              豆瓣
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={menu.tab === 'bangumi'}
              className={menu.tab === 'bangumi' ? 'on' : ''}
              onClick={() => setMenu((m) => (m ? { ...m, tab: 'bangumi' } : m))}
            >
              Bangumi
            </button>
          </div>

          {menu.tab === 'douban' ? (
            menu.douban.loading ? (
              <div className="dcm-note">
                <span className="spin" /> 正在读取豆瓣状态…
              </div>
            ) : menu.douban.needLogin ? (
              <button
                type="button"
                className="ctx-item dcm-login"
                onClick={() => {
                  setMenu(null)
                  navigate('/douban')
                }}
              >
                还没登录豆瓣，去登录
              </button>
            ) : (
              <>
                {OPTIONS.map((o) => {
                  const on = menu.douban.status === o.key
                  return (
                    <button
                      key={o.key}
                      type="button"
                      role="menuitemradio"
                      aria-checked={on}
                      className={`ctx-item dcm-item${on ? ' active' : ''}`}
                      disabled={menu.douban.saving}
                      title={on ? `再点一次取消「${o.label}」` : `标为豆瓣「${o.label}」`}
                      onClick={() => void choose(o.key)}
                    >
                      <span className="dcm-dot" aria-hidden>
                        {on ? '✓' : ''}
                      </span>
                      <span>{o.label}</span>
                      {menu.douban.saving && menu.douban.status === o.key ? (
                        <span className="dcm-spin spin" />
                      ) : null}
                    </button>
                  )
                })}
                <div className={`dcm-note${menu.douban.error ? ' is-error' : ''}`}>
                  {menu.douban.error ||
                    (menu.douban.status !== 'none'
                      ? '再点一次已选中的可取消标记'
                      : '右键卡片随时改豆瓣标记')}
                </div>
              </>
            )
          ) : menu.bangumi.loading ? (
            <div className="dcm-note">
              <span className="spin" /> 正在读取 Bangumi 状态…
            </div>
          ) : (
            <>
              {BG_OPTIONS.map((o) => {
                const on = menu.bangumi.status === o.key
                return (
                  <button
                    key={o.key}
                    type="button"
                    role="menuitemradio"
                    aria-checked={on}
                    className={`ctx-item dcm-item${on ? ' active' : ''}`}
                    disabled={menu.bangumi.saving}
                    title={on ? `再点一次取消「${o.label}」` : `标为 Bangumi「${o.label}」`}
                    onClick={() => void chooseBangumi(o.key)}
                  >
                    <span className="dcm-dot" aria-hidden>
                      {on ? '✓' : ''}
                    </span>
                    <span>{o.label}</span>
                    {menu.bangumi.saving && menu.bangumi.status === o.key ? (
                      <span className="dcm-spin spin" />
                    ) : null}
                  </button>
                )
              })}
              <div className={`dcm-note${menu.bangumi.error ? ' is-error' : ''}`}>
                {menu.bangumi.error ||
                  (menu.bangumi.status !== 'none'
                    ? '再点一次已选中的可取消；Bangumi 动画追番记录'
                    : '标为 Bangumi 追番状态，开启自动同步后会写回账号')}
              </div>
            </>
          )}

          {menu.extras.length ? (
            <div className="dcm-extras">
              {menu.extras.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  className={`ctx-item${ex.danger ? ' danger' : ''}`}
                  disabled={menu.douban.saving || menu.bangumi.saving}
                  onClick={() => {
                    setMenu(null)
                    ex.onClick()
                  }}
                >
                  {ex.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </Ctx.Provider>
  )
}