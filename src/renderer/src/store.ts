import { useSyncExternalStore } from 'react'
import type {
  AppInfo,
  AppSettings,
  FavoriteItem,
  FollowCheckResult,
  FollowInput,
  FollowItem,
  HistoryGroup,
  HistoryItem,
  RatingHint,
  Subscription
} from '@shared/types'

interface State {
  ready: boolean
  info: AppInfo | null
  settings: AppSettings
  subs: Subscription[]
  history: HistoryGroup[]
  favorites: FavoriteItem[]
  follows: FollowItem[]
  followChecking: boolean
  syncing: boolean
  toast: string
  ratings: Record<string, RatingHint>
}

const initial: State = {
  ready: false,
  info: null,
  settings: {
    accent: '#3b82f6',
    bgColor: '#000000',
    bgImage: 'aurora',
    bgOn: true,
    bgBlur: 7,
    bgStrength: 100,
    bgBrightness: 26,
    bgContrast: 0,
    textBrightness: 50,
    homeLimit: 18,
    autoNext: true,
    danmaku: true,
    danmakuOpacity: 0.85,
    danmakuArea: 0.5,
    danmakuShift: false,
    dockBar: false,
    danmakuFontSize: 25,
    danmakuLineGap: 1.6,
    danmakuSpeed: 150,
    danmakuNoOverlap: true,
    danmakuMerge: true,
    danmakuOnlyDandan: false,
    mediaSession: false,
    followNotify: true,
    followMins: 30
  },
  subs: [],
  history: [],
  favorites: [],
  follows: [],
  followChecking: false,
  syncing: false,
  toast: '',
  ratings: {}
}

let state: State = initial
const listeners = new Set<() => void>()

function set(patch: Partial<State>): void {
  state = { ...state, ...patch }
  for (const fn of listeners) fn()
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(
    subscribe,
    () => selector(state),
    () => selector(initial)
  )
}

/* ------------------------------------------------------------------ 动作 */

let toastTimer: number | undefined

export function toast(text: string): void {
  set({ toast: text })
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => set({ toast: '' }), 2600)
}

export async function init(): Promise<void> {
  const [info, settings, subs, follows] = await Promise.all([
    window.api.info(),
    window.api.settings.get(),
    window.api.subs.list(),
    window.api.follow.list()
  ])
  set({ info, settings, subs, follows, ready: true })
  // 海报角标：后台查到的评分随时补进来
  window.api.meta.onRating((hint) => {
    set({ ratings: { ...state.ratings, [hint.key]: hint } })
  })
  // 主进程定时检查 / 播放进度更新后，追剧列表自动刷新
  window.api.follow.onChange(() => {
    void loadFollows()
  })
  void loadLibrary()
}

/** 卡片露头时喊一声：有缓存立刻回来，没有就在后台慢慢查 */
export async function touchRating(name: string, year: string, sub = ''): Promise<void> {
  try {
    const hint = await window.api.meta.touch(name, year, sub)
    if (hint && !state.ratings[hint.key]) {
      set({ ratings: { ...state.ratings, [hint.key]: hint } })
    }
  } catch {
    /* 查不到就算了，角标不显示 */
  }
}

/** 列表页拿到片单后先来一发：缓存里有的角标一次全亮，没缓存的整页丢给主进程预热 */
export async function primeRatings(list: { name: string; year: string; sub?: string }[]): Promise<void> {
  if (!list.length) return
  let hints: RatingHint[] = []
  try {
    hints = await window.api.meta.hints(list)
  } catch {
    /* 读缓存失败不影响后面的预热 */
  }
  if (hints.length) {
    const next = { ...state.ratings }
    let added = false
    for (const h of hints) {
      if (!next[h.key]) {
        next[h.key] = h
        added = true
      }
    }
    if (added) set({ ratings: next })
  }
  // 剩下没缓存的，一次全交给主进程排队查，滚下来就有角标（缓存命中率是 0 时这条最关键）
  try {
    void window.api.meta.warm(list)
  } catch {
    /* ignore */
  }
}

