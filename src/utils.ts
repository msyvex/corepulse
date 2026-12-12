import type { AppConfig, MetricKey, MetricMeta } from '../electron/shared/types'
import { METRICS } from '../electron/shared/types'

/**
 * 当前为什么处于 dry-run（仅校验）模式。
 * 提示文案必须跟着实际配置走，否则用户会误以为功能失效。
 */
export function dryRunReasons(config: AppConfig): string[] {
  const reasons: string[] = []
  if (config.tuning.mode === 'dry-run') reasons.push('调校模式为 dry-run')
  if (config.tuning.backend === 'none') reasons.push('未启用调校后端')
  if (config.general.demoMode) reasons.push('「仅校验模式」开关开启（只影响写入，不影响监控）')
  if (config.general.dataSource === 'simulated') reasons.push('数据源为模拟源')
  return reasons
}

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
