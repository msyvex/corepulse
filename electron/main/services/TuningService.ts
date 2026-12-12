import type {
  AppConfig,
  BackendStatus,
  FanCurve,
  OcProfile,
  ToastLevel,
  TuningResult,
  TuningState
} from '../../shared/types'
import { nvml } from '../hardware/native/NvmlBindings'
import { DryRunBackend } from '../tuning/DryRunBackend'
import { NvmlBackend } from '../tuning/NvmlBackend'
import type { TuningBackend } from '../tuning/TuningBackend'
import { WatchdogService } from '../tuning/WatchdogService'
import { logger } from '../utils/logger'
import type { ConfigService } from './ConfigService'
import type { HardwareService } from './HardwareService'

type StateListener = (state: TuningState) => void

/**
 * 调校服务：参数校验、安全阈值、风险确认、后端选择与应用结果反馈。
 * - dry-run：仅校验 + 保存 + 模拟应用。
 * - hardware：需真实后端可用 + 用户二次确认，写入驱动层（不触碰固件）。
 */
export class TuningService {
  private readonly listeners = new Set<StateListener>()
  private readonly dryRun = new DryRunBackend()
  private readonly nvmlBackend = new NvmlBackend()
  private watchdog: WatchdogService
  private state: TuningState = {
    fan: { enabled: false, appliedAt: null, mode: 'dry-run' },
    overclock: { activeProfileId: 'stock', appliedAt: null, mode: 'dry-run' }
  }

  constructor(
    private readonly config: ConfigService,
    private readonly hardware: HardwareService,
    private readonly notify: (level: ToastLevel, title: string, detail?: string) => void,
    /** 由自动识别提供的硬件档案：用于把「DLL 加载失败」翻译成「本机是 A 卡」这类可读结论 */
    private readonly getProfile: () => import('../../shared/types').SystemProfile | null = () => null
  ) {
    this.state.overclock.activeProfileId = config.get().overclock.activeProfileId
    this.state.fan.enabled = config.get().fan.enabled

    this.watchdog = new WatchdogService(
      config,
      hardware,
      this.nvmlBackend,
      () => this.resetStateToDefault(),
      notify
    )
    this.watchdog.sync()
  }

  /** 配置变更后由主进程调用，同步看门狗运行状态 */
  syncWatchdog(): void {
    this.watchdog.sync()
    this.emit()
  }

  getState(): TuningState {
    return this.state
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    this.listeners.forEach((listener) => listener(this.state))
  }

  /** 探测所有调校后端的能力与可用性 */
  probeBackends(): BackendStatus[] {
    const status = nvml.status()
    const profile = this.getProfile()
    if (!profile) return [status]

    // 本机没有 NVIDIA 显卡时，NVML 的「DLL 加载失败」对用户毫无意义，替换成可读结论
    const gpuName = profile.gpu.name || '未检测到 NVIDIA 显卡'
    if (profile.gpu.vendor !== 'nvidia') {
      return [{
        ...status,
        available: false,
        reason: `本机显卡为 ${gpuName}，不适用 NVIDIA NVML；调校后端保持关闭，监控仍为真实数据`
      }]
    }
    if (status.available) {
      return [{ ...status, reason: `驱动已就绪：${gpuName}` }]
    }
    return [{ ...status, reason: `NVML 不可用（${status.reason}）。请更新 NVIDIA 驱动后重试` }]
  }

  /** 应用前选择后端；返回 null 表示被拦截（已发送通知） */
  private resolveBackend(): TuningBackend | null {
    const t = this.config.get().tuning
    if (t.mode === 'dry-run' || this.config.get().general.demoMode) return this.dryRun

    if (t.backend === 'nvml') {
      if (!nvml.init()) {
        const detail = `NVML 后端不可用：${nvml.status().reason}。请确认已安装 NVIDIA 驱动并以管理员身份运行。`
        this.notify('error', '硬件后端不可用', detail)
        return null
      }
      return this.nvmlBackend
    }

    this.notify('error', '未选择硬件后端', '硬件模式需要选择调校后端（当前仅支持 nvml）。')
    return null
  }

