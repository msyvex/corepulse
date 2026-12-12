import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { useConfig } from './hooks/useConfig'
import { useTelemetry } from './hooks/useTelemetry'
import { useToasts } from './hooks/useToasts'
import { useTuningState } from './hooks/useTuningState'
import { useBackends } from './hooks/useBackends'
import { useAutoConfig } from './hooks/useAutoConfig'
import { Dashboard } from './components/dashboard/Dashboard'
import { PanelsPage } from './components/panels/PanelsPage'
import { FanCurvePage } from './components/tuning/FanCurvePage'
import { OverclockPage } from './components/tuning/OverclockPage'
import { SettingsPage } from './components/settings/SettingsPage'
import { Toasts } from './components/common/Toasts'
import type { FanCurve } from '../electron/shared/types'

type Page = 'dashboard' | 'panels' | 'fan' | 'oc' | 'settings'

function sourceLabelFor(source?: string): string {
  switch (source) {
    case 'native': return '本机系统（真实 CPU / 内存 / GPU）'
    case 'simulated': return '模拟数据源（演示，非真实数据）'
    case 'nvml': return 'NVIDIA NVML（真实 GPU）'
    case 'lhm': case 'wmi': return 'LibreHardwareMonitor（真实传感器）'
    default: return '初始化中'
  }
}

const NAV: { id: Page; label: string; icon: ReactNode }[] = [
  { id: 'dashboard', label: '实时仪表盘', icon: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></> },
  { id: 'panels', label: '数据面板', icon: <><path d="M4 7h16M4 17h16" /><circle cx="9" cy="7" r="2" /><circle cx="15" cy="17" r="2" /></> },
  { id: 'fan', label: '风扇曲线', icon: <><circle cx="12" cy="12" r="9" /><path d="M12 12c3-2 4-5 2-7M12 12c-3 1-6 0-6-3M12 12c1 3 0 6-3 6" /></> },
  { id: 'oc', label: '超频调校', icon: <><path d="M5 17a7 7 0 1 1 14 0" /><path d="M12 13l4-4" /><circle cx="12" cy="13" r="1.5" /></> },
  { id: 'settings', label: '设置', icon: <><circle cx="12" cy="12" r="3" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" /></> }
]

export default function App() {
  const [page, setPage] = useState<Page>('dashboard')
  const [stress, setStress] = useState(false)
  const { config, saving, update, reset } = useConfig()
  const { latest, history } = useTelemetry()
  const { toasts, dismiss } = useToasts(config?.general.showNotifications ?? true)
  const tuning = useTuningState()
  const { backends, probing } = useBackends()
  const { report: autoReport, running: autoRunning, rerun: runAutoConfig } = useAutoConfig()

  useEffect(() => {
    if (latest?.stress !== undefined) setStress(latest.stress)
  }, [latest?.stress])

  if (!config) {
    return <div className="loading"><div className="spinner" /><span>正在加载配置…</span></div>
  }

  const savePatch = async (patch: unknown): Promise<{ ok: boolean; error?: string }> => {
    const result = await update(patch)
    return { ok: result.ok, error: result.error }
  }

  const toggleStress = async () => {
    const next = !stress
    setStress(next)
    await window.api.setStress(next)
  }

  return (
    <div className="app-shell">
      <header className="titlebar">
        <div className="brand">
          <span className="brand-mark">CP</span>
          <span className="brand-name">CorePulse</span>
          <span className="brand-sub">游戏硬件监控与调校中心</span>
        </div>
        <div className="titlebar-status">
          <span className={`live-dot ${latest ? 'on' : ''}`} />
          {latest ? '实时监控中' : '等待数据'}
        </div>
        <div className="window-controls">
          <button onClick={() => window.api.minimize()} title="最小化">─</button>
          <button onClick={() => window.api.close()} title="关闭">×</button>
        </div>
      </header>

      <div className="body">
        <aside className="sidebar">
          {NAV.map((item) => (
            <button key={item.id} className={`nav-item ${page === item.id ? 'active' : ''}`} onClick={() => setPage(item.id)}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{item.icon}</svg>
              <span>{item.label}</span>
            </button>
          ))}
          <div className="sidebar-foot">
            <div>版本 0.6.0</div>
            <div>{sourceLabelFor(latest?.source)} · {config.tuning.mode === 'hardware' ? '硬件模式' : '安全模式'}</div>
          </div>
        </aside>

        <main className="content">
          {page === 'dashboard' && (
            <Dashboard
              config={config} latest={latest} history={history} stress={stress} tuning={tuning}
              onToggleStress={() => void toggleStress()}
              onToggleOverlay={() => void window.api.toggleOverlay()}
              onNextProfile={() => void window.api.nextProfile()}
            />
          )}
          {page === 'panels' && <PanelsPage config={config} saving={saving} onSave={savePatch} />}
          {page === 'fan' && (
            <FanCurvePage
              config={config} appliedAt={tuning.fan.appliedAt}
              onApply={(curve: FanCurve, confirmed?: boolean) => window.api.applyFanCurve(curve, confirmed)}
              onOpenSettings={() => setPage('settings')}
            />
          )}
          {page === 'oc' && (
            <OverclockPage
              config={config} saving={saving} latest={latest} appliedAt={tuning.overclock.appliedAt}
              mode={tuning.overclock.mode} onSaveConfig={update}
              onApply={(id, confirmed) => window.api.applyProfile(id, confirmed)}
              onRollback={() => window.api.rollbackTuning()}
              onOpenSettings={() => setPage('settings')}
            />
          )}
          {page === 'settings' && (
            <SettingsPage
              config={config} saving={saving} onSave={savePatch} onReset={reset}
              backends={backends} probing={probing}
              autoReport={autoReport} autoRunning={autoRunning} onAutoConfigure={runAutoConfig}
              onSwitchSource={async (id) => window.api.switchDataSource(id)}
              sourceLabel={sourceLabelFor(latest?.source)}
            />
          )}
        </main>
      </div>

      <Toasts toasts={toasts} onDismiss={dismiss} />
    </div>
  )
}
