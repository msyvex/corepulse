import { useEffect, useState } from 'react'
import type { AppConfig, AutoConfigReport, BackendStatus, DataSourceId } from '../../../electron/shared/types'
import { METRICS } from '../../../electron/shared/types'
import { HotkeyInput } from '../common/HotkeyInput'
import { sensorStatusLabel, useSensors } from '../../hooks/useSensors'

interface SettingsPageProps {
  config: AppConfig
  sourceLabel: string
  saving: boolean
  backends: BackendStatus[]
  probing: boolean
  autoReport: AutoConfigReport | null
  autoRunning: boolean
  onAutoConfigure: () => Promise<unknown>
  onSave: (patch: unknown) => Promise<{ ok: boolean; error?: string }>
  onReset: () => Promise<AppConfig>
  onSwitchSource: (id: string) => Promise<{ ok: boolean; message: string }>
}

const TIER_TEXT: Record<string, string> = {
  entry: '入门 / 核显',
  mainstream: '主流',
  high: '高性能',
  flagship: '旗舰',
  unknown: '未识别'
}

const SOURCE_TEXT: Record<string, string> = {
  native: '本机系统（真实 CPU / 内存 / AMD GPU）',
  nvml: 'NVIDIA NVML（驱动层真实遥测）',
  lhm: 'LibreHardwareMonitor（WMI 真实传感器）',
  wmi: 'LibreHardwareMonitor（WMI 真实传感器）',
  simulated: '模拟数据源（仅当真实源全部不可用）'
}

