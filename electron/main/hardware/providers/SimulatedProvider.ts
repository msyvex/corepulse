import type { HardwareSnapshot, MetricKey } from '../../../shared/types'
import { METRIC_KEYS } from '../../../shared/types'
import type { HardwareProvider } from '../provider'

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
const jitter = (amp: number) => (Math.random() - 0.5) * 2 * amp

/**
 * 演示数据源：生成带平滑波动的拟真硬件数据。
 * 用于在没有内核驱动 / 厂商 SDK 的环境下完整演示监控、覆盖层与调校流程。
 */
export class SimulatedProvider implements HardwareProvider {
  readonly id = 'simulated'
  readonly name = '模拟数据源（仅供界面演示）'

  private stress = false
  private tick = 0
  private phase = Math.random() * 100

  async start(): Promise<void> {
    this.tick = 0
  }

  async stop(): Promise<void> {
    // 无外部资源需要释放
  }

  setStress(enabled: boolean): void {
    this.stress = enabled
  }

  async read(): Promise<HardwareSnapshot> {
    this.tick += 1
    this.phase += 0.055
    const s = this.stress ? 1 : 0
    const wave = Math.sin(this.phase) * 0.5 + 0.5

    const fps = clamp(118 - s * 38 + jitter(6) + wave * 6, 20, 240)
    const values: Record<MetricKey, number> = {
      fps,
      frameTime: clamp(1000 / Math.max(fps, 1) + jitter(0.4), 0, 60),
      cpuTemp: clamp(48 + s * 24 + wave * 6 + jitter(1.2), 30, 105),
      cpuLoad: clamp(32 + s * 51 + wave * 12 + jitter(4), 2, 100),
      cpuPower: clamp(68 + s * 92 + wave * 18 + jitter(5), 10, 250),
      cpuClock: clamp(4.3 + s * 0.6 + jitter(0.08), 1, 6),
      gpuTemp: clamp(52 + s * 23 + wave * 7 + jitter(1), 30, 105),
      gpuLoad: clamp(58 + s * 38 + wave * 10 + jitter(3), 2, 100),
      gpuPower: clamp(180 + s * 155 + wave * 35 + jitter(8), 20, 450),
      gpuClock: clamp(1720 + s * 340 + wave * 90 + jitter(25), 300, 3000),
      gpuFan: clamp(34 + s * 38 + wave * 10 + jitter(1.5), 0, 100),
      gpuVram: clamp(46 + s * 34 + wave * 6 + jitter(1), 0, 100),
      ramUsed: clamp(13.4 + s * 4.2 + wave * 1.1 + jitter(0.2), 2, 64)
    }

    for (const key of METRIC_KEYS) {
      values[key] = Number(values[key].toFixed(3))
    }

    return { t: Date.now(), source: this.id, values }
  }
}
