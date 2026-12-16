import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

/**
 * 全局拖拽层：把本地视频拖到窗口任意位置就能播。
 * 只在拖的是「文件」时才亮出来，页面内部拖动（图片、卡片）不打扰。
 */
export function DropZone(): JSX.Element | null {
  const navigate = useNavigate()
  const [over, setOver] = useState(false)
  const depth = useRef(0)

  useEffect(() => {
    const isFiles = (e: DragEvent): boolean =>
      Array.from(e.dataTransfer?.types ?? []).includes('Files')

    const onEnter = (e: DragEvent): void => {
      if (!isFiles(e)) return
      e.preventDefault()
      depth.current += 1
      setOver(true)
    }
    const onOver = (e: DragEvent): void => {
      if (!isFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    }
    const onLeave = (e: DragEvent): void => {
      // 拖出窗口时 relatedTarget 为空，直接收；否则按进入层级递减，避免遮罩卡住
      if (e.relatedTarget === null) {
        depth.current = 0
        setOver(false)
        return
      }
      if (!isFiles(e)) return
      depth.current = Math.max(0, depth.current - 1)
      if (depth.current === 0) setOver(false)
    }
    const onEnd = (): void => {
      depth.current = 0
      setOver(false)
    }
    const onDrop = (e: DragEvent): void => {
      if (!isFiles(e)) return
      e.preventDefault()
      depth.current = 0
      setOver(false)
      const list = Array.from(e.dataTransfer?.files ?? [])
      if (!list.length) return
      // 只认第一个：拖多个文件也按第一个所在目录铺播放列表
      const p = window.api.local.pathOf(list[0])
      if (!p) return
      navigate(`/local?p=${encodeURIComponent(p)}`)
    }

    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragover', onOver)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('dragend', onEnd)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('dragend', onEnd)
      window.removeEventListener('drop', onDrop)
    }
  }, [navigate])

  if (!over) return null
  return (
    <div className="drop-veil">
      <div className="drop-card">
        <div className="drop-title">松手就播</div>
        <div className="drop-sub">本地视频或整个文件夹（mp4 / mkv / mov / webm / flv / ts…），同文件夹里的片子会自动排成播放列表</div>
      </div>
    </div>
  )
}