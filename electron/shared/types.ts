/** 主进程与渲染进程共享的数据契约 */

export type MetricKey =
  | 'fps' | 'frameTime'
  | 'cpuTemp' | 'cpuLoad' | 'cpuPower' | 'cpuClock'
  | 'gpuTemp' | 'gpuLoad' | 'gpuPower' | 'gpuClock' | 'gpuFan' | 'gpuVram'
  | 'ramUsed'

export type MetricGroup = 'performance' | 'cpu' | 'gpu' | 'memory'

export interface MetricMeta {
  key: MetricKey
  label: string
  short: string
  unit: string
  group: MetricGroup
  min: number
  max: number
  warn: number
  critical: number
  precision: number
}

export const METRICS: Record<MetricKey, MetricMeta> = {
  fps:       { key: 'fps',       label: '帧率',       short: 'FPS',      unit: 'FPS',   group: 'performance', min: 0,   max: 240,  warn: 45,  critical: 30, precision: 0 },
  frameTime: { key: 'frameTime', label: '帧生成时间', short: 'FRAME',    unit: 'ms',    group: 'performance', min: 0,   max: 60,   warn: 22,  critical: 34, precision: 1 },
  cpuTemp:   { key: 'cpuTemp',   label: '处理器温度', short: 'CPU TEMP', unit: '°C',    group: 'cpu',         min: 20,  max: 110,  warn: 80,  critical: 95, precision: 0 },
  cpuLoad:   { key: 'cpuLoad',   label: '处理器占用', short: 'CPU LOAD', unit: '%',     group: 'cpu',         min: 0,   max: 100,  warn: 85,  critical: 95, precision: 0 },
  cpuPower:  { key: 'cpuPower',  label: '处理器功耗', short: 'CPU PWR',  unit: 'W',     group: 'cpu',         min: 0,   max: 250,  warn: 150, critical: 200, precision: 0 },
  cpuClock:  { key: 'cpuClock',  label: '处理器频率', short: 'CPU CLK',  unit: 'GHz',   group: 'cpu',         min: 0,   max: 6,    warn: 5,   critical: 6,  precision: 2 },
  gpuTemp:   { key: 'gpuTemp',   label: '显卡温度',   short: 'GPU TEMP', unit: '°C',    group: 'gpu',         min: 20,  max: 110,  warn: 78,  critical: 88, precision: 0 },
  gpuLoad:   { key: 'gpuLoad',   label: '显卡占用',   short: 'GPU LOAD', unit: '%',     group: 'gpu',         min: 0,   max: 100,  warn: 90,  critical: 98, precision: 0 },
  gpuPower:  { key: 'gpuPower',  label: '显卡功耗',   short: 'GPU PWR',  unit: 'W',     group: 'gpu',         min: 0,   max: 450,  warn: 300, critical: 400, precision: 0 },
  gpuClock:  { key: 'gpuClock',  label: '显卡频率',   short: 'GPU CLK',  unit: 'MHz',   group: 'gpu',         min: 0,   max: 3000, warn: 2100, critical: 2600, precision: 0 },
  gpuFan:    { key: 'gpuFan',    label: '显卡风扇',   short: 'GPU FAN',  unit: '%',     group: 'gpu',         min: 0,   max: 100,  warn: 80,  critical: 95, precision: 0 },
  gpuVram:   { key: 'gpuVram',   label: '显存占用',   short: 'VRAM',     unit: '%',     group: 'gpu',         min: 0,   max: 100,  warn: 85,  critical: 95, precision: 0 },
  ramUsed:   { key: 'ramUsed',   label: '内存占用',   short: 'RAM',      unit: 'GB',    group: 'memory',      min: 0,   max: 64,   warn: 24,  critical: 30, precision: 1 }
}

export const METRIC_KEYS = Object.keys(METRICS) as MetricKey[]

/** 一次硬件采样。values 允许缺字段：读不到的指标不伪造，界面显示 -- */
export interface HardwareSnapshot {
  t: number
  source: string
  stress?: boolean
  values: Partial<Record<MetricKey, number>>
  /** 温度类指标是否来自内置传感器组件（LibreHardwareMonitor WMI） */
  sensorsFrom?: 'lhm' | 'acpi'
}

export type PanelStyle = 'number' | 'bar' | 'gauge' | 'spark'

export interface DashboardPanel {
  id: string
  metric: MetricKey
  title: string
  style: PanelStyle
  span: 1 | 2
}

export interface FanPoint { temp: number; pct: number }
export interface FanCurve { enabled: boolean; points: FanPoint[] }

export interface OcProfile {
  id: string
  name: string
  gpuCoreOffsetMHz: number
  gpuMemOffsetMHz: number
  cpuRatio: number
  powerLimitPct: number
}

export interface SafetyLimits {
  maxGpuTempC: number
  maxCpuTempC: number
  maxCoreOffsetMHz: number
  maxMemOffsetMHz: number
}

