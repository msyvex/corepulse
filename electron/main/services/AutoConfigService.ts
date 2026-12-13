import type {
  AppConfig,
  AutoConfigChange,
  AutoConfigReport,
  DashboardPanel,
  DataSourceId,
  FanCurve,
  MetricKey,
  PanelStyle,
  SensorBridgeState,
  SystemProfile
} from '../../shared/types'
import { METRICS } from '../../shared/types'
import { detectSystemProfile } from '../hardware/SystemProfiler'
import { getDiagnosis } from '../hardware/SensorDiagnosis'
import { logger } from '../utils/logger'
import type { ConfigService } from './ConfigService'
import type { HardwareService } from './HardwareService'

/**
 * 自动识别 + 自动配置。
 *
 * 每次启动都会：
 *   1. 识别本机 CPU / 显卡 / 内存 / 显示器 / 可用驱动后端（只读，零安装）；
 *   2. 选一个真正能读到数据的数据源（实测采样验证，失败则逐级回退）；
 *   3. 按显卡档位自动设定安全阈值、看门狗阈值、风扇曲线与采样间隔；
 *   4. 把仪表盘面板与覆盖层收敛到「实测读得到」的指标，读不到的显示 -- 而不是假值。
 *
 * 设计约束：
 * - 硬件指纹不变时不会覆盖用户手动调过的阈值 / 风扇曲线 / 面板布局，只做必要修正。
 * - 用户手动指定过数据源（dataSourcePinned）后，自动配置不再改动数据源。
 * - 永远不会自动把调校模式切到 hardware：写入驱动必须由用户显式确认。
 */
export class AutoConfigService {
  private report: AutoConfigReport | null = null
  private running: Promise<AutoConfigReport> | null = null

  constructor(
    private readonly config: ConfigService,
    private readonly hardware: HardwareService,
    private readonly notify: (title: string, detail: string) => void,
    /** 内置温度组件的当前状态：只用于把提示语写准，不参与决策 */
    private readonly sensorState: () => SensorBridgeState | null = () => null
  ) {}

  getLastReport(): AutoConfigReport | null {
    return this.report
  }

  /** 最近一次识别到的硬件档案（用于界面展示，无需等待重新识别） */
  getProfile(): SystemProfile | null {
    return this.report?.profile ?? null
  }

  /**
   * 执行识别与自动配置。
   * @param force true 表示用户手动点「重新识别」：忽略「自动配置已关闭」与冷却时间
   */
  async run(force = false): Promise<AutoConfigReport> {
    if (this.running) return this.running
    this.running = this.execute(force).finally(() => {
      this.running = null
    })
    return this.running
  }

