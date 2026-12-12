import type { FanCurve, OcProfile } from '../../shared/types'
import { nvml } from '../hardware/native/NvmlBindings'
import type { GpuTuningSnapshot } from '../hardware/native/NvmlBindings'
import { logger } from '../utils/logger'
import type { TuningBackend } from './TuningBackend'

/**
 * 真实硬件调校后端（NVIDIA NVML，驱动层，非固件）。
 *
 * 能力（来自公开 NVML API）：
 * - 功耗墙：nvmlDeviceSetPowerManagementLimit
 * - 核心/显存 VF 偏移：nvmlDeviceSetGpcClkVfOffset / SetMemClkVfOffset（已弃用但广泛可用）
 * - 风扇转速：nvmlDeviceSetFanSpeed_v2（需管理员 + 手动风扇策略）
 *
 * 边界：
 * - NVML 不提供真正的"风扇曲线"（温度→转速闭环）。本后端保存曲线点，
 *   由 WatchdogService 按当前温度插值后持续设置转速来近似实现。
 * - 不写 VBIOS / 固件；所有设置重启后由驱动恢复默认。
 * - 写入前会快照原始值，rollback() 逐项恢复。
 */
export class NvmlBackend implements TuningBackend {
  readonly id = 'nvml' as const
  readonly label = 'NVIDIA NVML（真实驱动层写入）'

  /** 首次写入前的原始状态，用于回滚 */
  private baseline: GpuTuningSnapshot | null = null
  /** 当前生效的风扇曲线（供看门狗按温度插值） */
  private activeCurve: FanCurve | null = null
  private baselinePowerW: number | null = null

  private ensureBaseline(): void {
    if (this.baseline) return
    this.baseline = nvml.tuningSnapshot(0)
    this.baselinePowerW = this.baseline.powerLimitW
    logger.info('NVML 调校基线快照:', JSON.stringify(this.baseline))
  }

  /** 按当前温度在曲线上插值出目标风扇转速（0-100） */
  fanPercentForTemp(tempC: number): number | null {
    if (!this.activeCurve?.enabled) return null
    const points = [...this.activeCurve.points].sort((a, b) => a.temp - b.temp)
    if (!points.length) return null
    if (tempC <= points[0].temp) return points[0].pct
    if (tempC >= points[points.length - 1].temp) return points[points.length - 1].pct
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]
      const b = points[i]
      if (tempC <= b.temp) {
        const t = (tempC - a.temp) / Math.max(0.0001, b.temp - a.temp)
        return Math.round(a.pct + t * (b.pct - a.pct))
      }
    }
    return points[points.length - 1].pct
  }

  applyFanCurve(curve: FanCurve): void {
    this.ensureBaseline()
    this.activeCurve = curve
    if (!curve.enabled) {
      nvml.restoreDefaultFan(0)
      logger.info('[nvml] 风扇曲线停用，已恢复自动风扇策略')
      return
    }
    const tempC = nvml.read(0).tempC
    const pct = this.fanPercentForTemp(tempC)
    if (pct !== null) {
      nvml.setFanPercent(pct, 0)
      logger.info(`[nvml] 风扇曲线已应用：当前 ${tempC}°C → ${pct}%`)
    }
  }

  applyProfile(profile: OcProfile): void {
    this.ensureBaseline()
    // 功耗墙：以基线功耗为 100% 基准换算
    if (this.baselinePowerW && this.baselinePowerW > 0) {
      const targetW = Math.round(this.baselinePowerW * (profile.powerLimitPct / 100))
      nvml.setPowerLimitW(targetW, 0)
      logger.info(`[nvml] 功耗墙：${profile.powerLimitPct}% → ${targetW}W`)
    }
    // 核心 / 显存偏移（MHz → NVML kHz 由底层转换）
    nvml.setCoreOffsetMHz(profile.gpuCoreOffsetMHz, 0)
    nvml.setMemOffsetMHz(profile.gpuMemOffsetMHz, 0)
    logger.info(`[nvml] 偏移已应用：核心 ${profile.gpuCoreOffsetMHz}MHz / 显存 ${profile.gpuMemOffsetMHz}MHz`)
  }

  rollback(): void {
    logger.info('[nvml] 执行回滚到基线状态')
    this.activeCurve = null
    try { nvml.restoreDefaultFan(0) } catch (e) { logger.warn('恢复风扇失败:', e) }
    try { nvml.resetOffsets(0) } catch (e) { logger.warn('清除偏移失败:', e) }
    if (this.baselinePowerW && this.baselinePowerW > 0) {
      try { nvml.setPowerLimitW(this.baselinePowerW, 0) } catch (e) { logger.warn('恢复功耗墙失败:', e) }
    }
    this.baseline = null
    this.baselinePowerW = null
  }
}
