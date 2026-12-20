/**
 * 当前帧 AI 超分的前端接线（在线播放页 / 本地视频页共用）。
 *
 * 流程：
 *   1. 暂停视频，把当前帧画到离屏 canvas，导出 PNG data URL（长边最大 1920，输出 2 倍约 4K）；
 *   2. 调主进程 runAiUpscale：首次会自动下载 Real-CUGAN / Real-ESRGAN 模型，然后跑推理；
 *   3. 主进程把进度通过 IPC 推回来，完成后返回结果 PNG 的路径和 mxfile:// 预览地址；
 *   4. 页面用 AiUpscaleOverlay 展示进度与超分后的画面，可打开输出目录。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type Artplayer from 'artplayer'
import type { AiUpscaleModel, AiUpscaleProgress, AiUpscaleResult } from '@shared/types'

export interface AiUpscaleState {
  model: AiUpscaleModel
  progress: AiUpscaleProgress | null
  result: AiUpscaleResult | null
  error: string
}

export interface AiUpscaleController {
  busy: boolean
  state: AiUpscaleState | null
  run: (model: AiUpscaleModel) => Promise<void>
  close: () => void
}

/** 把视频当前帧截成 PNG（长边限制 1920，避免 4K 源截出 8K 级巨图把推理拖死） */
function captureFrame(video: HTMLVideoElement): string {
  const vw = video.videoWidth
  const vh = video.videoHeight
  if (!vw || !vh || video.readyState < 2) throw new Error('当前没有可截取的画面')
  const scale = Math.min(1, 1920 / Math.max(vw, vh))
  const cw = Math.max(2, Math.round(vw * scale))
  const ch = Math.max(2, Math.round(vh * scale))
  const canvas = document.createElement('canvas')
  canvas.width = cw
  canvas.height = ch
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建截图画布')
  ctx.drawImage(video, 0, 0, cw, ch)
  // 跨域且没有 CORS 的片源会在这里抛 SecurityError
  return canvas.toDataURL('image/png')
}

const MODEL_NAME: Record<AiUpscaleModel, string> = {
  realcugan: 'Real-CUGAN（动画）',
  realesrgan: 'Real-ESRGAN（通用）'
}

export function useAiUpscale(
  art: Artplayer | null,
  showTip: (text: string) => void
): AiUpscaleController {
  const [busy, setBusy] = useState(false)
  const [state, setState] = useState<AiUpscaleState | null>(null)
  const busyRef = useRef(false)
  const cancelRequestedRef = useRef(false)
  const offRef = useRef<(() => void) | null>(null)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      // 离开播放页时把还没跑完的任务一并取消，别让主进程的锁一直挂在后台
      if (busyRef.current) {
        cancelRequestedRef.current = true
        void window.api.upscaleAi.cancel()
      }
      offRef.current?.()
      offRef.current = null
    }
  }, [])

  const run = useCallback(
    async (model: AiUpscaleModel): Promise<void> => {
      if (busyRef.current) return
      if (!art) {
        showTip('播放器还没准备好，稍后再试')
        return
      }
      const video = art.video as HTMLVideoElement
      // 先暂停再截图，保证截到的是完整、稳定的一帧
      try {
        if (!video.paused) video.pause()
      } catch {
        /* ignore */
      }
      let dataUrl = ''
      try {
        dataUrl = captureFrame(video)
      } catch (e) {
        const name = (e as DOMException)?.name
        const msg =
          name === 'SecurityError'
            ? '当前片源不允许截取画面，换一个片源再试'
            : String((e as Error).message ?? e)
        setState({ model, progress: null, result: null, error: msg })
        return
      }

      busyRef.current = true
      cancelRequestedRef.current = false
      setBusy(true)
      setState({
        model,
        progress: { model, stage: 'downloading', percent: 0, text: `正在准备 ${MODEL_NAME[model]}…` },
        result: null,
        error: ''
      })
      showTip(`开始 ${MODEL_NAME[model]} 超分当前帧…`)

      offRef.current?.()
      offRef.current = window.api.upscaleAi.onProgress((p) => {
        if (!aliveRef.current || cancelRequestedRef.current) return
        setState((cur) => {
          if (!cur || cur.model !== p.model || cur.result) return cur
          return { ...cur, progress: p }
        })
      })

      try {
        const res = await window.api.upscaleAi.run({ model, dataUrl })
        if (!aliveRef.current) return
        if (res.canceled || cancelRequestedRef.current) {
          setState(null)
          showTip('已取消 AI 超分')
          return
        }
        if (res.ok) {
          setState({ model, progress: null, result: res, error: '' })
          showTip(`AI 超分完成${res.ms ? ` · 用时 ${(res.ms / 1000).toFixed(1)} 秒` : ''}`)
        } else {
          const msg = res.error || 'AI 超分失败'
          setState({ model, progress: null, result: null, error: msg })
          showTip(msg)
        }
      } catch (e) {
        if (!aliveRef.current) return
        if (cancelRequestedRef.current) {
          setState(null)
          showTip('已取消 AI 超分')
          return
        }
        const msg = String((e as Error)?.message ?? e)
        setState({ model, progress: null, result: null, error: msg })
        showTip(msg)
      } finally {
        busyRef.current = false
        cancelRequestedRef.current = false
        if (aliveRef.current) setBusy(false)
        offRef.current?.()
        offRef.current = null
      }
    },
    [art, showTip]
  )

  const close = useCallback((): void => {
    if (busyRef.current) {
      if (cancelRequestedRef.current) return
      cancelRequestedRef.current = true
      setState((cur) =>
        cur
          ? {
              ...cur,
              progress: cur.progress ? { ...cur.progress, text: '正在取消…' } : cur.progress
            }
          : cur
      )
      void window.api.upscaleAi.cancel()
      return
    }
    setState(null)
  }, [])

  return { busy, state, run, close }
}