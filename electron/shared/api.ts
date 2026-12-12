import type {
  AppConfig,
  AutoConfigReport,
  BackendStatus,
  ConfigUpdateResult,
  FanCurve,
  HardwareSnapshot,
  OcProfile,
  SensorBridgeState,
  ToastMessage,
  TuningResult,
  TuningState
} from './types'

/** preload 通过 contextBridge 暴露给渲染层的唯一接口 */
export interface CorePulseApi {
  getConfig(): Promise<AppConfig>
  updateConfig(patch: unknown): Promise<ConfigUpdateResult>
  resetConfig(): Promise<AppConfig>
  getSnapshot(): Promise<HardwareSnapshot>
  getHistory(): Promise<HardwareSnapshot[]>
  onMetrics(callback: (snapshot: HardwareSnapshot) => void): () => void
  onConfigChanged(callback: (config: AppConfig) => void): () => void
  onToast(callback: (message: ToastMessage) => void): () => void
  onTuningState(callback: (state: TuningState) => void): () => void
  toggleOverlay(): Promise<boolean>
  moveOverlay(dx: number, dy: number): Promise<void>
  setStress(enabled: boolean): Promise<boolean>
  /** confirmed：用户已阅读并确认硬件写入风险。硬件模式下首次调用会返回 confirm-required */
  applyFanCurve(curve: FanCurve, confirmed?: boolean): Promise<TuningResult>
  applyProfile(id: string, confirmed?: boolean): Promise<TuningResult>
  nextProfile(): Promise<OcProfile | null>
  probeBackends(): Promise<BackendStatus[]>
  rollbackTuning(): Promise<TuningResult>
  switchDataSource(id: string): Promise<{ ok: boolean; source: string; message: string }>
  /** 最近一次硬件自动识别与自动配置的结果（尚未识别时为 null） */
  getSystemProfile(): Promise<AutoConfigReport | null>
  /** 立即重新识别本机硬件并应用自动配置 */
  runAutoConfig(): Promise<AutoConfigReport>
  onAutoProfile(callback: (report: AutoConfigReport) => void): () => void
  /** 温度传感器组件状态 */
  getSensorState(): Promise<SensorBridgeState>
  /** 安装并启用内置的温度传感器组件（会弹一次管理员授权） */
  installSensors(): Promise<SensorBridgeState>
  uninstallSensors(): Promise<SensorBridgeState>
  onSensorState(callback: (state: SensorBridgeState) => void): () => void
  minimize(): void
  close(): void
}

declare global {
  interface Window {
    api: CorePulseApi
  }
}