export interface AppConfig {
  version: number
  general: {
    language: 'zh-CN' | 'en-US'
    startMinimized: boolean
    /** 随 Windows 登录自动启动（开机自启后主窗口隐藏到托盘） */
    autoLaunch: boolean
    /** 关闭/最小化主窗口时隐藏到托盘，而不是退出应用 */
    minimizeToTray: boolean
    /** 是否显示信息提示浮窗（Toast）；关闭后提示只写入日志 */
    showNotifications: boolean
    pollIntervalMs: number
    dataSource: DataSourceId
    demoMode: boolean
    historySize: number
    /** 配置结构版本，用于升级时的自动迁移（v2 起默认真实数据源） */
    configVersion: number
    /** 每次启动自动识别本机硬件并自动配置（数据源 / 阈值 / 面板 / 风扇曲线） */
    autoConfigure: boolean
    /** 用户在设置页手动指定过数据源：自动配置不再改动 dataSource，其余项照常自动 */
    dataSourcePinned: boolean
    /** 上次自动配置时的硬件指纹（CPU+GPU+内存+系统），指纹变化即重新配置 */
    autoConfigFingerprint: string
    /** 上次自动配置时间戳 */
    autoConfigAppliedAt: number
    /** 上次自动配置实测可读的指标签名，用于仅在能力变化时重排面板 */
    autoMetricsKey: string
  }
  tuning: TuningConfig
  dashboard: { panels: DashboardPanel[] }
  overlay: {
    enabled: boolean
    visible: boolean
    x: number
    y: number
    opacity: number
    scale: number
    clickThrough: boolean
    layout: 'horizontal' | 'vertical'
    metrics: MetricKey[]
  }
  hotkeys: {
    toggleOverlay: string
    cycleProfile: string
    stressMode: string
    lockOverlay: string
  }
  fan: FanCurve
  overclock: {
    profiles: OcProfile[]
    activeProfileId: string
    safety: SafetyLimits
  }
}

export type ToastLevel = 'info' | 'success' | 'warning' | 'error'

export interface ToastMessage {
  id: string
  level: ToastLevel
  title: string
  detail?: string
  at: number
}

export interface TuningState {
  fan: { enabled: boolean; appliedAt: number | null; mode: 'dry-run' | 'hardware' }
  overclock: { activeProfileId: string; appliedAt: number | null; mode: 'dry-run' | 'hardware' }
}

export interface TuningResult {
  ok: boolean
  message: string
  detail?: string
  /** 需要用户二次确认风险时返回 'confirm-required' */
  code?: 'ok' | 'confirm-required' | 'blocked' | 'unsupported'
}

/** 数据源标识。simulated 为演示；nvml/lhm 为真实数据源 */
export type DataSourceId = 'native' | 'simulated' | 'wmi' | 'lhm' | 'nvml'

/** 硬件调校后端能力（用于 UI 展示与写入前判断） */
export interface BackendCapabilities {
  monitorGpu: boolean
  setFan: boolean
  setPowerLimit: boolean
  setCoreOffset: boolean
  setMemOffset: boolean
}

/** 后端状态探测结果 */
export interface BackendStatus {
  id: string
  name: string
  available: boolean
  reason: string
  capabilities: BackendCapabilities
  details?: string
}

/** 硬件调校配置 */
export interface TuningConfig {
  /** dry-run：仅校验+保存；hardware：写入驱动（需后端支持 + 二次确认） */
  mode: 'dry-run' | 'hardware'
  /** 硬件写入后端。none 表示不启用 */
  backend: 'none' | 'nvml'
  /** 硬件写入前必须二次确认风险 */
  requireConfirmation: boolean
  watchdog: {
    enabled: boolean
    /** 温度超过该值时自动回滚到安全状态 */
    rollbackTempC: number
    checkIntervalMs: number
  }
}

export interface ConfigUpdateResult {
  ok: boolean
  config: AppConfig
  error?: string
}

/** GPU 档位：决定安全阈值与风扇曲线的自动取值 */
export type GpuTier = 'entry' | 'mainstream' | 'high' | 'flagship' | 'unknown'

/** 本机硬件自动识别结果 */
export interface SystemProfile {
  /** CPU + GPU + 内存 + 系统版本 的稳定指纹，硬件变化即变化 */
  fingerprint: string
  detectedAt: number
  cpu: {
    name: string
    vendor: 'amd' | 'intel' | 'other'
    cores: number
    threads: number
    /** 标称最大频率（GHz），读不到为 0 */
    maxClockGHz: number
    /** 低功耗移动平台（U/H/P 后缀），影响采样间隔与默认阈值 */
    mobile: boolean
  }
  gpu: {
    name: string
    vendor: 'nvidia' | 'amd' | 'intel' | 'other'
    /** 核显（Intel UHD/Iris、AMD Radeon Graphics 等） */
    integrated: boolean
    /** 显存（GB），未知为 0 */
    vramGB: number
    tier: GpuTier
    driverVersion: string
  }
  ramGB: number
  displays: number
  os: string
  /** 后端探测结果（真实可用性，不是猜测） */
  backends: { id: string; name: string; available: boolean; reason: string }[]
  /** 自动配置选择的数据源 */
  recommendedSource: DataSourceId
  /** 选择该数据源的一句话依据 */
  reason: string
  /** 实测能读到的指标（真实采样，非模拟） */
  readableMetrics: MetricKey[]
  /** 读不到的关键指标 + 解锁建议 */
  hints: string[]
}

/** 一条自动配置变更（用于界面展示「本次自动改了什么」） */
export interface AutoConfigChange {
  label: string
  from: string
  to: string
}

export interface AutoConfigReport {
  ok: boolean
  message: string
  profile: SystemProfile
  changes: AutoConfigChange[]
  appliedAt: number
}

/** 温度传感器组件（内置 LibreHardwareMonitor）的状态 */
export interface SensorBridgeState {
  status: 'not-installed' | 'installing' | 'installed' | 'ready' | 'declined' | 'needs-admin' | 'failed'
  message: string
  updatedAt: number
}