  /**
   * 当前为何跳过硬件写入：把配置状态翻译成一句人话。
   * 提示里绝不能只说「演示模式」—— 会被理解成监控数据也是假的。
   */
  private dryRunNote(): string {
    const cfg = this.config.get()
    if (cfg.general.demoMode) return '「仅校验模式」开关已开启，参数只校验不写入'
    const profile = this.getProfile()
    if (profile && profile.gpu.vendor !== 'nvidia') {
      return `${profile.gpu.name || '本机显卡'} 未提供可写入的调校接口（NVIDIA NVML 不适用），参数只校验不写入`
    }
    if (cfg.tuning.backend === 'none') return '未选择硬件写入后端，参数只校验不写入'
    return '调校模式为「仅校验」，参数只校验不写入'
  }

  /** 硬件写入前的安全确认闸门 */
  private needsConfirmation(backend: TuningBackend, confirmed: boolean): boolean {
    const t = this.config.get().tuning
    if (backend.id === 'dry-run' || !t.requireConfirmation) return false
    if (confirmed) return false
    this.notify('warning', '需要确认硬件写入风险', '再次点击「确认写入」以应用。此操作将直接修改驱动层设置，你可随时回滚。')
    return true
  }

  applyFanCurve(curve: FanCurve, confirmed = false): TuningResult {
    const error = this.validateFanCurve(curve)
    if (error) {
      this.notify('error', '风扇曲线参数无效', error)
      return { ok: false, message: error, code: 'blocked' }
    }

    const backend = this.resolveBackend()
    if (!backend) return { ok: false, message: '后端不可用', code: 'unsupported' }
    if (this.needsConfirmation(backend, confirmed)) {
      return { ok: false, message: '需要确认写入风险', code: 'confirm-required' }
    }

    const tempError = this.checkTemperature()
    if (tempError) {
      this.notify('error', '温度保护拦截', tempError)
      return { ok: false, message: tempError, code: 'blocked' }
    }

    try {
      backend.applyFanCurve(curve)
      this.config.update({ fan: curve })
      this.state.fan = { enabled: curve.enabled, appliedAt: Date.now(), mode: backend.id === 'nvml' ? 'hardware' : 'dry-run' }
      this.emit()
      this.watchdog.sync()
      const hardware = backend.id === 'nvml'
      const message = curve.enabled
        ? hardware ? '风扇曲线已写入驱动（硬件模式）' : '风扇曲线已保存（仅校验）'
        : '风扇曲线已停用（恢复自动）'
      this.notify(
        'success',
        message,
        hardware
          ? '已写入驱动层设置，可通过「回滚」恢复默认。'
          : `${this.dryRunNote()}；采样与仪表盘用的仍是真实读数。`
      )
      logger.info('风扇曲线:', JSON.stringify(curve.points))
      return { ok: true, message, code: 'ok' }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.notify('error', '风扇曲线应用失败', detail)
      return { ok: false, message: '应用失败', detail, code: 'blocked' }
    }
  }

  applyProfile(profileId: string, confirmed = false): TuningResult {
    const profiles = this.config.get().overclock.profiles
    const profile = profiles.find((p) => p.id === profileId)
    if (!profile) {
      const message = `未找到超频方案「${profileId}」`
      this.notify('error', '方案不存在', message)
      return { ok: false, message, code: 'blocked' }
    }

    const error = this.validateProfile(profile)
    if (error) {
      this.notify('error', '超频参数被安全策略拦截', error)
      return { ok: false, message: error, code: 'blocked' }
    }

    const backend = this.resolveBackend()
    if (!backend) return { ok: false, message: '后端不可用', code: 'unsupported' }
    if (this.needsConfirmation(backend, confirmed)) {
      return { ok: false, message: '需要确认写入风险', code: 'confirm-required' }
    }

    try {
      backend.applyProfile(profile)
      this.config.update({ overclock: { activeProfileId: profileId } })
      this.state.overclock = {
        activeProfileId: profileId,
        appliedAt: Date.now(),
        mode: backend.id === 'nvml' ? 'hardware' : 'dry-run'
      }
      this.emit()
      this.watchdog.sync()
      const hardware = backend.id === 'nvml'
      this.notify(
        'success',
        `已切换方案「${profile.name}」· ${hardware ? '硬件写入' : '仅校验'}`,
        hardware
          ? '已写入驱动层设置，可通过「回滚」恢复默认。'
          : `${this.dryRunNote()}；参数已校验通过并保存，采样与仪表盘用的仍是真实读数。`
      )
      logger.info('超频方案:', profile.name, JSON.stringify(profile))
      return { ok: true, message: `已切换方案「${profile.name}」`, code: 'ok' }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.notify('error', '超频方案应用失败', detail)
      return { ok: false, message: '应用失败', detail, code: 'blocked' }
    }
  }

