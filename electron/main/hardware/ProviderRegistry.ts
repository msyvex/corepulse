import type { HardwareProvider } from './provider'
import { SimulatedProvider } from './providers/SimulatedProvider'
import { NvmlProvider } from './providers/NvmlProvider'
import { LhmWmiProvider } from './providers/LhmWmiProvider'
import { NativeProvider } from './providers/NativeProvider'

/**
 * 数据源注册中心。接入真实后端时：
 *   1. 实现 HardwareProvider；
 *   2. 在此注册 id -> 工厂；
 *   3. 在配置中将 dataSource 切换为新 id。
 */
export class ProviderRegistry {
  private readonly factories = new Map<string, () => HardwareProvider>()

  constructor() {
    // native 为零依赖的真实数据源，作为默认；simulated 保留用于演示与对比
    this.register('native', () => new NativeProvider())
    this.register('simulated', () => new SimulatedProvider())
    this.register('nvml', () => new NvmlProvider())
    this.register('lhm', () => new LhmWmiProvider())
    // WMI 基础计数器后端尚未实现，暂映射到 LHM 并给出等价能力
    this.register('wmi', () => new LhmWmiProvider())
  }

  register(id: string, factory: () => HardwareProvider): void {
    this.factories.set(id, factory)
  }

  has(id: string): boolean {
    return this.factories.has(id)
  }

  create(id: string): HardwareProvider {
    const factory = this.factories.get(id)
    if (!factory) throw new Error(`未注册的数据源：${id}`)
    return factory()
  }
}
