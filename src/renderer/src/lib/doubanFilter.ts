import { useCallback, useMemo } from 'react'
import { titleKey } from '@shared/metakey'
import type { DoubanWatchedItem } from '@shared/types'
import { useStore } from '@/store'

export interface FilterableCard {
  name: string
  year?: string
  doubanId?: string
}

function shortYear(y?: string): string {
  return String(y ?? '').trim().slice(0, 4)
}

/**
 * 把豆瓣「看过」做成只读索引：优先豆瓣条目 ID；没有 ID 时按
 * 归一化片名 + 年份严格匹配，避免同名不同年份的翻拍片被误伤。
 */
export function makeWatchedMatcher(items: DoubanWatchedItem[]): (card: FilterableCard) => boolean {
  const ids = new Set<string>()
  const byTitle = new Map<string, Set<string>>()
  const noYear = new Set<string>()
  for (const it of items) {
    const id = String(it.id ?? '').trim()
    if (id) ids.add(id)
    const t = titleKey(String(it.title ?? ''))
    if (!t) continue
    const y = shortYear(it.year)
    if (!y) {
      noYear.add(t)
      continue
    }
    let years = byTitle.get(t)
    if (!years) {
      years = new Set<string>()
      byTitle.set(t, years)
    }
    years.add(y)
  }
  return (card: FilterableCard): boolean => {
    const id = String(card.doubanId ?? '').trim()
    if (id && ids.has(id)) return true
    const t = titleKey(String(card.name ?? ''))
    if (!t) return false
    if (noYear.has(t)) return true
    const years = byTitle.get(t)
    if (!years) return false
    const y = shortYear(card.year)
    if (!y) return true
    return years.has(y)
  }
}

export function useDoubanFilter(): {
  active: boolean
  isWatched: (card: FilterableCard) => boolean
} {
  const active = useStore((s) => s.settings.doubanHideWatched === true)
  const watched = useStore((s) => s.doubanWatched)
  const matcher = useMemo(() => makeWatchedMatcher(watched), [watched])
  const isWatched = useCallback(
    (card: FilterableCard): boolean => active && matcher(card),
    [active, matcher]
  )
  return { active, isWatched }
}