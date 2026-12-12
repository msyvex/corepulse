import { useEffect, useState } from 'react'
import type { AppConfig, ConfigUpdateResult, HardwareSnapshot, OcProfile, TuningResult } from '../../../electron/shared/types'
import { RiskConfirmDialog } from '../common/RiskConfirmDialog'

interface OverclockPageProps {
  config: AppConfig
  saving: boolean
  latest: HardwareSnapshot | null
  appliedAt: number | null
  mode: string
  onSaveConfig: (patch: unknown) => Promise<ConfigUpdateResult>
  onApply: (id: string, confirmed?: boolean) => Promise<TuningResult>
  onRollback: () => Promise<TuningResult>
}

export function OverclockPage({ config, saving, latest, appliedAt, mode, onSaveConfig, onApply, onRollback }: OverclockPageProps) {
  const [profiles, setProfiles] = useState<OcProfile[]>(config.overclock.profiles)
  const [activeId, setActiveId] = useState(config.overclock.activeProfileId)
  const [pending, setPending] = useState<string | null>(null)

  useEffect(() => setProfiles(config.overclock.profiles), [config.overclock.profiles])
  useEffect(() => setActiveId(config.overclock.activeProfileId), [config.overclock.activeProfileId])

  const hardwareMode = config.tuning.mode === 'hardware' && config.tuning.backend === 'nvml' && !config.general.demoMode

  const submit = async (id: string, confirmed: boolean) => {
    const result = await onApply(id, confirmed)
    if (result.code === 'confirm-required') setPending(id)
    else setPending(null)
  }

  const profile = profiles.find((p) => p.id === activeId) ?? profiles[0]
  const safety = config.overclock.safety

  const update = (patch: Partial<OcProfile>) => {
    if (!profile) return
    setProfiles((prev) => prev.map((p) => (p.id === profile.id ? { ...p, ...patch } : p)))
  }

  const apply = async () => {
    if (!profile) return
    const saved = await onSaveConfig({ overclock: { profiles } })
    if (!saved.ok) return
    await submit(profile.id, false)
  }

  if (!profile) return <div className="page">暂无超频方案</div>

  return (
    <div className="page">
      <div className="section-head">
        <h2>CPU / GPU 超频</h2>
        <span className="muted">方案化管理与安全阈值校验</span>
      </div>

      <div className={`notice ${hardwareMode ? 'warning' : ''}`}>
        {hardwareMode ? (
          <><strong>硬件模式：</strong>方案将写入 NVIDIA 驱动层（功耗墙 + 频率偏移），写入前需二次确认；不刷写固件，重启后恢复默认。可随时回滚。</>
        ) : (
          <><strong>演示模式：</strong>所有参数仅做校验并保存配置，不会实际超频或修改电压。切换硬件模式需在「设置 → 硬件调校后端」中配置。</>
        )}
      </div>

      <div className="profile-tabs">
        {profiles.map((item) => (
          <button key={item.id} className={`chip ${item.id === activeId ? 'chip-on' : ''}`} onClick={() => setActiveId(item.id)}>
            {item.name}
          </button>
        ))}
      </div>

      <div className="oc-grid">
        <div className="card">
          <h3>{profile.name} · 参数</h3>
          <div className="slider-field">
            <label><span>GPU 核心偏移</span><strong>{profile.gpuCoreOffsetMHz > 0 ? '+' : ''}{profile.gpuCoreOffsetMHz} MHz</strong></label>
            <input type="range" min={-safety.maxCoreOffsetMHz} max={safety.maxCoreOffsetMHz} step={5}
              value={profile.gpuCoreOffsetMHz} onChange={(e) => update({ gpuCoreOffsetMHz: Number(e.target.value) })} />
            <small>安全上限 ±{safety.maxCoreOffsetMHz} MHz</small>
          </div>
          <div className="slider-field">
            <label><span>GPU 显存偏移</span><strong>{profile.gpuMemOffsetMHz > 0 ? '+' : ''}{profile.gpuMemOffsetMHz} MHz</strong></label>
            <input type="range" min={-safety.maxMemOffsetMHz} max={safety.maxMemOffsetMHz} step={10}
              value={profile.gpuMemOffsetMHz} onChange={(e) => update({ gpuMemOffsetMHz: Number(e.target.value) })} />
            <small>安全上限 ±{safety.maxMemOffsetMHz} MHz</small>
          </div>
          <div className="slider-field">
            <label><span>CPU 倍率偏移</span><strong>{profile.cpuRatio > 0 ? '+' : ''}{profile.cpuRatio}x</strong></label>
            <input type="range" min={-10} max={20} step={1}
              value={profile.cpuRatio} onChange={(e) => update({ cpuRatio: Number(e.target.value) })} />
            <small>需 CPU 支持不锁倍率，实际生效取决于硬件</small>
          </div>
          <div className="slider-field">
            <label><span>功耗墙</span><strong>{profile.powerLimitPct}%</strong></label>
            <input type="range" min={80} max={120} step={1}
              value={profile.powerLimitPct} onChange={(e) => update({ powerLimitPct: Number(e.target.value) })} />
            <small>允许范围 80%–120%</small>
          </div>
        </div>

        <div className="card">
          <h3>安全状态</h3>
          <div className="safety-row"><span>当前 GPU 温度</span><strong>{latest?.values.gpuTemp?.toFixed(0) ?? '--'}°C / 上限 {safety.maxGpuTempC}°C</strong></div>
          <div className="safety-row"><span>当前 CPU 温度</span><strong>{latest?.values.cpuTemp?.toFixed(0) ?? '--'}°C / 上限 {safety.maxCpuTempC}°C</strong></div>
          <div className="safety-row"><span>方案状态</span><strong>{activeId === profile.id ? '当前方案' : '未应用'}</strong></div>
          <div className="safety-row"><span>应用模式</span><strong>{mode === 'hardware' ? '硬件（驱动层）' : '演示（dry-run）'}</strong></div>
          {appliedAt && <div className="applied-at">上次应用：{new Date(appliedAt).toLocaleTimeString()}</div>}
          <button className="btn btn-primary full" onClick={() => void apply()} disabled={saving}>
            {saving ? '保存中…' : '校验并应用方案'}
          </button>
          {hardwareMode && <button className="btn btn-ghost full" onClick={() => void onRollback()}>回滚到安全状态</button>}
          <p className="hint">应用前会校验偏移范围与实时温度；任一项超限将拒绝应用并给出提示。</p>
        </div>
      </div>

      {pending && (
        <RiskConfirmDialog
          title="确认写入超频设置"
          action="确认写入"
          onCancel={() => setPending(null)}
          onConfirm={() => void submit(pending, true)}
        />
      )}
    </div>
  )
}
