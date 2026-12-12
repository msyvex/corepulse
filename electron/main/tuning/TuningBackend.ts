import type { FanCurve, OcProfile } from '../../shared/types'

/**
 * 调校后端抽象。dry-run 与真实硬件后端实现同一接口，
 * 由 TuningService 按配置模式 + 能力探测择一调用。
 */
export interface TuningBackend {
  readonly id: 'dry-run' | 'nvml'
  readonly label: string

  /** 真正写入硬件（或模拟）。失败时应抛出带中文说明的错误。 */
  applyFanCurve(curve: FanCurve): void
  applyProfile(profile: OcProfile): void

  /** 恢复安全默认（风扇自动、清除超频偏移、恢复功耗墙）。 */
  rollback(): void
}
