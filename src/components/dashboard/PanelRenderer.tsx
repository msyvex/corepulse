import type { DashboardPanel, HardwareSnapshot, MetricKey } from '../../../electron/shared/types'
import { METRICS } from '../../../electron/shared/types'
import { Gauge } from '../common/Gauge'
import { Sparkline } from '../common/Sparkline'
import { fillColor, formatValue, statusColor } from '../../utils'

interface PanelRendererProps {
  panel: DashboardPanel
  latest: HardwareSnapshot | null
  history: HardwareSnapshot[]
}

export function PanelRenderer({ panel, latest, history }: PanelRendererProps) {
  const meta = METRICS[panel.metric]
  const raw = latest?.values[panel.metric]
  const hasValue = raw !== undefined && Number.isFinite(raw)
  const value = hasValue ? (raw as number) : 0
  const color = hasValue ? statusColor(meta, value) : 'rgba(148,163,184,0.7)'
  const accent = fillColor(panel.metric)
  /**
   * 趋势线只画真实读到的点：读不到时不留 0 值，
   * 否则会出现「温度一直是 0°C」这种看起来像真的假曲线。
   */
  const series = history
    .map((item) => item.values[panel.metric])
    .filter((item): item is number => typeof item === 'number' && Number.isFinite(item))
  const ratio = hasValue ? Math.max(0, Math.min(1, (value - meta.min) / Math.max(meta.max - meta.min, 0.001))) : 0

  return (
    <article className={`panel panel-${panel.style} span-${panel.span}`}>
      <header className="panel-head">
        <span className="panel-title">{panel.title}</span>
        <span className="panel-tag" style={{ color: accent }}>{meta.short}</span>
      </header>

      {!hasValue && (
        <div className="panel-missing">
          <span className="missing-value">--</span>
          <span className="missing-hint">当前数据源读不到该指标</span>
        </div>
      )}

      {hasValue && panel.style === 'gauge' && (
        <div className="panel-gauge">
          <Gauge value={value} min={meta.min} max={meta.max} color={color} />
          <div className="panel-gauge-meta">
            <span className="unit-label">单位 {meta.unit}</span>
            <span className="threshold-label">警戒 ≥ {meta.warn}{meta.unit}</span>
          </div>
        </div>
      )}

      {hasValue && panel.style === 'number' && (
        <div className="panel-number">
          <div className="big-value" style={{ color }}>
            {formatValue(panel.metric, raw)}
            <span className="big-unit">{meta.unit}</span>
          </div>
          <Sparkline values={series.slice(-60)} color={accent} min={meta.min} max={meta.max} height={54} />
        </div>
      )}

      {hasValue && panel.style === 'bar' && (
        <div className="panel-bar-wrap">
          <div className="bar-value" style={{ color }}>
            {formatValue(panel.metric, raw)}<span className="bar-unit">{meta.unit}</span>
          </div>
          <div className="bar-track"><div className="bar-fill" style={{ width: `${ratio * 100}%`, background: color }} /></div>
          <div className="bar-scale"><span>{meta.min}</span><span>{meta.max}{meta.unit}</span></div>
        </div>
      )}

      {hasValue && panel.style === 'spark' && (
        <div className="panel-spark">
          <div className="spark-value" style={{ color }}>
            {formatValue(panel.metric, raw)}<span className="spark-unit">{meta.unit}</span>
          </div>
          <Sparkline values={series.slice(-60)} color={accent} min={meta.min} max={meta.max} height={46} />
        </div>
      )}
    </article>
  )
}

export const metricLabel = (key: MetricKey) => METRICS[key].label
