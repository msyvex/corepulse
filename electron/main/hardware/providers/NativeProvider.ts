import type { HardwareSnapshot, MetricKey } from '../../../shared/types'
import { logger } from '../../utils/logger'
import type { HardwareProvider } from '../provider'
import { adl as adlContext } from '../native/AdlBindings'
import { CpuSampler } from '../native/CpuSampler'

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
 * - CPU/GPU 温度（AMD APU 常见不支持）：留空，由内置温度组件（LibreHardwareMonitor）叠加补齐
 */
export class NativeProvider implements HardwareProvider {
  readonly id = 'native'
  readonly name = '本机系统（CPU / 内存 / AMD GPU 真实数据）'

  private readonly adl = adlContext
  private readonly cpu = new CpuSampler()
  private started = false

  async start(): Promise<void> {
    // 幂等：同一个实例被重复 start（探测、切源、回退都会调用）不能重置采样基线
    const ok = this.adl.init()
    this.cpu.reset()
    this.started = true
    logger.info('本机数据源就绪，ADL:', this.adl.describe(), ok ? '（可用）' : '（不可用）')
  }

  async stop(): Promise<void> {
    this.adl.destroy()
    this.started = false
  }

  async read(): Promise<HardwareSnapshot> {
    if (!this.started) await this.start()

    const base = this.cpu.read()
    const values: Partial<Record<MetricKey, number>> = {
      cpuLoad: base.cpuLoad,
      cpuClock: base.cpuClock,
      ramUsed: base.ramUsed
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
