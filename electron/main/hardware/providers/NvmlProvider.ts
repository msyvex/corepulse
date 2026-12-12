import type { HardwareSnapshot, MetricKey } from '../../../shared/types'
import { logger } from '../../utils/logger'
import type { HardwareProvider } from '../provider'
import { CpuSampler } from '../native/CpuSampler'
import { nvml } from '../native/NvmlBindings'

/**
 * 真实 NVIDIA GPU 数据源。
 * - GPU 指标（温度/占用/功耗/频率/风扇/显存）来自 NVML 驱动层读取。
 * - CPU 占用/频率与内存：走操作系统计数器（CpuSampler），是真实值而非模拟。
 * - 帧率：NVML 不提供，也不伪造，留空由界面显示 --。
 * - 若 NVML 不可用（无 N 卡 / 无驱动），start() 抛错，由 HardwareService 回退并提示。
 */
export class NvmlProvider implements HardwareProvider {
  readonly id = 'nvml'
  readonly name = 'NVIDIA NVML（驱动层真实 GPU 遥测）'

  private readonly cpu = new CpuSampler()
  private ready = false
  private failStreak = 0

  async start(): Promise<void> {
    this.cpu.reset()
    this.ready = nvml.init()
    if (!this.ready) {
      throw new Error(`NVML 初始化失败：${nvml.status().reason}`)
    }
  }

  async stop(): Promise<void> {
    // 不在此处 shutdown：调校后端共享同一 NVML 单例，由主进程退出时统一释放
  }

  async read(): Promise<HardwareSnapshot> {
    if (!this.ready && !nvml.init()) {
      throw new Error(`NVML 不可用：${nvml.status().reason}`)
    }
    try {
      const cpu = this.cpu.read()
      const gpu = nvml.read(0)
      const values: Partial<Record<MetricKey, number>> = {
        cpuLoad: cpu.cpuLoad,
        cpuClock: cpu.cpuClock,
        ramUsed: cpu.ramUsed,
        gpuTemp: round(gpu.tempC, 1),
        gpuLoad: round(gpu.gpuLoadPct, 1),
        gpuFan: round(gpu.fanPct, 1),
        gpuPower: round(gpu.powerW, 1),
        gpuClock: round(gpu.coreClockMHz, 0)
      }
      // 显存占用：NVML 返回真实百分比；驱动报 0 时不写该字段（界面显示 --，不填假值）
      if (gpu.vramUsedPct > 0) values.gpuVram = round(gpu.vramUsedPct, 1)
      this.failStreak = 0
      return { t: Date.now(), source: this.id, values }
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
