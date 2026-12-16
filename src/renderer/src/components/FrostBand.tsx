/**
 * 顶栏 + 分类栏的整条磨砂带。
 * 单个带 mask 的 backdrop-filter 元素在 Chromium 里 mask 裁不掉模糊输出，
 * 条底是硬边；少量分段（如 5 段）模糊半径跳变太大，海报滚过时会出现
 * 横向条纹分层。这里改成 16 段小条、模糊半径按二次曲线从 22px 平滑
 * 衰减到 1px，视觉上接近连续渐隐，没有可察觉的台阶。
 * 漫威/DC 页（is-ip）在 CSS 里用 !important 覆盖为整条满强度模糊。
 */
const SEGS = 16
const MAX_BLUR = 22

export function FrostBand(): JSX.Element {
  return (
    <div className="frost-band" aria-hidden>
      {Array.from({ length: SEGS }, (_, i) => {
        const t = i / (SEGS - 1)
        const blur = Math.max(1, MAX_BLUR * (1 - t * t))
        const sat = 1.2 - 0.15 * t
        const filter = `blur(${blur.toFixed(1)}px) saturate(${sat.toFixed(2)})`
        return (
          <i
            key={i}
            style={{
              backdropFilter: filter,
              WebkitBackdropFilter: filter,
            }}
          />
        )
      })}
    </div>
  )
}
