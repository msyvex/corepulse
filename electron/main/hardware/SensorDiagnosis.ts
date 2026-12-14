import type { LhmSensor } from './providers/LhmWmiProvider'

/**
 * 传感器组件的诊断结果。
 *
 * 「有多少个传感器」不足以判断能不能用：LHM 未提权时依然会登记上百个传感器实例，
 * 但温度与功耗通道全部返回 0。所以必须区分三种情况：
 * 1. 真的读到有效温度 → 可用
 * 2. 有温度通道但值恒为 0 → 权限问题（可修）
 * 3. 本机根本没有该温度通道 → 硬件不上报（不可修，只能如实说明）
 */
export interface SensorDiagnosis {
  online: boolean
  count: number
  /** 存在 CPU 温度通道 */
  cpuChannel: boolean
  /** 存在 GPU 温度通道 */
  gpuChannel: boolean
  /** 至少一条温度真的读到有效值 */
  tempUsable: boolean
  /** 有通道但值恒为 0：组件缺管理员权限 */
  needsElevation: boolean
}

export const EMPTY_DIAGNOSIS: SensorDiagnosis = {
  online: false,
  count: 0,
  cpuChannel: false,
  gpuChannel: false,
  tempUsable: false,
  needsElevation: false
}

/** 温度是否算「真的读到了」：0°C 及以下、超过 150°C 都是无效值 */
function validTemp(value: number): boolean {
  return Number.isFinite(value) && value > 0 && value <= 150
}

export function diagnoseLhm(sensors: LhmSensor[]): SensorDiagnosis {
  const temps = sensors.filter((s) => s.SensorType === 'Temperature')
  const cpu = temps.filter((s) => /cpu/i.test(s.Identifier))
  const gpu = temps.filter((s) => /gpu/i.test(s.Identifier))
  const cpuUsable = cpu.some((s) => validTemp(Number(s.Value)))
  const gpuUsable = gpu.some((s) => validTemp(Number(s.Value)))
  return {
    online: sensors.length > 0,
    count: sensors.length,
    cpuChannel: cpu.length > 0,
    gpuChannel: gpu.length > 0,
    tempUsable: cpuUsable || gpuUsable,
    // 有通道、无有效值 = LHM 没拿到内核驱动权限（未提权时温度恒为 0）
    needsElevation: (cpu.length > 0 && !cpuUsable) || (gpu.length > 0 && !gpuUsable)
  }
}

let last: SensorDiagnosis = { ...EMPTY_DIAGNOSIS }

/** 记录最近一次诊断，供硬件识别与自动配置的提示语复用 */
export function recordDiagnosis(diagnosis: SensorDiagnosis): void {
  last = diagnosis
}

export function getDiagnosis(): SensorDiagnosis {
  return last
}

/** 一句话说明「为什么温度读不到」，供界面与提示复用 */
export function describeMissingTemp(diagnosis: SensorDiagnosis, which: 'cpu' | 'gpu'): string {
  if (diagnosis.needsElevation) {
    return '组件已在运行，但温度通道读数为 0：要么组件缺管理员权限，要么内核驱动被系统拦下 —— 在「设置 → 温度传感器」点「启用并授权」，或看该卡片给出的具体原因。'
  }
  if (diagnosis.online && !diagnosis.tempUsable) {
    return which === 'cpu'
      ? '本机 CPU 不通过 WMI 暴露温度通道（多见于 AMD 移动平台虚拟化/驱动限制），只能显示 --。'
      : '本机核显没有暴露温度通道（AMD APU 常见，驱动不上报），只能显示 --。'
  }
  if (!diagnosis.online) {
    return '温度需要读取硬件传感器，内置温度组件当前未在线，CorePulse 会自动部署并在就绪后补上。'
  }
  return ''
}