  cycleProfile(): OcProfile | null {
    const { profiles, activeProfileId } = this.config.get().overclock
    if (!profiles.length) return null
    const index = profiles.findIndex((p) => p.id === activeProfileId)
    const next = profiles[(index + 1) % profiles.length]
    this.applyProfile(next.id)
    return next
  }

  /** 手动回滚所有硬件写入 */
  rollback(): TuningResult {
    const t = this.config.get().tuning
    if (t.mode !== 'hardware' || t.backend !== 'nvml') {
      return { ok: true, message: '当前非硬件模式，无需回滚', code: 'ok' }
    }
    try {
      this.nvmlBackend.rollback()
      this.watchdog.stop()
      this.resetStateToDefault()
      this.config.update({ fan: { ...this.config.get().fan, enabled: false } })
      this.notify('success', '已回滚到安全状态', '风扇恢复自动、频率偏移已清除、功耗墙已恢复默认值。')
      return { ok: true, message: '已回滚到安全状态', code: 'ok' }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.notify('error', '回滚失败', detail)
      return { ok: false, message: '回滚失败', detail, code: 'blocked' }
    }
  }

  /** 关闭时释放看门狗与 NVML 资源 */
  shutdown(): void {
    this.watchdog.stop()
    nvml.shutdown()
  }

  private resetStateToDefault(): void {
    this.state.fan = { enabled: false, appliedAt: null, mode: this.state.fan.mode }
    this.state.overclock = {
      activeProfileId: 'stock',
      appliedAt: null,
      mode: this.state.overclock.mode
    }
    this.emit()
  }

  private checkTemperature(): string | null {
    const safety = this.config.get().overclock.safety
    const snap = this.hardware.snapshot().values
    if ((snap.gpuTemp ?? 0) > safety.maxGpuTempC) {
      return `当前显卡温度 ${snap.gpuTemp}°C 超过安全阈值 ${safety.maxGpuTempC}°C，已阻止写入`
    }
    if ((snap.cpuTemp ?? 0) > safety.maxCpuTempC) {
      return `当前处理器温度 ${snap.cpuTemp}°C 超过安全阈值 ${safety.maxCpuTempC}°C，已阻止写入`
    }
    return null
  }

  private validateFanCurve(curve: FanCurve): string | null {
    const points = curve.points ?? []
    if (points.length < 2 || points.length > 10) return '风扇曲线需要 2 到 10 个控制点'
    for (let i = 0; i < points.length; i++) {
      const p = points[i]
      if (!Number.isFinite(p.temp) || p.temp < 20 || p.temp > 110) return `温度点 ${i + 1} 需在 20–110°C 之间`
      if (!Number.isFinite(p.pct) || p.pct < 0 || p.pct > 100) return `转速点 ${i + 1} 需在 0–100% 之间`
      if (i > 0 && p.temp <= points[i - 1].temp) return '温度点必须严格递增'
    }
    return null
  }

  private validateProfile(profile: OcProfile): string | null {
    const safety = this.config.get().overclock.safety
    if (Math.abs(profile.gpuCoreOffsetMHz) > safety.maxCoreOffsetMHz) {
      return `核心偏移超出安全上限 ±${safety.maxCoreOffsetMHz} MHz`
    }
    if (Math.abs(profile.gpuMemOffsetMHz) > safety.maxMemOffsetMHz) {
      return `显存偏移超出安全上限 ±${safety.maxMemOffsetMHz} MHz`
    }
    if (profile.powerLimitPct < 80 || profile.powerLimitPct > 120) return '功耗墙需在 80%–120% 之间'
    if (profile.cpuRatio < -10 || profile.cpuRatio > 20) return 'CPU 倍率偏移超出允许范围'
    return this.checkTemperature()
  }
}
