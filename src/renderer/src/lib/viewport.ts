/**
 * 全应用共用一个「视口变了」的通知：滚动、缩放、最小化再回来。
 *
 * 为什么不让每张海报各自挂 resize/scroll 监听：一屏一百多张卡就是一百多个监听器，
 * 滚动时每个都要跑一遍布局读取，直接拖慢渲染。这里只挂一次，
 * 用 requestAnimationFrame 合并到一帧里再统一通知。
 */
type Cb = () => void

const subs = new Set<Cb>()
let bound = false
let raf = 0

function fire(): void {
  if (raf) return
  raf = requestAnimationFrame(() => {
    raf = 0
    for (const cb of subs) cb()
  })
}

function bind(): void {
  if (bound) return
  bound = true
  window.addEventListener('resize', fire, { passive: true })
  // 滚动可能发生在 .app-content 这类内层容器上，用捕获阶段才能收到
  window.addEventListener('scroll', fire, { passive: true, capture: true })
  document.addEventListener('visibilitychange', fire)
}

/** 订阅一次视口变化，返回取消订阅 */
export function onViewportChange(cb: Cb): () => void {
  bind()
  subs.add(cb)
  return () => {
    subs.delete(cb)
  }
}

/** 主动触发一次（布局刚变完、图片刚挂上时用） */
export function pokeViewport(): void {
  fire()
}