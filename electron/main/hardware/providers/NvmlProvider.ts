import type { HardwareSnapshot } from '../../../shared/types'
import { logger } from '../../utils/logger'
import type { HardwareProvider } from '../provider'
import { SimulatedProvider } from './SimulatedProvider'
import { nvml } from '../native/NvmlBindings'

/**
 * 真实 NVIDIA GPU 数据源。
 * - GPU 指标（温度/占用/功耗/频率/风扇/显存）来自 NVML 驱动层读取。
 * - CPU / FPS / 内存：NVML 不提供，用模拟基线补齐，并在 snapshot.source 中标注，
 *   避免界面出现空白；后续可叠加 LHM 后端补齐 CPU 真实读数。
 * - 若 NVML 不可用（无 N 卡 / 无驱动），read() 抛错，由 HardwareService 回退到模拟源。
 */
export class NvmlProvider implements HardwareProvider {
  readonly id = 'nvml'
  readonly name = 'NVIDIA NVML（真实 GPU + 模拟 CPU/FPS）'

  private readonly baseline = new SimulatedProvider()
  private ready = false
  private failStreak = 0

  async start(): Promise<void> {
    await this.baseline.start()
    this.ready = nvml.init()
    if (!this.ready) {
      throw new Error(`NVML 初始化失败：${nvml.status().reason}`)
    }
  }

  async stop(): Promise<void> {
    // 不在此处 shutdown：调校后端共享同一 NVML 单例，由主进程退出时统一释放
    await this.baseline.stop()
  }

  async read(): Promise<HardwareSnapshot> {
    if (!this.ready && !nvml.init()) {
      throw new Error(`NVML 不可用：${nvml.status().reason}`)
    }
    try {
      const base = await this.baseline.read()
      const gpu = nvml.read(0)
      base.values.gpuTemp = round(gpu.tempC, 1)
      base.values.gpuLoad = round(gpu.gpuLoadPct, 1)
      base.values.gpuFan = round(gpu.fanPct, 1)
      base.values.gpuPower = round(gpu.powerW, 1)
      base.values.gpuClock = round(gpu.coreClockMHz, 0)
      // 显存占用：NVML 返回真实百分比；为 0 时（部分驱动）保留基线值
      if (gpu.vramUsedPct > 0) base.values.gpuVram = round(gpu.vramUsedPct, 1)
      this.failStreak = 0
      return { ...base, source: this.id }
    } catch (error) {
      this.failStreak += 1
      logger.warn(`NVML 读取失败（第 ${this.failStreak} 次）:`, error)
      throw error
    }
  }
}

function round(v: number, digits: number): number {
  const f = 10 ** digits
  return Math.round(v * f) / f
}