  private async execute(force: boolean): Promise<AutoConfigReport> {
    const before = this.config.get()

    let profile = await detectSystemProfile()

    // 数据源：跟随推荐，但实测验证；用户手动指定过则尊重用户选择
    const pinned = before.general.dataSourcePinned
    let target: DataSourceId = pinned ? before.general.dataSource : profile.recommendedSource
    let readable = await this.hardware.probeMetrics(target)

    if (readable.length === 0 && target !== 'native') {
      logger.warn(`数据源「${target}」实测读不到任何指标，回退到本机系统数据源`)
      const native = await this.hardware.probeMetrics('native')
      if (native.length > 0) {
        target = 'native'
        readable = native
        profile.reason = `原定数据源读不到数据，已回退到本机系统数据源（${profile.reason}）`
      }
    }

    // 绝不降级：只有「推荐源能读到本机系统读不到的指标、且一项不少」时才切过去。
    // 理由：温度已由传感器叠加层补到任何数据源之上，切走本机系统通常只会丢掉 ADL 的 GPU 占用/频率。
    if (!pinned && target !== 'native' && readable.length > 0) {
      const native = await this.hardware.probeMetrics('native')
      if (native.length > 0) {
        const gained = readable.filter((key) => !native.includes(key))
        const lost = native.filter((key) => !readable.includes(key))
        if (gained.length === 0 || lost.length > 0) {
          const lostText = lost.length ? `，会丢掉 ${lost.join('、')}` : ''
          logger.warn(
            `数据源「${target}」实测 ${readable.length} 项${lostText}，本机系统能读 ${native.length} 项，已保留本机系统数据源`
          )
          profile.reason = `「${target}」实测 ${readable.length} 项${lostText}，本机系统数据源能读 ${native.length} 项，已保留本机系统（${profile.reason}）`
          target = 'native'
          readable = native
        }
      }
    }

    if (readable.length === 0) {
      // 系统计数器都读不到属于极端情况（如被安全软件拦截），此时只能给出演示源
      target = 'simulated'
      readable = await this.hardware.probeMetrics('simulated')
      profile.reason = '本机所有真实数据源均不可用，已临时启用模拟数据源（非真实读数）；请检查系统权限或安全软件限制，恢复后点「立即重新识别」即可切回真实数据。'
    }

    profile.recommendedSource = target
    profile.readableMetrics = readable
    profile.hints = buildHints(profile, readable, this.sensorState())

    if (!force && !before.general.autoConfigure) {
      this.report = {
        ok: true,
        message: '自动配置已关闭，仅完成硬件识别',
        profile,
        changes: [],
        appliedAt: Date.now()
      }
      return this.report
    }

    const { patch, changes } = buildPatch(before, profile, readable, pinned)
    const hasPatch = Object.keys(patch).length > 0

    if (hasPatch) {
      try {
        this.config.update(patch)
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        this.notify('自动配置写入失败', detail)
        this.report = {
          ok: false,
          message: `配置写入失败：${detail}`,
          profile,
          changes: [],
          appliedAt: Date.now()
        }
        return this.report
      }
    }

    const message = changes.length
      ? `已按本机硬件自动配置 ${changes.length} 项（数据源 ${target}，实测 ${readable.length} 项指标可读）`
      : `硬件未变化，沿用现有配置（数据源 ${target}，实测 ${readable.length} 项指标可读）`

    logger.info(`自动配置完成：${message}`)
    this.report = { ok: true, message, profile, changes, appliedAt: Date.now() }
    return this.report
  }
}

/** 面板样式与宽度：让自动生成的面板一眼能用 */
const PANEL_STYLE: Record<MetricKey, { style: PanelStyle; span: 1 | 2 }> = {
  fps: { style: 'number', span: 2 },
  frameTime: { style: 'bar', span: 2 },
  cpuTemp: { style: 'gauge', span: 1 },
  cpuLoad: { style: 'spark', span: 1 },
  cpuPower: { style: 'bar', span: 1 },
  cpuClock: { style: 'number', span: 1 },
  gpuTemp: { style: 'gauge', span: 1 },
  gpuLoad: { style: 'spark', span: 1 },
  gpuPower: { style: 'bar', span: 1 },
  gpuClock: { style: 'number', span: 1 },
  gpuFan: { style: 'bar', span: 1 },
  gpuVram: { style: 'bar', span: 1 },
  ramUsed: { style: 'bar', span: 1 }
}

/** 自动补面板时的优先顺序：先看负载与温度，再看功耗频率 */
const PANEL_ORDER: MetricKey[] = [
  'gpuLoad', 'gpuTemp', 'cpuLoad', 'cpuTemp', 'gpuPower', 'gpuClock',
  'cpuClock', 'ramUsed', 'gpuVram', 'gpuFan', 'cpuPower'
]

/** 覆盖层优先展示顺序 */
const OVERLAY_ORDER: MetricKey[] = ['gpuLoad', 'gpuTemp', 'cpuLoad', 'cpuTemp', 'gpuPower', 'gpuClock', 'ramUsed']

/** 单个档位的自动取值 */
interface TierPreset {
  maxGpuTempC: number
  maxCoreOffsetMHz: number
  maxMemOffsetMHz: number
  fan: [number, number][]
}

