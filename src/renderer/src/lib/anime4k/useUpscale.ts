import { useEffect, useRef, useState } from 'react'
import type Artplayer from 'artplayer'
import type { UpscaleTier } from '@shared/types'
import { Anime4kEngine } from './renderer'
import { normalizeUpscaleTier } from './options'

/**
 * 4K 超分的页面接线：在线播放页和本地播放页共用。
 * 播放器实例变化时重建引擎；档位变化时热切换，不重建播放器、不中断进度。
 */
export function useAnime4kUpscale(
  art: Artplayer | null,
  tierRaw: UpscaleTier | undefined,
  showTip: (text: string) => void
): { busy: boolean; error: string } {
  const tier = normalizeUpscaleTier(tierRaw)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const engRef = useRef<Anime4kEngine | null>(null)
  const activeRef = useRef(false)

  useEffect(() => {
    if (!art) return
    const eng = new Anime4kEngine(art)
    engRef.current = eng
    return () => {
      if (engRef.current === eng) engRef.current = null
      eng.destroy()
    }
  }, [art])

  useEffect(() => {
    const eng = engRef.current
    if (!eng) return
    if (tier === 'off') {
      const wasOn = activeRef.current
      activeRef.current = false
      void eng.setTier('off')
      setBusy(false)
      setError('')
      if (wasOn) showTip('4K 超分已关闭')
      return
    }
    let cancelled = false
    setError('')
    setBusy(true)
    showTip('正在开启 4K 超分 · FSR…')
    const run = async (): Promise<void> => {
      // 先让「编译中」的界面画出来，再去编译
      await new Promise<void>((r) => window.setTimeout(r, 60))
      if (cancelled) return
      try {
        await eng.setTier(tier, {
          onError: (msg) => {
            if (cancelled) return
            setError(msg)
            showTip(msg)
          }
        })
        if (cancelled) return
        activeRef.current = true
        showTip('4K 超分已开启 · FSR')
      } catch (e) {
        if (cancelled) return
        const msg = e instanceof Error ? e.message : '超分开启失败，请稍后再试'
        if (msg !== '已取消') {
          setError(msg)
          showTip(msg)
        }
      } finally {
        if (!cancelled) setBusy(false)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [art, tier, showTip])

  return { busy, error }
}