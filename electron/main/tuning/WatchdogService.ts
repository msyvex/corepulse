import type { AppConfig, ToastLevel } from '../../shared/types'
import { nvml } from '../hardware/native/NvmlBindings'
import type { HardwareService } from '../services/HardwareService'
import { logger } from '../utils/logger'
import type { NvmlBackend } from './NvmlBackend'

type NotifyFn = (level: ToastLevel, title: string, detail?: string) => void

/**
 * 调校看门狗：
 * 1. 温度超过安全阈值时自动回滚所有硬件写入（防止过热 / 失控）。
 * 2. 在真实硬件模式下按温度持续刷新风扇曲线（NVML 无原生曲线闭环，用软件插值近似）。
 * 仅在 hardware 模式 + 真实后端启用时运行。
 */
export class WatchdogService {
  private timer: NodeJS.Timeout | null = null
  private tripped = false
  private lastFanPct = -1

  constructor(
    private readonly config: { get(): AppConfig },
    private readonly hardware: HardwareService,
    private readonly backend: NvmlBackend,
    private readonly onRollback: () => void,
    private readonly notify: NotifyFn
  ) {}

  /** 根据当前配置决定是否运行看门狗 */
  sync(): void {
    const t = this.config.get().tuning
    const shouldRun = t.mode === 'hardware' && t.backend === 'nvml' && t.watchdog.enabled && nvml.init()
    if (!shouldRun) {
      this.stop()
      return
    }
    if (this.timer) return
    const interval = Math.max(500, t.watchdog.checkIntervalMs)
    this.timer = setInterval(() => void this.tick(), interval)
    logger.info('调校看门狗已启动，间隔:', interval, 'ms')
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.tripped = false
    this.lastFanPct = -1
  }

  private async tick(): Promise<void> {
    try {
      const cfg = this.config.get().tuning
      const snapshot = this.hardware.snapshot()
      const gpuTemp = snapshot.values.gpuTemp ?? 0

      // 1) 过热保护：优先于一切调校
      if (gpuTemp >= cfg.watchdog.rollbackTempC && !this.tripped) {
        this.tripped = true
        this.onRollback()
        this.backend.rollback()
        this.stop()
        this.notify('error', '温度保护已触发', `GPU 温度 ${gpuTemp.toFixed(0)}°C 达到回滚阈值 ${cfg.watchdog.rollbackTempC}°C，已自动恢复默认调校。请检查散热后重试。`)
        return
      }
      if (gpuTemp < cfg.watchdog.rollbackTempC - 5) this.tripped = false

      // 2) 软件风扇曲线闭环：按当前温度插值并设置（仅在变化 >=2% 时写入，减少磨损）
      const pct = this.backend.fanPercentForTemp(gpuTemp)
      if (pct !== null && Math.abs(pct - this.lastFanPct) >= 2) {
        nvml.setFanPercent(pct, 0)
        this.lastFanPct = pct
      }
    } catch (error) {
      logger.warn('看门狗 tick 失败:', error)
    }
  }
}