/** 每档显卡的安全阈值与风扇曲线：档位越高，容忍温度越高、气流越足 */
const TIER_PRESET: Record<SystemProfile['gpu']['tier'], TierPreset> = {
  entry: {
    maxGpuTempC: 80,
    maxCoreOffsetMHz: 150,
    maxMemOffsetMHz: 400,
    fan: [[30, 25], [50, 36], [65, 52], [75, 68], [85, 95]]
  },
  mainstream: {
    maxGpuTempC: 83,
    maxCoreOffsetMHz: 200,
    maxMemOffsetMHz: 500,
    fan: [[30, 28], [50, 42], [65, 58], [75, 76], [85, 100]]
  },
  high: {
    maxGpuTempC: 85,
    maxCoreOffsetMHz: 250,
    maxMemOffsetMHz: 800,
    fan: [[30, 30], [50, 45], [65, 62], [75, 82], [85, 100]]
  },
  flagship: {
    maxGpuTempC: 87,
    maxCoreOffsetMHz: 300,
    maxMemOffsetMHz: 1000,
    fan: [[30, 32], [50, 48], [65, 68], [75, 85], [85, 100]]
  },
  unknown: {
    maxGpuTempC: 83,
    maxCoreOffsetMHz: 200,
    maxMemOffsetMHz: 500,
    fan: [[30, 28], [50, 42], [65, 58], [75, 76], [85, 100]]
  }
}

function presetOf(tier: SystemProfile['gpu']['tier']): TierPreset {
  return TIER_PRESET[tier] ?? TIER_PRESET.unknown
}

/** 把实测可读集合转成稳定签名，用于判断「能力是否变化」 */
function metricsKeyOf(readable: MetricKey[]): string {
  return [...readable].sort().join(',')
}

function buildHints(
  profile: SystemProfile,
  readable: MetricKey[],
  sensor: SensorBridgeState | null
): string[] {
  const set = new Set(readable)
  const hints: string[] = []
  // 传感器组件是内置的，提示语必须按它的真实状态写，不能再让用户去装第三方软件
  const diagnosis = getDiagnosis()
  const sensorNote = (): string => {
    switch (sensor?.status) {
      case 'ready':
        if (diagnosis.needsElevation) {
          return '内置温度组件在运行，但缺管理员权限，温度通道恒为 0 —— 在「设置 → 温度传感器」点「以管理员身份重启」即可读到。'
        }
        return diagnosis.cpuChannel || diagnosis.gpuChannel
          ? '内置温度组件已就绪，但这块显卡/主板没有暴露该温度通道（多数核显与部分 AMD 驱动不上报温度）。'
          : '内置温度组件已就绪，但本机没有暴露温度通道（AMD 核显/移动平台常见），温度类指标只能显示 --。'
      case 'installing':
        return '内置温度组件正在部署（首次会弹一次管理员授权），完成后温度类指标会自动补上。'
      case 'installed':
        return '内置温度组件已安装但尚未上报传感器，可能需要重启一次 CorePulse，或允许系统的驱动安装提示。'
      case 'needs-admin':
        return '内置温度组件缺少管理员权限（温度通道恒为 0）：在「设置 → 温度传感器」点「以管理员身份重启」即可，无需重启 CorePulse。'
      case 'declined':
        return '你上次取消了内置温度组件的授权，可在「设置 → 温度传感器」中重新启用。'
      case 'failed':
        return '内置温度组件部署失败，可在「设置 → 温度传感器」查看原因并重试。'
      default:
        return '温度只能由硬件传感器读取，CorePulse 会内置部署传感器组件（首次弹一次管理员授权）后自动补上。'
    }
  }
  if (!set.has('gpuTemp')) {
    hints.push(profile.gpu.vendor === 'nvidia'
      ? `GPU 温度读不到：NVML 未上报温度，请更新显卡驱动；若以普通权限运行可尝试管理员身份。${sensorNote()}`
      : `GPU 温度读不到：AMD 核显/部分驱动不通过 ADL 上报温度。${sensorNote()}`)
  }
  if (!set.has('cpuTemp')) {
    hints.push(`CPU 温度读不到：操作系统不提供该值。${sensorNote()}`)
  }
  if (!set.has('fps')) {
    hints.push('帧率需要 PresentMon 这类 ETW 采集器（尚未接入），显示 -- 属正常；其余指标均为真实读数。')
  }
  return hints
}

