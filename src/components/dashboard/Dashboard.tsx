import type { AppConfig, HardwareSnapshot, TuningState } from '../../../electron/shared/types'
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
  const fps = latest?.values.fps ?? 0
  const fpsColor = statusColor(METRICS.fps, fps)
  const gpuTemp = latest?.values.gpuTemp ?? 0
  const cpuTemp = latest?.values.cpuTemp ?? 0

  return (
    <div className="page dashboard-page">
      <div className="hero">
        <div className="hero-main">
          <div className="hero-label">实时帧率 · {latest?.source === 'simulated' ? '演示数据' : '硬件数据'}</div>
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
            {stress ? '停止压力演示' : '压力演示'}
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
          <strong>{latest?.source === 'simulated' ? '模拟数据源' : latest?.source ?? '等待数据'}</strong>
        </div>
        <div className="status-item">
          <span className={`status-dot ${gpuTemp >= METRICS.gpuTemp.warn ? 'warn' : 'ok'}`} />
          <span>显卡状态</span>
          <strong>{gpuTemp >= METRICS.gpuTemp.critical ? '过热' : gpuTemp >= METRICS.gpuTemp.warn ? '偏高' : '正常'}</strong>
        </div>
        <div className="status-item">
          <span className={`status-dot ${cpuTemp >= METRICS.cpuTemp.warn ? 'warn' : 'ok'}`} />
          <span>处理器状态</span>
          <strong>{cpuTemp >= METRICS.cpuTemp.critical ? '过热' : cpuTemp >= METRICS.cpuTemp.warn ? '偏高' : '正常'}</strong>
        </div>
        <div className="status-item">
          <span className="status-dot info" />
          <span>调校模式</span>
          <strong>演示 / 未写入硬件</strong>
        </div>
      </div>
    </div>
  )
}
