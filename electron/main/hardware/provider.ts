import type { HardwareSnapshot } from '../../shared/types'

/**
 * 硬件数据源抽象。真实数据源（LibreHardwareMonitor / NVAPI / WMI 等）
 * 只需实现该接口并在 ProviderRegistry 中注册，主进程其余部分无需改动。
 */
export interface HardwareProvider {
  readonly id: string
  readonly name: string
  start(): Promise<void>
  stop(): Promise<void>
  read(): Promise<HardwareSnapshot>
  setStress?(enabled: boolean): void
}