/** 计算配置补丁：只改需要改的项，避免每次都覆盖用户手动调整 */
function buildPatch(
  current: AppConfig,
  profile: SystemProfile,
  readable: MetricKey[],
  pinned: boolean
): { patch: Record<string, unknown>; changes: AutoConfigChange[] } {
  const patch: Record<string, unknown> = {}
  const changes: AutoConfigChange[] = []
  const general: Record<string, unknown> = {}

  // 1) 数据源
  if (!pinned && current.general.dataSource !== profile.recommendedSource) {
    general.dataSource = profile.recommendedSource
    changes.push({ label: '数据源', from: sourceLabel(current.general.dataSource), to: sourceLabel(profile.recommendedSource) })
  }

  const hardwareChanged = profile.fingerprint !== current.general.autoConfigFingerprint
  const preset = presetOf(profile.gpu.tier)

  // 2) 硬件变化时才重设阈值 / 风扇曲线 / 采样间隔，避免覆盖用户手调
  if (hardwareChanged) {
    const safety = current.overclock.safety
    if (safety.maxGpuTempC !== preset.maxGpuTempC) {
      changes.push({ label: 'GPU 温度上限', from: `${safety.maxGpuTempC}°C`, to: `${preset.maxGpuTempC}°C` })
    }
    if (safety.maxCoreOffsetMHz !== preset.maxCoreOffsetMHz) {
      changes.push({ label: '核心偏移上限', from: `${safety.maxCoreOffsetMHz}MHz`, to: `${preset.maxCoreOffsetMHz}MHz` })
    }
    if (safety.maxMemOffsetMHz !== preset.maxMemOffsetMHz) {
      changes.push({ label: '显存偏移上限', from: `${safety.maxMemOffsetMHz}MHz`, to: `${preset.maxMemOffsetMHz}MHz` })
    }

    patch.overclock = {
      safety: {
        maxGpuTempC: preset.maxGpuTempC,
        maxCpuTempC: current.overclock.safety.maxCpuTempC,
        maxCoreOffsetMHz: preset.maxCoreOffsetMHz,
        maxMemOffsetMHz: preset.maxMemOffsetMHz
      }
    }

    const nextCurve = fanCurveFor(preset)
    if (!sameCurve(current.fan, nextCurve)) {
      patch.fan = { enabled: current.fan.enabled, points: nextCurve.points }
      changes.push({ label: '风扇曲线', from: `${current.fan.points.length} 点（${describeCurve(current.fan)}）`, to: `按 ${tierLabel(profile.gpu.tier)} 档位重设` })
    }

    const watchdogTemp = Math.min(95, preset.maxGpuTempC + 3)
    if (current.tuning.watchdog.rollbackTempC !== watchdogTemp) {
      patch.tuning = {
        mode: current.tuning.mode,
        backend: current.tuning.backend,
        requireConfirmation: current.tuning.requireConfirmation,
        watchdog: {
          enabled: current.tuning.watchdog.enabled,
          rollbackTempC: watchdogTemp,
          checkIntervalMs: current.tuning.watchdog.checkIntervalMs
        }
      }
      changes.push({ label: '看门狗回滚温度', from: `${current.tuning.watchdog.rollbackTempC}°C`, to: `${watchdogTemp}°C` })
    }

    // 采样间隔：移动平台与多屏降低采样频率，减少无谓开销
    const interval = profile.cpu.mobile ? 1500 : profile.displays >= 3 ? 1200 : 1000
    if (current.general.pollIntervalMs !== interval) {
      general.pollIntervalMs = interval
      changes.push({ label: '采样间隔', from: `${current.general.pollIntervalMs}ms`, to: `${interval}ms` })
    }

    // 调校后端：只选后端，不自动打开硬件写入模式
    const backend = profile.backends.find((b) => b.id === 'nvml')?.available ? 'nvml' : 'none'
    if (current.tuning.backend !== backend) {
      patch.tuning = {
        ...(patch.tuning as Record<string, unknown> ?? {
          mode: current.tuning.mode,
          requireConfirmation: current.tuning.requireConfirmation,
          watchdog: current.tuning.watchdog
        }),
        backend
      }
      changes.push({
        label: '调校后端',
        from: current.tuning.backend === 'none' ? '无' : 'NVIDIA NVML',
        to: backend === 'none' ? '无（无可用硬件后端）' : 'NVIDIA NVML'
      })
    }
  }

  // 3) 指标能力变化时收敛面板与覆盖层，只保留读得到的
  const metricsKey = metricsKeyOf(readable)
  if (hardwareChanged || metricsKey !== current.general.autoMetricsKey) {
    const panels = buildPanels(current.dashboard.panels, readable)
    if (!samePanels(current.dashboard.panels, panels)) {
      patch.dashboard = { panels }
      changes.push({
        label: '仪表盘面板',
        from: `${current.dashboard.panels.length} 项`,
        to: `${panels.length} 项（仅保留实测可读指标）`
      })
    }

    const overlayMetrics = buildOverlayMetrics(current.overlay.metrics, readable)
    if (overlayMetrics.join(',') !== current.overlay.metrics.join(',')) {
      patch.overlay = { ...current.overlay, metrics: overlayMetrics }
      changes.push({
        label: '覆盖层显示项',
        from: `${current.overlay.metrics.length} 项`,
        to: `${overlayMetrics.length} 项`
      })
    }
  }

  general.autoConfigFingerprint = profile.fingerprint
  general.autoConfigAppliedAt = Date.now()
  general.autoMetricsKey = metricsKey
  patch.general = general

  return { patch, changes }
}

