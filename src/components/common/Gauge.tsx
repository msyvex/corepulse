interface GaugeProps {
  value: number
  min: number
  max: number
  color: string
  size?: number
}

export function Gauge({ value, min, max, color, size = 116 }: GaugeProps) {
  const radius = 46
  const circumference = 2 * Math.PI * radius
  const ratio = Math.max(0, Math.min(1, (value - min) / Math.max(max - min, 0.001)))

  return (
    <svg className="gauge" width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
      <circle cx="60" cy="60" r={radius} fill="none" stroke="#202839" strokeWidth="9" />
      <circle
        cx="60" cy="60" r={radius} fill="none" stroke={color} strokeWidth="9"
        strokeLinecap="round" strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - ratio)}
        transform="rotate(-90 60 60)"
        style={{ transition: 'stroke-dashoffset 0.4s ease, stroke 0.4s ease' }}
      />
      <text x="60" y="58" textAnchor="middle" className="gauge-value">{Math.round(value)}</text>
      <text x="60" y="76" textAnchor="middle" className="gauge-unit">%</text>
    </svg>
  )
}
