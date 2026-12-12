import { useEffect, useState } from 'react'
import type { AppConfig, FanCurve, FanPoint, TuningResult } from '../../../electron/shared/types'
import { dryRunReasons } from '../../utils'
import { RiskConfirmDialog } from '../common/RiskConfirmDialog'

interface FanCurvePageProps {
  config: AppConfig
  appliedAt: number | null
  onApply: (curve: FanCurve, confirmed?: boolean) => Promise<TuningResult>
  onOpenSettings?: () => void
}

const W = 420
const H = 230
const PX = 40
const PY = 20
const PW = W - PX - 24
const PH = H - PY - 34

const toX = (temp: number) => PX + ((temp - 20) / 80) * PW
const toY = (pct: number) => PY + PH - (pct / 100) * PH

export function FanCurvePage({ config, appliedAt, onApply, onOpenSettings }: FanCurvePageProps) {
  const [points, setPoints] = useState<FanPoint[]>(config.fan.points)
  const [enabled, setEnabled] = useState(config.fan.enabled)
  const [selected, setSelected] = useState(0)
  const [pending, setPending] = useState<FanCurve | null>(null)

  useEffect(() => setPoints(config.fan.points), [config.fan.points])
  useEffect(() => setEnabled(config.fan.enabled), [config.fan.enabled])

  const hardwareMode = config.tuning.mode === 'hardware' && config.tuning.backend === 'nvml' && !config.general.demoMode
  const reasons = hardwareMode ? [] : dryRunReasons(config)

  const submit = async (curve: FanCurve, confirmed: boolean) => {
    const result = await onApply(curve, confirmed)
    if (result.code === 'confirm-required') setPending(curve)
    else setPending(null)
  }

  const current = points[Math.min(selected, points.length - 1)]
  const updatePoint = (patch: Partial<FanPoint>) => {
    setPoints((prev) => prev.map((point, index) => (index === selected ? { ...point, ...patch } : point)))
  }

  const addPoint = () => {
    if (points.length >= 10) return
    const last = points[points.length - 1]
    const temp = Math.min(105, last.temp + 8)
    setPoints((prev) => [...prev, { temp, pct: Math.min(100, last.pct + 6) }])
    setSelected(points.length)
  }

  const removePoint = () => {
    if (points.length <= 2) return
    setPoints((prev) => prev.filter((_, index) => index !== selected))
    setSelected((prev) => Math.max(0, prev - 1))
  }

  const line = points.map((p) => `${toX(p.temp)},${toY(p.pct)}`).join(' ')

  return (
    <div className="page">
      <div className="section-head">
        <h2>风扇曲线</h2>
        <span className="muted">按 GPU 温度自动映射风扇转速</span>
      </div>

      <div className={`notice ${hardwareMode ? 'warning' : ''}`}>
        {hardwareMode ? (
          <><strong>硬件模式：</strong>曲线将写入 NVIDIA 驱动层（软件插值近似风扇曲线），写入前需二次确认；不刷写固件，重启后恢复默认。</>
        ) : (
          <>
            <strong>仅校验模式（dry-run）：</strong>当前曲线只做参数校验并保存，不会写入驱动。<br />监控与仪表盘不受影响，采样始终是真实读数。
            {reasons.length > 0 && <>原因：{reasons.join('、')}。</>}
            {onOpenSettings && (
              <button type="button" className="notice-action" onClick={onOpenSettings}>去设置启用</button>
            )}
          </>
        )}
      </div>

      <div className="fan-layout">
        <div className="fan-chart-card">
          <svg viewBox={`0 0 ${W} ${H}`} className="fan-chart">
            {[0, 25, 50, 75, 100].map((v) => (
              <g key={v}>
                <line x1={PX} y1={toY(v)} x2={W - 24} y2={toY(v)} className="grid-line" />
                <text x={PX - 8} y={toY(v) + 4} textAnchor="end" className="axis-label">{v}</text>
              </g>
            ))}
            {[20, 40, 60, 80, 100].map((t) => (
              <text key={t} x={toX(t)} y={H - 8} textAnchor="middle" className="axis-label">{t}°</text>
            ))}
            <polyline points={line} className="fan-line" />
            {points.map((point, index) => (
              <circle
                key={index}
                cx={toX(point.temp)} cy={toY(point.pct)} r={index === selected ? 8 : 6}
                className={`fan-point ${index === selected ? 'selected' : ''}`}
                onClick={() => setSelected(index)}
              />
            ))}
          </svg>
          <div className="chart-caption">横轴：GPU 温度 · 纵轴：风扇转速 %</div>
        </div>

        <div className="fan-editor">
          <label className="switch-row">
            <span>启用自定义风扇曲线</span>
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          </label>

          <div className="field-group">
            <label>
              <span>温度点 {current ? `${current.temp}°C` : '--'}</span>
              <input type="range" min={20} max={105} value={current?.temp ?? 20}
                onChange={(e) => updatePoint({ temp: Number(e.target.value) })} />
            </label>
            <label>
              <span>转速 {current ? `${current.pct}%` : '--'}</span>
              <input type="range" min={0} max={100} value={current?.pct ?? 0}
                onChange={(e) => updatePoint({ pct: Number(e.target.value) })} />
            </label>
          </div>

          <div className="button-row">
            <button className="btn btn-ghost" onClick={addPoint}>+ 控制点</button>
            <button className="btn btn-ghost" onClick={removePoint}>− 控制点</button>
          </div>

          <div className="point-table">
            {points.map((point, index) => (
              <button key={index} className={`point-row ${index === selected ? 'active' : ''}`} onClick={() => setSelected(index)}>
                <span>P{index + 1}</span><span>{point.temp}°C</span><span>{point.pct}%</span>
              </button>
            ))}
          </div>

          <button className="btn btn-primary full" onClick={() => void submit({ enabled, points }, false)}>
            {hardwareMode ? '应用风扇曲线（写入驱动）' : '保存并校验曲线'}
          </button>
          {appliedAt && <div className="applied-at">上次应用：{new Date(appliedAt).toLocaleTimeString()}</div>}
        </div>
      </div>

      {pending && (
        <RiskConfirmDialog
          title="确认写入风扇设置"
          action="确认写入"
          onCancel={() => setPending(null)}
          onConfirm={() => void submit(pending, true)}
        />
      )}
    </div>
  )
}
