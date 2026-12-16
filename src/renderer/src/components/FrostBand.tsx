/**
 * 顶栏 + 分类栏的整条磨砂带 —— 单元素 + CSS mask 渐隐版。
 *
 * 为什么不用分段：16 段小条各画各的 blur/色阶时，每段的模糊采样窗在段
 * 边界处不连续，海报滚过时能看出一条条横向「色带」，即使亮度差只有
 * 1~2 也能被眼睛捕捉到（分段→条纹的根源）。
 *
 * 现在的做法：整个 0~152px 只有一个元素、一个 backdrop-filter
 * （blur+饱和度全带恒定），底部用 mask linear-gradient 让「效果本身」
 * 连续渐隐到 0 —— Chromium 的 mask 能正确裁剪 backdrop-filter 的输出。
 * 色调层画在同一个元素的 background 上，同样用渐变 alpha 连续到 0，
 * 与模糊共用同一条 mask 曲线：整条带从头到尾没有任何一条内部边界。
 *
 * mask 曲线与色调 alpha 都用同一条二次曲线（1 - t²）：顶部 100% →
 * 条底 0，肉眼上「模糊量」和「底色浓度」同步衰减，不会出现一层先
 * 消失另一层还留着的割裂。漫威/DC 页由 CSS 把同一条带加长 42px 覆盖
 * 子筛选行，整条仍是这同一层。
 */
export function FrostBand(): JSX.Element {
  return <div className="frost-band" aria-hidden />
}
