import { useEffect, useState, type ReactNode } from 'react'
import type { RankBoard } from '@shared/types'
import { RankBoardMosaic } from './RankBoards'

const HOME_KEY = 'moviesmx.homeRankBoards.v10'
const HOME_CATS = ['movie', 'tv', 'anime', 'doc'] as const
type HomeCat = (typeof HOME_CATS)[number]

function readCache(): RankBoard[] {
  try {
    const raw = localStorage.getItem(HOME_KEY)
    if (!raw) return []
    const obj = JSON.parse(raw) as { at?: number; boards?: RankBoard[] }
    if (Array.isArray(obj.boards) && obj.boards.length) return obj.boards
  } catch {
    /* ignore */
  }
  return []
}

function pickBoard(cat: HomeCat, list: RankBoard[]): RankBoard | null {
  if (!list.length) return null
  if (cat === 'movie') return list.find((b) => b.title === '近期热门电影') ?? list[0]
  if (cat === 'tv') return list.find((b) => b.title === '近期热门剧集') ?? list[0]
  if (cat === 'anime') return list.find((b) => b.title === 'Bangumi 热门排行') ?? list.find((b) => b.id === 'anime-recent') ?? list[0]
  return list.find((b) => b.title === '高分纪录片') ?? list.find((b) => b.id.includes('rated')) ?? list[0]
}

function shapeBoard(cat: HomeCat, board: RankBoard): RankBoard {
  if (cat !== 'doc') return board
  return { ...board, title: '纪录片精选', sub: '口碑纪录片 · 高分精选' }
}

function catOfBoard(id: string): HomeCat | null {
  for (const cat of HOME_CATS) {
    if (id.startsWith(`${cat}-`)) return cat
  }
  return null
}

/**
 * 首页「精选口碑好片」的 4 张榜单大卡：
 * 近期热门电影 → 近期热门剧集 → Bangumi 热门排行 → 纪录片精选。
 * 直接复用分类页榜单接口，数据走主进程缓存，不再自己抓本地片单。
 */
export function HomeShowcase({ children }: { children?: ReactNode }): JSX.Element | null {
  const [boards, setBoards] = useState<RankBoard[]>(() => readCache())
  const [loading, setLoading] = useState(() => readCache().length === 0)

  useEffect(() => {
    let alive = true
    const load = async (): Promise<void> => {
      const lists = await Promise.all(
        HOME_CATS.map((cat) =>
          window.api
            .categoryRankings(cat)
            .then((res) => (Array.isArray(res) ? res : []))
            .catch(() => [] as RankBoard[])
        )
      )
      if (!alive) return
      const fresh = new Map<HomeCat, RankBoard>()
      HOME_CATS.forEach((cat, i) => {
        const b = pickBoard(cat, lists[i])
        if (b?.entries?.length) fresh.set(cat, shapeBoard(cat, b))
      })
      setBoards((prev) => {
        const prevByCat = new Map<HomeCat, RankBoard>()
        for (const b of prev) {
          const c = catOfBoard(b.id)
          if (c) prevByCat.set(c, b)
        }
        const next = HOME_CATS.map((cat) => fresh.get(cat) ?? prevByCat.get(cat)).filter(
          (b): b is RankBoard => Boolean(b && b.entries.length)
        )
        if (next.length) {
          try {
            localStorage.setItem(HOME_KEY, JSON.stringify({ at: Date.now(), boards: next }))
          } catch {
            /* ignore */
          }
        }
        return next.length ? next : prev
      })
      setLoading(false)
    }
    void load()
    return () => {
      alive = false
    }
  }, [])

  return (
    <RankBoardMosaic boards={boards} cat="home" loading={loading} skeletonCount={4}>
      {children}
    </RankBoardMosaic>
  )
}