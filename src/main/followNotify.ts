import { Notification } from 'electron'

let openHandler: (() => void) | null = null

export function setFollowOpenHandler(fn: () => void): void {
  openHandler = fn
}

export function followNotifySupported(): boolean {
  try {
    return Notification.isSupported()
  } catch {
    return false
  }
}

/** 弹一条追剧的系统通知；点通知回主窗口并打开「追剧」页 */
export function notifyFollow(title: string, body: string): boolean {
  if (!followNotifySupported()) return false
  try {
    const n = new Notification({ title, body, silent: false })
    n.on('click', () => {
      try {
        openHandler?.()
      } catch {
        /* ignore */
      }
    })
    n.show()
    return true
  } catch {
    return false
  }
}