export async function loadSubs(): Promise<void> {
  set({ subs: await window.api.subs.list() })
}

export async function addSub(url: string, name?: string): Promise<void> {
  await window.api.subs.add(url, name)
  await loadSubs()
  toast('订阅已添加，正在同步…')
  await syncAll()
}

export async function removeSub(id: string): Promise<void> {
  set({ subs: await window.api.subs.remove(id) })
}

export async function toggleSub(id: string, enabled: boolean): Promise<void> {
  set({ subs: await window.api.subs.toggle(id, enabled) })
}

export async function toggleSubHidden(id: string, hidden: boolean): Promise<void> {
  set({ subs: await window.api.subs.hide(id, hidden) })
}

export async function syncSub(id: string): Promise<void> {
  set({ syncing: true })
  try {
    await window.api.subs.sync(id)
    await loadSubs()
    toast('同步完成')
  } catch (err) {
    toast(`同步失败：${(err as Error).message}`)
  } finally {
    set({ syncing: false })
  }
}

export async function syncAll(): Promise<void> {
  set({ syncing: true })
  try {
    await window.api.subs.syncAll()
    await loadSubs()
    toast('全部订阅已刷新')
  } finally {
    set({ syncing: false })
  }
}

export async function loadLibrary(): Promise<void> {
  const [history, favorites] = await Promise.all([
    window.api.library.history(),
    window.api.library.favorites()
  ])
  set({ history, favorites })
}

export async function recordHistory(item: HistoryItem): Promise<void> {
  await window.api.library.record(item)
  const history = await window.api.library.history()
  set({ history })
}

export async function toggleFavorite(item: Omit<FavoriteItem, 'addedAt'>): Promise<void> {
  const exists = state.favorites.some((f) => f.siteId === item.siteId && f.vodId === item.vodId)
  const favorites = exists
    ? await window.api.library.removeFavorite(item.siteId, item.vodId)
    : await window.api.library.addFavorite({ ...item, addedAt: Date.now() })
  set({ favorites })
  toast(exists ? '已取消收藏' : '已收藏')
}

export function updateSettings(patch: Partial<AppSettings>): void {
  void window.api.settings.set(patch).then((settings) => set({ settings }))
}

/* -------------------------------------------------------------- 追剧 */

export async function loadFollows(): Promise<void> {
  try {
    set({ follows: await window.api.follow.list() })
  } catch {
    /* 读取失败保留旧列表 */
  }
}

export async function addFollow(input: FollowInput): Promise<void> {
  try {
    set({ follows: await window.api.follow.add(input) })
    toast('已加入追剧')
  } catch (err) {
    toast(`追剧失败：${(err as Error).message || '未知错误'}`)
  }
}

export async function removeFollow(siteId: string, vodId: string): Promise<void> {
  try {
    set({ follows: await window.api.follow.remove(siteId, vodId) })
    toast('已取消追剧')
  } catch (err) {
    toast(`取消失败：${(err as Error).message || '未知错误'}`)
  }
}

export async function toggleFollowPaused(siteId: string, vodId: string, paused: boolean): Promise<void> {
  try {
    set({ follows: await window.api.follow.setPaused(siteId, vodId, paused) })
    toast(paused ? '已暂停该剧提醒' : '已恢复该剧提醒')
  } catch (err) {
    toast(`操作失败：${(err as Error).message || '未知错误'}`)
  }
}

export async function checkFollows(): Promise<FollowCheckResult | null> {
  if (state.followChecking) return null
  set({ followChecking: true })
  try {
    const r = await window.api.follow.check()
    set({ follows: r.items })
    return r
  } catch (err) {
    toast(`检查更新失败：${(err as Error).message || '未知错误'}`)
    return null
  } finally {
    set({ followChecking: false })
  }
}
