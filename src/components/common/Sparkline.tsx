interface SparklineProps {
  values: number[]
  color: string
  min?: number
  max?: number
  height?: number
}

export function Sparkline({ values, color, min, max, height = 52 }: SparklineProps) {
  const points = values.length >= 2 ? values : [0, 0]
  const lo = min ?? Math.min(...points)
  const hi = max ?? Math.max(...points)
  const span = Math.max(hi - lo, 0.0001)
  const width = 200
  const coords = points.map((value, index) => {
    const x = (index / (points.length - 1)) * width
    const y = height - ((Math.min(hi, Math.max(lo, value)) - lo) / span) * (height - 8) - 4
    return `${x.toFixed(2)},${y.toFixed(2)}`
  })
  const line = `M ${coords.join(' L ')}`
  const area = `${line} L ${width},${height} L 0,${height} Z`
  const gradientId = `spark-${color.replace('#', '')}`

  return (
    <svg className="sparkline" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.35" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gradientId})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
