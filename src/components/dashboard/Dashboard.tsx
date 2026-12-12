import type { AppConfig, HardwareSnapshot, MetricMeta, TuningState } from '../../../electron/shared/types'
import { PanelRenderer } from './PanelRenderer'
import { formatValue, statusColor } from '../../utils'
import { METRICS } from '../../../electron/shared/types'

interface DashboardProps {
  config: AppConfig
  latest: HardwareSnapshot | null
  history: HardwareSnapshot[]
  stress: boolean
  tuning: TuningState
  onToggleStress: () => void
  onToggleOverlay: () => void
  onNextProfile: () => void
}

export function Dashboard({ config, latest, history, stress, tuning, onToggleStress, onToggleOverlay, onNextProfile }: DashboardProps) {
  const profile = config.overclock.profiles.find((p) => p.id === config.overclock.activeProfileId)
  const fps = latest?.values.fps
  // 帧率未接入真实采集器时显示 --，而不是用 0 触发告警红色
  const fpsColor = fps === undefined ? 'rgba(148,163,184,0.65)' : statusColor(METRICS.fps, fps)

  return (
    <div className="page dashboard-page">
      <div className="hero">
        <div className="hero-main">
          <div className="hero-label">实时帧率 · {latest?.source === 'simulated' ? '模拟数据（非真实）' : '真实硬件'}</div>
          <div className="hero-value" style={{ color: fpsColor }}>
            {formatValue('fps', latest?.values.fps)}<span>FPS</span>
          </div>
          <div className="hero-sub">
            <span>帧生成 {formatValue('frameTime', latest?.values.frameTime)} ms</span>
            <span className="dot" />
            <span>GPU {formatValue('gpuTemp', latest?.values.gpuTemp)}°C</span>
            <span className="dot" />
            <span>CPU {formatValue('cpuTemp', latest?.values.cpuTemp)}°C</span>
          </div>
        </div>
        <div className="hero-actions">
          <button className={`btn ${config.overlay.visible ? 'btn-primary' : ''}`} onClick={onToggleOverlay}>
            {config.overlay.visible ? '隐藏覆盖层' : '显示覆盖层'}
          </button>
          <button className={`btn ${stress ? 'btn-warn' : ''}`} onClick={onToggleStress}>
            {stress ? '停止压力测试' : '压力测试'}
          </button>
          <button className="btn" onClick={onNextProfile}>方案：{profile?.name ?? '默认'} →</button>
        </div>
      </div>

      <div className="section-head">
        <h2>实时数据面板</h2>
        <span className="muted">采样 {history.length} 帧 · 每 {config.general.pollIntervalMs} ms</span>
      </div>

      <div className="panel-grid">
        {config.dashboard.panels.map((panel) => (
          <PanelRenderer key={panel.id} panel={panel} latest={latest} history={history} />
        ))}
      </div>

      <div className="status-strip">
        <div className="status-item">
          <span className="status-dot ok" />
          <span>数据源</span>
          <strong>{latest?.source === 'simulated' ? '模拟数据源（非真实）' : latest?.source === 'native' ? '本机系统（真实）' : latest?.source ?? '等待数据'}</strong>
        </div>
        <div className="status-item">
          <span className={`status-dot ${tempState(latest?.values.gpuTemp, METRICS.gpuTemp).dot}`} />
          <span>显卡状态</span>
          <strong>{tempState(latest?.values.gpuTemp, METRICS.gpuTemp).label}</strong>
        </div>
        <div className="status-item">
          <span className={`status-dot ${tempState(latest?.values.cpuTemp, METRICS.cpuTemp).dot}`} />
          <span>处理器状态</span>
          <strong>{tempState(latest?.values.cpuTemp, METRICS.cpuTemp).label}</strong>
        </div>
        <div className="status-item">
          <span className="status-dot info" />
          <span>调校模式</span>
          <strong>{config.tuning.mode === 'hardware' ? '硬件模式（写入驱动）' : '仅校验（不写硬件）'}</strong>
        </div>
      </div>
    </div>
  )
}

/** 温度状态：读不到数据时显示「未知」，避免伪造「正常」 */
function tempState(value: number | undefined, meta: MetricMeta): { dot: string; label: string } {
  if (value === undefined || !Number.isFinite(value)) return { dot: 'info', label: '未知（无传感器）' }
  if (value >= meta.critical) return { dot: 'warn', label: '过热' }
  if (value >= meta.warn) return { dot: 'warn', label: '偏高' }
  return { dot: 'ok', label: '正常' }
}
