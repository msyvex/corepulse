import { useEffect, useState } from 'react'
import type { AppConfig, DashboardPanel, MetricKey, PanelStyle } from '../../../electron/shared/types'
import { METRIC_KEYS, METRICS } from '../../../electron/shared/types'

interface PanelsPageProps {
  config: AppConfig
  saving: boolean
  onSave: (patch: unknown) => Promise<{ ok: boolean; error?: string }>
}

const STYLES: { value: PanelStyle; label: string }[] = [
  { value: 'number', label: '大数字' },
  { value: 'gauge', label: '环形仪表' },
  { value: 'bar', label: '进度条' },
  { value: 'spark', label: '趋势图' }
]

export function PanelsPage({ config, saving, onSave }: PanelsPageProps) {
  const [panels, setPanels] = useState<DashboardPanel[]>(config.dashboard.panels)
  const [overlayMetrics, setOverlayMetrics] = useState<MetricKey[]>(config.overlay.metrics)

  useEffect(() => setPanels(config.dashboard.panels), [config.dashboard.panels])
  useEffect(() => setOverlayMetrics(config.overlay.metrics), [config.overlay.metrics])

  const patch = (index: number, value: Partial<DashboardPanel>) => {
    setPanels((prev) => prev.map((item, i) => (i === index ? { ...item, ...value } : item)))
  }

  const move = (index: number, delta: number) => {
    setPanels((prev) => {
      const next = [...prev]
      const target = index + delta
      if (target < 0 || target >= next.length) return prev
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  const add = () => {
    setPanels((prev) => [
      ...prev,
      { id: `p-${Date.now()}`, metric: 'cpuPower', title: '处理器功耗', style: 'bar', span: 1 }
    ])
  }

  const toggleOverlayMetric = (key: MetricKey) => {
    setOverlayMetrics((prev) => prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key])
  }

  const save = async () => {
    await onSave({ dashboard: { panels }, overlay: { metrics: overlayMetrics } })
  }

  return (
    <div className="page">
      <div className="section-head">
        <h2>自定义数据面板</h2>
        <span className="muted">调整仪表盘卡片与覆盖层显示项</span>
      </div>

      <div className="panel-list">
        {panels.map((panel, index) => (
          <div className="panel-row" key={panel.id}>
            <div className="row-index">{String(index + 1).padStart(2, '0')}</div>
            <div className="row-fields">
              <label>
                <span>标题</span>
                <input value={panel.title} onChange={(e) => patch(index, { title: e.target.value })} />
              </label>
              <label>
                <span>数据项</span>
                <select value={panel.metric} onChange={(e) => {
                  const metric = e.target.value as MetricKey
                  patch(index, { metric, title: panel.title || METRICS[metric].label })
                }}>
                  {METRIC_KEYS.map((key) => <option key={key} value={key}>{METRICS[key].label}</option>)}
                </select>
              </label>
              <label>
                <span>样式</span>
                <select value={panel.style} onChange={(e) => patch(index, { style: e.target.value as PanelStyle })}>
                  {STYLES.map((style) => <option key={style.value} value={style.value}>{style.label}</option>)}
                </select>
              </label>
              <label>
                <span>宽度</span>
                <select value={panel.span} onChange={(e) => patch(index, { span: Number(e.target.value) as 1 | 2 })}>
                  <option value={1}>1 格</option>
                  <option value={2}>2 格</option>
                </select>
              </label>
            </div>
            <div className="row-actions">
              <button className="icon-btn" onClick={() => move(index, -1)} title="上移">↑</button>
              <button className="icon-btn" onClick={() => move(index, 1)} title="下移">↓</button>
              <button className="icon-btn danger" onClick={() => setPanels((prev) => prev.filter((_, i) => i !== index))} title="删除">×</button>
            </div>
          </div>
        ))}
      </div>
      <button className="btn btn-ghost full" onClick={add}>+ 添加面板</button>

      <div className="section-head spaced">
        <h2>覆盖层显示项</h2>
        <span className="muted">游戏中叠加显示的指标（按勾选顺序）</span>
      </div>
      <div className="chip-grid">
        {METRIC_KEYS.map((key) => (
          <button
            key={key}
            className={`chip ${overlayMetrics.includes(key) ? 'chip-on' : ''}`}
            onClick={() => toggleOverlayMetric(key)}
          >
            {METRICS[key].label}
          </button>
        ))}
      </div>

      <div className="sticky-save">
        <button className="btn btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? '保存中…' : '保存布局'}
        </button>
      </div>
    </div>
  )
}