export function SettingsPage({
  config, sourceLabel, saving, backends, probing,
  autoReport, autoRunning, onAutoConfigure,
  onSave, onReset, onSwitchSource
}: SettingsPageProps) {
  const sensors = useSensors()
  const [draft, setDraft] = useState<AppConfig>(() => structuredClone(config))
  const [switching, setSwitching] = useState(false)

  useEffect(() => setDraft(structuredClone(config)), [config])

  const setGeneral = (patch: Partial<AppConfig['general']>) =>
    setDraft((prev) => ({ ...prev, general: { ...prev.general, ...patch } }))
  const setOverlay = (patch: Partial<AppConfig['overlay']>) =>
    setDraft((prev) => ({ ...prev, overlay: { ...prev.overlay, ...patch } }))
  const setHotkey = (key: keyof AppConfig['hotkeys'], value: string) =>
    setDraft((prev) => ({ ...prev, hotkeys: { ...prev.hotkeys, [key]: value } }))
  const setSafety = (patch: Partial<AppConfig['overclock']['safety']>) =>
    setDraft((prev) => ({
      ...prev,
      overclock: { ...prev.overclock, safety: { ...prev.overclock.safety, ...patch } }
    }))
  const setTuning = (patch: Partial<AppConfig['tuning']>) =>
    setDraft((prev) => ({ ...prev, tuning: { ...prev.tuning, ...patch } }))
  const setWatchdog = (patch: Partial<AppConfig['tuning']['watchdog']>) =>
    setDraft((prev) => ({ ...prev, tuning: { ...prev.tuning, watchdog: { ...prev.tuning.watchdog, ...patch } } }))

  const nvml = backends.find((b) => b.id === 'nvml')
  const capLabel = (on: boolean) => on ? '支持' : '不支持'

  const changeSource = async (id: DataSourceId) => {
    setGeneral({ dataSource: id, dataSourcePinned: true })
    await onSave({ general: { dataSource: id, dataSourcePinned: true } })
    setSwitching(true)
    await onSwitchSource(id)
    setSwitching(false)
  }

  /** 取消手动锁定，重新交给自动识别决定数据源 */
  const followAuto = async () => {
    setGeneral({ dataSourcePinned: false })
    await onSave({ general: { dataSourcePinned: false } })
    await onAutoConfigure()
  }

  const profile = autoReport?.profile ?? null
  const readable = new Set(profile?.readableMetrics ?? [])

  return (
    <div className="page">
      <div className="section-head">
        <h2>设置</h2>
        <span className="muted">配置保存在应用用户目录中</span>
      </div>

      <div className="settings-grid">
        <section className="card card-wide">
          <h3>本机硬件自动识别</h3>
          <label className="switch-row">
            <span>每次启动自动识别硬件并自动配置（数据源 / 阈值 / 风扇曲线 / 面板）</span>
            <input
              type="checkbox"
              checked={draft.general.autoConfigure}
              onChange={(e) => setGeneral({ autoConfigure: e.target.checked })}
            />
          </label>
          <div className="hint">
            识别过程只读：读取 CPU/显卡型号、内存、显示器与驱动能力，再用实测采样确认每个指标真的读得到。关闭后仍可手动点下面的按钮识别一次。
          </div>

          {!autoReport && <div className="hint">正在识别本机硬件…</div>}

          {profile && (
            <>
              <div className="profile-grid">
                <div className="profile-item">
                  <span className="profile-key">处理器</span>
                  <span className="profile-val">{profile.cpu.name}</span>
                  <span className="profile-sub">
                    {profile.cpu.vendor.toUpperCase()} · {profile.cpu.cores} 核 {profile.cpu.threads} 线程
                    {profile.cpu.maxClockGHz > 0 ? ` · 标称 ${profile.cpu.maxClockGHz}GHz` : ''}
                  </span>
                </div>
                <div className="profile-item">
                  <span className="profile-key">显卡</span>
                  <span className="profile-val">{profile.gpu.name}</span>
                  <span className="profile-sub">
                    {profile.gpu.integrated ? '核显' : '独显'}
                    {profile.gpu.vramGB > 0 ? ` · ${profile.gpu.vramGB}GB 显存` : ''}
                    {` · 档位 ${TIER_TEXT[profile.gpu.tier]}`}
                  </span>
                </div>
                <div className="profile-item">
                  <span className="profile-key">内存 / 显示</span>
                  <span className="profile-val">{profile.ramGB > 0 ? `${profile.ramGB} GB` : '未知'}</span>
                  <span className="profile-sub">{profile.displays} 台显示器 · {profile.os}</span>
                </div>
                <div className="profile-item">
                  <span className="profile-key">自动选择数据源</span>
                  <span className="profile-val">{SOURCE_TEXT[profile.recommendedSource]}</span>
                  <span className="profile-sub">{profile.reason}</span>
                </div>
              </div>

              <div className="metric-chips">
                <span className="muted">实测可读：</span>
                {(profile.readableMetrics.length ? profile.readableMetrics : []).map((key) => (
                  <span className="metric-chip on" key={key}>{METRICS[key].label}</span>
                ))}
                {profile.readableMetrics.length === 0 && <span className="metric-chip off">无</span>}
                {(['gpuTemp', 'cpuTemp', 'fps'] as const)
                  .filter((key) => !readable.has(key))
                  .map((key) => <span className="metric-chip off" key={key}>{METRICS[key].label} 读不到</span>)}
              </div>

              <div className="backend-list compact">
                {profile.backends.map((item) => (
                  <div className="backend-item" key={item.id}>
                    <div>
                      <div className="be-name">{item.name}</div>
                      <div className="be-detail">{item.reason}</div>
                    </div>
                    <span className={`backend-badge ${item.available ? 'on' : 'off'}`}>{item.available ? '● 可用' : '○ 不可用'}</span>
                  </div>
                ))}
              </div>

              {profile.hints.length > 0 && (
                <div className="notice">
                  <strong>读不到的指标与解锁方式：</strong>
                  <ul className="hint-list">
                    {profile.hints.map((hint) => <li key={hint}>{hint}</li>)}
                  </ul>
                </div>
              )}

              {autoReport && autoReport.changes.length > 0 && (
                <div className="notice">
                  <strong>本次自动配置：</strong>
                  <ul className="hint-list">
                    {autoReport.changes.map((change) => (
                      <li key={`${change.label}-${change.to}`}>{change.label}：{change.from} → {change.to}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="auto-actions">
                <button className="btn btn-ghost" onClick={() => void onAutoConfigure()} disabled={autoRunning}>
                  {autoRunning ? '正在识别…' : '立即重新识别并配置'}
                </button>
                {config.general.dataSourcePinned && (
                  <button className="btn btn-ghost" onClick={() => void followAuto()} disabled={autoRunning || saving}>
                    数据源改为跟随自动识别
                  </button>
                )}
                <span className="muted auto-stamp">
                  {autoReport?.appliedAt ? `上次识别：${new Date(autoReport.appliedAt).toLocaleString('zh-CN')}` : ''}
                </span>
              </div>
            </>
          )}
        </section>

        <section className="card">
          <h3>常规与数据源</h3>
          <label className="switch-row">
            <span>开机自启（随 Windows 登录，静默进入托盘）</span>
            <input type="checkbox" checked={draft.general.autoLaunch} onChange={(e) => setGeneral({ autoLaunch: e.target.checked })} />
          </label>
          <label className="switch-row">
            <span>关闭 / 最小化到托盘（保持后台监控）</span>
            <input type="checkbox" checked={draft.general.minimizeToTray} onChange={(e) => setGeneral({ minimizeToTray: e.target.checked })} />
          </label>
          <label className="switch-row">
            <span>启动时最小化主窗口</span>
            <input type="checkbox" checked={draft.general.startMinimized} onChange={(e) => setGeneral({ startMinimized: e.target.checked })} />
          </label>
          <label className="switch-row">
            <span>显示信息提示浮窗（Toast）</span>
            <input type="checkbox" checked={draft.general.showNotifications} onChange={(e) => setGeneral({ showNotifications: e.target.checked })} />
          </label>
          <div className="hint">
            开机自启仅对打包版 exe 生效；关闭信息浮窗后提示不再弹出，但错误仍写入运行日志。覆盖层可用 Ctrl+Shift+O 单独关闭。
          </div>
          <label className="field">
            <span>采样间隔：{draft.general.pollIntervalMs} ms</span>
            <input type="range" min={200} max={3000} step={100} value={draft.general.pollIntervalMs}
              onChange={(e) => setGeneral({ pollIntervalMs: Number(e.target.value) })} />
          </label>
          <label className="field">
            <span>历史缓存帧数</span>
            <input type="number" min={10} max={600} value={draft.general.historySize}
              onChange={(e) => setGeneral({ historySize: Number(e.target.value) })} />
          </label>
          <label className="field">
            <span>数据源</span>
            <select value={draft.general.dataSource} onChange={(e) => void changeSource(e.target.value as DataSourceId)}>
              <option value="native">本机系统（真实 CPU / 内存 / AMD GPU · 零依赖）</option>
              <option value="nvml">NVIDIA NVML（真实 GPU · 需 N 卡驱动）</option>
              <option value="lhm">LibreHardwareMonitor（WMI 真实传感器 · 内置组件自动部署）</option>
              <option value="simulated">模拟数据源（仅供界面演示，非真实数据）</option>
            </select>
          </label>
          <div className="hint">当前生效数据源：{sourceLabel}。监控读数始终来自真实硬件接口，只有「写入硬件」会被跳过。{switching && ' 正在切换…'}{config.general.dataSourcePinned ? '已手动指定，自动识别不会改动此项。' : '由自动识别管理，可在上方关闭自动配置。'}切换失败会自动保持原数据源，并提示具体原因。</div>
          <div className="notice">
            <strong>本机系统（推荐）：</strong>零依赖，开箱即用真实数据 —— CPU 占用与频率、内存占用来自操作系统，AMD 显卡的占用与核心/显存频率来自 ADL 驱动接口。温度由下方内置传感器组件叠加补齐；其余读不到的指标（如帧率）会显示 <code>--</code>，不会用假数据填充。
          </div>
          <div className="notice">
            <strong>NVIDIA NVML：</strong>读取 NVIDIA 驱动的真实 GPU 温度 / 占用 / 功耗 / 频率 / 风扇；CPU 占用、频率与内存同样来自操作系统计数器，全部为真实值。无需管理员权限，只读安全。
          </div>
          <div className="notice">
            <strong>LibreHardwareMonitor（LHM）：</strong>读取 CPU/GPU 传感器的真实温度、功耗与风扇转速。组件已内置在安装包里（见下方「温度传感器」），点一次「启用」即自动部署；若你自己装过 LHM，也可以直接用它 —— 需要以管理员身份运行并在 Options 中开启 WMI 支持。两项都具备时连接才会成功，失败原因会写在提示里。
          </div>
          <label className="switch-row">
            <span>仅校验模式（参数校验后保存，不写硬件；不影响监控数据）</span>
            <input type="checkbox" checked={draft.general.demoMode} onChange={(e) => setGeneral({ demoMode: e.target.checked })} />
          </label>
        </section>

        <section className="card">
          <h3>温度传感器（内置组件）</h3>
          <div className="sensor-row">
            <span className={`sensor-badge ${sensors.state.status}`}>{sensorStatusLabel(sensors.state.status)}</span>
            <span className="sensor-detail">{sensors.state.message}</span>
          </div>
          <div className="notice">
            温度、风扇、功耗这类指标必须走内核驱动才能读到，CorePulse 内置了
            <strong> LibreHardwareMonitor 0.9.4 </strong>
            （官方在 0.9.5 移除了 WMI 接口）。点「启用」后它会自动装到用户目录、
            注册开机自启计划任务并以管理员身份常驻，<strong>只弹一次</strong>授权窗口，之后静默运行。
            监控只读取传感器数值，<strong>不会</strong>用它写入任何硬件设置。CPU 温度需要内核驱动，若 Windows 拦截了该驱动（驱动黑名单 / 内存完整性 / 安全软件），会改用 <strong>ACPI 热区</strong>给一个真实但较粗的温度，并在上方卡片注明。
          </div>
          <div className="auto-actions">
            <button className="btn btn-primary" disabled={sensors.busy} onClick={() => void sensors.install()}>
              {sensors.busy
                ? '部署中…'
                : sensors.state.status === 'needs-admin'
                  ? '启用并授权管理员'
                  : sensors.state.status === 'ready' || sensors.state.status === 'installed'
                    ? '重新部署'
                    : '启用温度传感器'}
            </button>
            {(sensors.state.status === 'ready' || sensors.state.status === 'installed') && (
              <button className="btn" disabled={sensors.busy} onClick={() => void sensors.uninstall()}>卸载</button>
            )}
            {sensors.state.status === 'ready' && (
              <span className="muted">
                {sensors.state.message.includes('没有暴露温度通道')
                  ? '本机没有温度通道，温度类指标只能显示 --'
                  : '温度 / 风扇 / 功耗已叠加到当前数据源，可作为面板指标'}
              </span>
            )}
          </div>
        </section>

        <section className="card">
          <h3>硬件调校后端</h3>
          {probing && <div className="hint">正在探测后端…</div>}
          <div className="backend-list">
            {backends.map((be) => (
              <div className="backend-item" key={be.id}>
                <div>
                  <div className="be-name">{be.name}</div>
                  <div className="be-detail">{be.reason}</div>
                  <div className="be-caps">
                    <span className="be-cap">监控 {capLabel(be.capabilities.monitorGpu)}</span>
                    <span className="be-cap">风扇 {capLabel(be.capabilities.setFan)}</span>
                    <span className="be-cap">功耗墙 {capLabel(be.capabilities.setPowerLimit)}</span>
                  </div>
                </div>
                <span className={`backend-badge ${be.available ? 'on' : 'off'}`}>{be.available ? '● 可用' : '○ 不可用'}</span>
              </div>
            ))}
          </div>
          <label className="field" style={{ marginTop: 12 }}>
            <span>调校模式</span>
            <select value={draft.tuning.mode} onChange={(e) => setTuning({ mode: e.target.value as AppConfig['tuning']['mode'] })}>
              <option value="dry-run">仅校验（参数校验后保存，不写硬件）</option>
              <option value="hardware">硬件模式（写入驱动层，需确认）</option>
            </select>
          </label>
          <label className="field">
            <span>硬件写入后端</span>
            <select value={draft.tuning.backend} disabled={!nvml?.available}
              onChange={(e) => setTuning({ backend: e.target.value as AppConfig['tuning']['backend'] })}>
              <option value="none">无</option>
              <option value="nvml" disabled={!nvml?.available}>NVIDIA NVML{nvml?.available ? '' : '（不可用）'}</option>
            </select>
          </label>
          <label className="switch-row">
            <span>每次写入前二次确认风险</span>
            <input type="checkbox" checked={draft.tuning.requireConfirmation} onChange={(e) => setTuning({ requireConfirmation: e.target.checked })} />
          </label>
          <div className="notice warning">
            <strong>边界：</strong>硬件模式通过公开 NVML API 写入驱动层设置（风扇 / 功耗墙 / 频率偏移），<strong>不刷写固件 / VBIOS</strong>，重启后由驱动恢复默认。写入通常需要管理员权限。
          </div>
        </section>

        <section className="card">
          <h3>看门狗与温度保护</h3>
          <label className="switch-row">
            <span>启用看门狗（超温自动回滚）</span>
            <input type="checkbox" checked={draft.tuning.watchdog.enabled} onChange={(e) => setWatchdog({ enabled: e.target.checked })} />
          </label>
          <label className="field"><span>回滚温度阈值（°C）</span><input type="number" min={50} max={110} value={draft.tuning.watchdog.rollbackTempC} onChange={(e) => setWatchdog({ rollbackTempC: Number(e.target.value) })} /></label>
          <label className="field"><span>检查间隔（ms）</span><input type="number" min={500} max={10000} step={100} value={draft.tuning.watchdog.checkIntervalMs} onChange={(e) => setWatchdog({ checkIntervalMs: Number(e.target.value) })} /></label>
          <div className="hint">看门狗仅在硬件模式下运行：温度超阈值自动回滚；并按当前温度持续刷新软件风扇曲线。</div>
        </section>

        <section className="card">
          <h3>游戏内覆盖层</h3>
          <label className="switch-row">
            <span>启用覆盖层</span>
            <input type="checkbox" checked={draft.overlay.enabled} onChange={(e) => setOverlay({ enabled: e.target.checked })} />
          </label>
          <label className="field">
            <span>不透明度：{Math.round(draft.overlay.opacity * 100)}%</span>
            <input type="range" min={0.3} max={1} step={0.02} value={draft.overlay.opacity}
              onChange={(e) => setOverlay({ opacity: Number(e.target.value) })} />
          </label>
          <label className="field">
            <span>缩放：{draft.overlay.scale.toFixed(2)}x</span>
            <input type="range" min={0.7} max={1.6} step={0.05} value={draft.overlay.scale}
              onChange={(e) => setOverlay({ scale: Number(e.target.value) })} />
          </label>
          <label className="switch-row">
            <span>鼠标穿透（游戏中不拦截输入）</span>
            <input type="checkbox" checked={draft.overlay.clickThrough} onChange={(e) => setOverlay({ clickThrough: e.target.checked })} />
          </label>
          <label className="field">
            <span>排列方向</span>
            <select value={draft.overlay.layout} onChange={(e) => setOverlay({ layout: e.target.value as AppConfig['overlay']['layout'] })}>
              <option value="horizontal">横向</option>
              <option value="vertical">纵向</option>
            </select>
          </label>
          <div className="field-row">
            <label className="field"><span>X 坐标</span><input type="number" value={draft.overlay.x} onChange={(e) => setOverlay({ x: Number(e.target.value) })} /></label>
            <label className="field"><span>Y 坐标</span><input type="number" value={draft.overlay.y} onChange={(e) => setOverlay({ y: Number(e.target.value) })} /></label>
          </div>
        </section>

        <section className="card">
          <h3>全局快捷键</h3>
          <div className="hotkey-row"><span>显示 / 隐藏覆盖层</span><HotkeyInput value={draft.hotkeys.toggleOverlay} onChange={(v) => setHotkey('toggleOverlay', v)} /></div>
          <div className="hotkey-row"><span>切换超频方案</span><HotkeyInput value={draft.hotkeys.cycleProfile} onChange={(v) => setHotkey('cycleProfile', v)} /></div>
          <div className="hotkey-row"><span>压力测试开关</span><HotkeyInput value={draft.hotkeys.stressMode} onChange={(v) => setHotkey('stressMode', v)} /></div>
          <div className="hotkey-row"><span>锁定 / 解锁覆盖层</span><HotkeyInput value={draft.hotkeys.lockOverlay} onChange={(v) => setHotkey('lockOverlay', v)} /></div>
          <div className="hint">点击输入框后直接按下组合键。若被其他软件占用，会在界面上提示。</div>
        </section>

        <section className="card">
          <h3>安全阈值</h3>
          <label className="field"><span>GPU 温度上限（°C）</span><input type="number" min={50} max={110} value={draft.overclock.safety.maxGpuTempC} onChange={(e) => setSafety({ maxGpuTempC: Number(e.target.value) })} /></label>
          <label className="field"><span>CPU 温度上限（°C）</span><input type="number" min={50} max={110} value={draft.overclock.safety.maxCpuTempC} onChange={(e) => setSafety({ maxCpuTempC: Number(e.target.value) })} /></label>
          <label className="field"><span>核心偏移上限（MHz）</span><input type="number" min={0} max={500} value={draft.overclock.safety.maxCoreOffsetMHz} onChange={(e) => setSafety({ maxCoreOffsetMHz: Number(e.target.value) })} /></label>
          <label className="field"><span>显存偏移上限（MHz）</span><input type="number" min={0} max={2000} value={draft.overclock.safety.maxMemOffsetMHz} onChange={(e) => setSafety({ maxMemOffsetMHz: Number(e.target.value) })} /></label>
        </section>
      </div>

      <div className="sticky-save">
        <button className="btn btn-primary" onClick={() => void onSave(draft)} disabled={saving}>{saving ? '保存中…' : '保存设置'}</button>
        <button className="btn btn-ghost" onClick={() => void onReset()}>恢复默认配置</button>
      </div>
    </div>
  )
}
