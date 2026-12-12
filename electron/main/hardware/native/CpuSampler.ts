import os from 'node:os'

/**
 * 操作系统级 CPU / 内存真实读数。
 *
 * 口算口径与任务管理器接近：两次采样的时间差算占用率，频率取各核心标称速度均值。
 * 所有数据源（native / nvml / lhm）共用这一份实现，避免为补齐 CPU 而塞入模拟数据。
 */
export class CpuSampler {
  private prev = cpuTimes()
  private lastLoad = 0

  /** 重置基线，避免长时间未采样后出现一次异常跳变 */
  reset(): void {
    this.prev = cpuTimes()
    this.lastLoad = 0
  }

  read(): { cpuLoad: number; cpuClock: number; ramUsed: number } {
    const now = cpuTimes()
    const idleDelta = now.idle - this.prev.idle
    const totalDelta = now.total - this.prev.total
    this.prev = now
    if (totalDelta > 0) {
      const instant = (1 - idleDelta / totalDelta) * 100
      // 平滑一下，避免单次抖动导致数字乱跳
      this.lastLoad = this.lastLoad * 0.4 + instant * 0.6
    }

    const cpus = os.cpus()
    const avgMHz = cpus.reduce((sum, c) => sum + c.speed, 0) / Math.max(1, cpus.length)

    return {
      cpuLoad: Math.round(clamp(this.lastLoad, 0, 100)),
      cpuClock: round(avgMHz / 1000, 2),
      ramUsed: round((os.totalmem() - os.freemem()) / 1024 ** 3, 1)
    }
  }
}

interface CpuStamp {
  idle: number
  total: number
}

function cpuTimes(): CpuStamp {
  let idle = 0
  let total = 0
  for (const cpu of os.cpus()) {
    const t = cpu.times
    idle += t.idle
    total += t.user + t.nice + t.sys + t.idle + t.irq
  }
  return { idle, total }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}
