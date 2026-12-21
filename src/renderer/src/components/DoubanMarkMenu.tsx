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
import type { DoubanStatus } from '@shared/types'
import { markDoubanCard, toast, useStore } from '@/store'

export interface DoubanMarkCard {
  name: string
  year?: string
  sub?: string
  doubanId?: string
  /** 标记或取消成功后回报新状态，供当前页面即时更新列表 */
  onChanged?: (status: DoubanStatus | 'none', id?: string) => void
}

export interface DoubanMarkExtra {
  label: string
  danger?: boolean
  onClick: () => void
}

interface OpenMenu {
  x: number
  y: number
  card: DoubanMarkCard
  onChanged?: (status: DoubanStatus | 'none', id?: string) => void
  extras: DoubanMarkExtra[]
  loading: boolean
  saving: boolean
  error: string
  needLogin: boolean
  status: DoubanStatus | 'none'
  id?: string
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
      const { onChanged, ...cardFields } = card
      const ref: DoubanMarkCard = {
        name: cardFields.name,
        year: cardFields.year ?? '',
        sub: cardFields.sub ?? '',
        doubanId: cardFields.doubanId
      }
      setMenu({
        x: e.clientX,
        y: e.clientY,
        card: ref,
        onChanged,
        extras,
        loading: true,
        saving: false,
        error: '',
        needLogin: false,
        status: 'none'
      })
      void window.api
        .doubanCardStatus(ref)
        .then((r) => {
          if (seq.current !== token) return
          setMenu((m) => {
            if (!m) return m
            return {
              ...m,
              loading: false,
              status: r.ok ? r.status : 'none',
              id: r.id,
              error: r.ok ? '' : r.error || '',
              needLogin: Boolean(r.needLogin)
            }
          })
        })
        .catch(() => {
          if (seq.current !== token) return
          setMenu((m) =>
            m ? { ...m, loading: false, error: '读取豆瓣状态失败', needLogin: false } : m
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
    if (!menu || menu.saving || menu.loading) return
    const chosen: DoubanStatus | 'none' = menu.status === key ? 'none' : key
    setMenu((m) => (m ? { ...m, saving: true, error: '' } : m))
    try {
      const r = await markDoubanCard(menu.card, chosen)
      if (!r.ok) {
        setMenu((m) =>
          m
            ? {
                ...m,
                saving: false,
                error: r.error || '同步豆瓣失败',
                needLogin: Boolean(r.needLogin),
                status: m.status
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
      menu.onChanged?.(chosen, r.id ?? menu.id)
      setMenu(null)
    } catch {
      setMenu((m) => (m ? { ...m, saving: false, error: '同步豆瓣失败，请稍后再试' } : m))
    }
  }

  const api = useMemo<Api>(() => ({ openMenu }), [openMenu])

  const width = 196
  const extraH = menu && menu.extras.length ? menu.extras.length * 34 + 11 : 0
  const height = menu ? (menu.loading ? 118 : menu.needLogin ? 128 : 182) + extraH : 0
  const left = menu ? Math.max(6, Math.min(menu.x, window.innerWidth - width - 8)) : 0
  const top = menu ? Math.max(6, Math.min(menu.y, window.innerHeight - height - 8)) : 0

  return (
    <Ctx.Provider value={api}>
      {children}
      {menu ? (
        <div
          className="ctx-menu dcm-menu"
          style={{ left, top, width }}
          role="menu"
          aria-label={`豆瓣标记：${menu.card.name}`}
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
          }}
        >
          <div className="dcm-title" title={menu.card.name}>
            {menu.card.name}
          </div>
          {menu.loading ? (
            <div className="dcm-note">
              <span className="spin" /> 正在读取豆瓣状态…
            </div>
          ) : menu.needLogin ? (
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
                const on = menu.status === o.key
                return (
                  <button
                    key={o.key}
                    type="button"
                    role="menuitemradio"
                    aria-checked={on}
                    className={`ctx-item dcm-item${on ? ' active' : ''}`}
                    disabled={menu.saving}
                    title={on ? `再点一次取消「${o.label}」` : `标为豆瓣「${o.label}」`}
                    onClick={() => void choose(o.key)}
                  >
                    <span className="dcm-dot" aria-hidden>
                      {on ? '✓' : ''}
                    </span>
                    <span>{o.label}</span>
                    {menu.saving && menu.status === o.key ? <span className="dcm-spin spin" /> : null}
                  </button>
                )
              })}
              <div className={`dcm-note${menu.error ? ' is-error' : ''}`}>
                {menu.error || (menu.status !== 'none' ? '再点一次已选中的可取消标记' : '右键卡片随时改豆瓣标记')}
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
                  disabled={menu.saving}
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