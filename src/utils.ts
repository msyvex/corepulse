import type { MetricKey, MetricMeta } from '../electron/shared/types'
import { METRICS } from '../electron/shared/types'

export function statusColor(meta: MetricMeta, value: number): string {
  if (value >= meta.critical) return '#f87171'
  if (value >= meta.warn) return '#fbbf24'
  return '#22d3ee'
}

export function formatValue(key: MetricKey, value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '--'
  return value.toFixed(METRICS[key].precision)
}

export function fillColor(key: MetricKey): string {
  const map: Partial<Record<MetricKey, string>> = {
    fps: '#a78bfa', frameTime: '#a78bfa',
    cpuTemp: '#fb7185', cpuLoad: '#38bdf8', cpuPower: '#f59e0b', cpuClock: '#818cf8',
    gpuTemp: '#fb7185', gpuLoad: '#34d399', gpuPower: '#f59e0b', gpuClock: '#818cf8', gpuFan: '#22d3ee', gpuVram: '#c084fc',
    ramUsed: '#60a5fa'
  }
  return map[key] ?? '#22d3ee'
}
