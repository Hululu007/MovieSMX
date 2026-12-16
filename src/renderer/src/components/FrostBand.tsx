/**
 * 顶栏 + 分类栏的整条磨砂带。
 * 之前用单个带 mask 的 backdrop-filter 元素做渐隐，Chromium 里 mask 不会
 * 作用到 backdrop-filter 的输出上，模糊在条底是一条硬边，海报滚过去
 * 就能看到分层。这里改成多段小条、模糊半径逐段衰减，视觉上平滑收尾。
 */
export function FrostBand(): JSX.Element {
  return (
    <div className="frost-band" aria-hidden>
      <i />
      <i />
      <i />
      <i />
      <i />
    </div>
  )
}
