import { useMemo } from 'react'
import qrcode from 'qrcode-generator'

/**
 * 极简二维码：qrcode-generator 只算矩阵，SVG 自己画。
 * 白底是必须的——深色底上二维码手机扫不出来，所以整块留白 + 深色模块。
 */
export function QrCode({
  text,
  size = 168,
  className
}: {
  text: string
  size?: number
  className?: string
}): JSX.Element {
  const { count, cells } = useMemo(() => {
    const q = qrcode(0, 'M')
    q.addData(text)
    q.make()
    const n = q.getModuleCount()
    const list: { r: number; c: number }[] = []
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (q.isDark(r, c)) list.push({ r, c })
      }
    }
    return { count: n, cells: list }
  }, [text])

  // 标准静区是 4 个模块，留白不够手机识别率会掉
  const pad = 4
  const total = count + pad * 2

  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox={`0 0 ${total} ${total}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label="下载二维码"
    >
      <rect x={0} y={0} width={total} height={total} fill="#ffffff" />
      {cells.map(({ r, c }) => (
        <rect key={`${r}-${c}`} x={c + pad} y={r + pad} width={1} height={1} fill="#0b0d10" />
      ))}
    </svg>
  )
}
