/**
 * 顶栏 + 分类栏的整条磨砂带。
 * 单个带 mask 的 backdrop-filter 元素在 Chromium 里 mask 裁不掉模糊输出，
 * 条底是硬边；少量分段（如 5 段）模糊半径跳变太大，海报滚过时会出现
 * 横向条纹分层。这里改成 16 段小条、模糊半径按二次曲线从 22px 平滑
 * 衰减到 1px，视觉上接近连续渐隐，没有可察觉的台阶。
 * 颜色层同曲线画在每段 <i> 上（顶部 16% → 底部纯透明），与模糊完全
 * 同步衰减——顶栏与分类栏不再各画各的底色，整条 0~112px 是一层，
 * 从窗口顶到条底连续渐变，交界处无台阶。漫威/DC 页（is-ip）在 CSS
 * 里用 !important 覆盖为整条实色+满强度模糊。
 */
const SEGS = 16
const MAX_BLUR = 22
const MAX_TINT = 0.16

export function FrostBand(): JSX.Element {
  return (
    <div className="frost-band" aria-hidden>
      {Array.from({ length: SEGS }, (_, i) => {
        const t = i / (SEGS - 1)
        const blur = Math.max(1, MAX_BLUR * (1 - t * t))
        const sat = 1.2 - 0.15 * t
        const alpha = MAX_TINT * (1 - t * t)
        const filter = `blur(${blur.toFixed(1)}px) saturate(${sat.toFixed(2)})`
        return (
          <i
            key={i}
            style={{
              backdropFilter: filter,
              WebkitBackdropFilter: filter,
              background: `linear-gradient(180deg, rgba(26,28,32,${alpha.toFixed(4)}) 0%, rgba(26,28,32,${(alpha * 0.72).toFixed(4)}) 100%)`,
            }}
          />
        )
      })}
    </div>
  )
}