/** fps/frameTime 属于「运行时才有」的指标，不能因为当前读不到就删掉用户面板 */
const CONDITIONAL: MetricKey[] = ['fps', 'frameTime']

function buildPanels(current: DashboardPanel[], readable: MetricKey[]): DashboardPanel[] {
  const allowed = new Set<MetricKey>([...readable, ...CONDITIONAL])
  const kept = current.filter((panel) => allowed.has(panel.metric))

  const present = new Set(kept.map((panel) => panel.metric))
  const fillers = PANEL_ORDER.filter((key) => readable.includes(key) && !present.has(key))

  const next = [...kept]
  for (const metric of fillers) {
    if (next.length >= 8) break
    const { style, span } = PANEL_STYLE[metric]
    next.push({
      id: `p-${metric}-${next.length}`,
      metric,
      title: METRICS[metric].label,
      style,
      span
    })
  }

  // 极端情况：一个面板都不剩（例如模拟源被关闭且只读到内存），至少给一个真实指标
  if (next.length === 0 && readable.length > 0) {
    const metric = readable[0]
    const { style, span } = PANEL_STYLE[metric]
    next.push({ id: `p-${metric}-0`, metric, title: METRICS[metric].label, style, span })
  }
  return next
}

function buildOverlayMetrics(current: MetricKey[], readable: MetricKey[]): MetricKey[] {
  const allowed = new Set<MetricKey>([...readable, ...CONDITIONAL])
  const kept = current.filter((key) => allowed.has(key))
  if (kept.length > 0) return kept

  const preferred = OVERLAY_ORDER.filter((key) => readable.includes(key))
  const fallback = readable.filter((key) => !preferred.includes(key))
  return [...preferred, ...fallback].slice(0, 4)
}

function fanCurveFor(preset: TierPreset): FanCurve {
  return { enabled: true, points: preset.fan.map(([temp, pct]) => ({ temp, pct })) }
}

function sameCurve(a: FanCurve, b: FanCurve): boolean {
  return a.points.length === b.points.length && a.points.every((p, i) => p.temp === b.points[i].temp && p.pct === b.points[i].pct)
}

function samePanels(a: DashboardPanel[], b: DashboardPanel[]): boolean {
  return a.length === b.length && a.every((p, i) => p.metric === b[i].metric && p.style === b[i].style && p.span === b[i].span)
}

function describeCurve(curve: FanCurve): string {
  return curve.points.map((p) => `${p.temp}°/${p.pct}%`).join(' ')
}

function sourceLabel(id: DataSourceId): string {
  switch (id) {
    case 'native': return '本机系统'
    case 'nvml': return 'NVIDIA NVML'
    case 'lhm': case 'wmi': return 'LibreHardwareMonitor'
    case 'simulated': return '模拟数据源'
    default: return id
  }
}

function tierLabel(tier: SystemProfile['gpu']['tier']): string {
  switch (tier) {
    case 'entry': return '入门/核显'
    case 'mainstream': return '主流'
    case 'high': return '高性能'
    case 'flagship': return '旗舰'
    default: return '未知'
  }
}
