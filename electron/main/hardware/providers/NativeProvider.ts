import os from 'node:os'
import type { HardwareSnapshot, MetricKey } from '../../../shared/types'
import { logger } from '../../utils/logger'
import type { HardwareProvider } from '../provider'
import { AdlBindings } from '../native/AdlBindings'

/**
 * 本机真实数据源（默认数据源）。
 *
 * 不依赖任何第三方软件，开箱即可拿到真实数据：
 * - CPU 占用：两次采样的 os.cpus() 时间差计算（与任务管理器口径接近）
 * - CPU 频率：操作系统上报的当前频率
 * - 内存占用：os.totalmem - os.freemem
 * - AMD GPU：ADL 读取真实占用 / 核心频率 / 显存频率；温度与风扇取决于驱动是否上报
 *
 * 明确不伪造的指标：
 * - 帧率 / 帧生成时间：需要 PresentMon 等外部采集器，这里留空（界面显示 --）
 * - NVIDIA GPU：由独立的 nvml 数据源负责
 * - CPU/GPU 温度（AMD APU 常见不支持）：留空，需要 LibreHardwareMonitor 才能读
 */

interface CpuSample {
  idle: number
  total: number
}

function cpuTimes(): CpuSample {
  let idle = 0
  let total = 0
  for (const cpu of os.cpus()) {
    const t = cpu.times
    idle += t.idle
    total += t.user + t.nice + t.sys + t.idle + t.irq
  }
  return { idle, total }
}

export class NativeProvider implements HardwareProvider {
  readonly id = 'native'
  readonly name = '本机系统（CPU / 内存 / AMD GPU 真实数据）'

  private readonly adl = new AdlBindings()
  private prev = cpuTimes()
  private lastCpuLoad = 0
  private started = false

  async start(): Promise<void> {
    const ok = this.adl.init()
    this.prev = cpuTimes()
    this.started = true
    logger.info('本机数据源就绪，ADL:', this.adl.describe(), ok ? '（可用）' : '（不可用）')
  }

  async stop(): Promise<void> {
    this.adl.destroy()
    this.started = false
  }

  async read(): Promise<HardwareSnapshot> {
    if (!this.started) await this.start()

    const now = cpuTimes()
    const idleDelta = now.idle - this.prev.idle
    const totalDelta = now.total - this.prev.total
    this.prev = now
    if (totalDelta > 0) {
      // 平滑一下，避免单次抖动导致数字乱跳
      const instant = (1 - idleDelta / totalDelta) * 100
      this.lastCpuLoad = this.lastCpuLoad * 0.4 + instant * 0.6
    }

    const cpus = os.cpus()
    const values: Partial<Record<MetricKey, number>> = {
      cpuLoad: Math.round(clamp(this.lastCpuLoad, 0, 100)),
      // os.cpus()[0].speed 单位 MHz，取平均更稳
      cpuClock: round(cpus.reduce((sum, c) => sum + c.speed, 0) / Math.max(1, cpus.length) / 1000, 2),
      ramUsed: round((os.totalmem() - os.freemem()) / 1024 ** 3, 1)
    }

    const gpu = this.adl.read()
    if (gpu) {
      if (gpu.gpuLoadPct !== null) values.gpuLoad = gpu.gpuLoadPct
      if (gpu.coreClockMHz !== null) values.gpuClock = gpu.coreClockMHz
      if (gpu.tempC !== null) values.gpuTemp = gpu.tempC
      if (gpu.fanPct !== null) values.gpuFan = gpu.fanPct
    }

    return { t: Date.now(), source: this.id, values }
  }

  /** 供状态栏展示的一句话说明 */
  get detail(): string {
    return this.adl.describe()
  }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}
