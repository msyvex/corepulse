import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { HardwareSnapshot, MetricKey } from '../../../shared/types'
import { logger } from '../../utils/logger'
import type { HardwareProvider } from '../provider'
import { SimulatedProvider } from './SimulatedProvider'

const execFileAsync = promisify(execFile)

interface LhmSensor {
  Name: string
  Identifier: string
  SensorType: string
  Value: number
}

/**
 * LibreHardwareMonitor WMI 数据源。
 *
 * 前置条件：用户需自行安装 LibreHardwareMonitor，并以管理员身份运行，
 * 在 Options 中开启 "Remote Web Server / WMI" 中的 WMI 支持（root\LibreHardwareMonitor）。
 *
 * 覆盖范围：CPU/GPU 温度、占用、功耗、风扇、频率等真实传感器。
 * FPS 不由 LHM 提供，保留模拟基线。读取失败时抛出异常，由 HardwareService 回退。
 */
export class LhmWmiProvider implements HardwareProvider {
  readonly id = 'lhm'
  readonly name = 'LibreHardwareMonitor（WMI 真实传感器）'

  private readonly baseline = new SimulatedProvider()
  private ready = false

  async start(): Promise<void> {
    await this.baseline.start()
    // 探测 WMI 命名空间是否可用
    try {
      await this.querySensors()
      this.ready = true
      logger.info('LibreHardwareMonitor WMI 探测成功')
    } catch (error) {
      throw new Error(
        `无法连接 LibreHardwareMonitor WMI：${error instanceof Error ? error.message : String(error)}。请确认已以管理员身份运行 LHM 并在选项中开启 WMI 支持。`
      )
    }
  }

  async stop(): Promise<void> {
    await this.baseline.stop()
  }

  async read(): Promise<HardwareSnapshot> {
    if (!this.ready) await this.start()
    const base = await this.baseline.read()
    const sensors = await this.querySensors()
    const pick = (predicate: (s: LhmSensor) => boolean): number | null => {
      const found = sensors.find(predicate)
      return found ? Number(found.Value) : null
    }

    // identifier 形如 /cpu/0/temperature/0、/gpu-nvidia/0/load/0
    const set = (key: MetricKey, value: number | null, digits = 1): void => {
      if (value !== null && Number.isFinite(value)) {
        base.values[key] = Math.round(value * 10 ** digits) / 10 ** digits
      }
    }

    set('cpuTemp', pick((s) => s.SensorType === 'Temperature' && /cpu/i.test(s.Identifier) && /package|total/i.test(s.Name))
      ?? pick((s) => s.SensorType === 'Temperature' && /cpu/i.test(s.Identifier)))
    set('cpuLoad', pick((s) => s.SensorType === 'Load' && /cpu/i.test(s.Identifier) && /total/i.test(s.Name))
      ?? pick((s) => s.SensorType === 'Load' && /cpu/i.test(s.Identifier)))
    set('cpuPower', pick((s) => s.SensorType === 'Power' && /cpu/i.test(s.Identifier)))
    set('cpuClock', pick((s) => s.SensorType === 'Clock' && /cpu/i.test(s.Identifier) && /core #0/i.test(s.Name)), 2)

    set('gpuTemp', pick((s) => s.SensorType === 'Temperature' && /gpu/i.test(s.Identifier) && /core/i.test(s.Name))
      ?? pick((s) => s.SensorType === 'Temperature' && /gpu/i.test(s.Identifier)))
    set('gpuLoad', pick((s) => s.SensorType === 'Load' && /gpu/i.test(s.Identifier) && /core/i.test(s.Name))
      ?? pick((s) => s.SensorType === 'Load' && /gpu/i.test(s.Identifier)))
    set('gpuPower', pick((s) => s.SensorType === 'Power' && /gpu/i.test(s.Identifier) && /package|total|core/i.test(s.Name))
      ?? pick((s) => s.SensorType === 'Power' && /gpu/i.test(s.Identifier)))
    set('gpuFan', pick((s) => s.SensorType === 'Fan' && /gpu/i.test(s.Identifier) && /fan/i.test(s.Name)))
    set('gpuClock', pick((s) => s.SensorType === 'Clock' && /gpu/i.test(s.Identifier) && /core/i.test(s.Name)), 0)

    return { ...base, source: this.id }
  }

  /** 通过 PowerShell 查询 LHM 的 WMI 传感器（同步，单次调用有约百毫秒开销） */
  private async querySensors(): Promise<LhmSensor[]> {
    const psScript = [
      '$ErrorActionPreference = "Stop"',
      '$items = Get-CimInstance -Namespace "root/LibreHardwareMonitor" -ClassName Sensor',
      '$result = @()',
      'foreach ($s in $items) {',
      '  $result += [pscustomobject]@{',
      '    Name = [string]$s.Name',
      '    Identifier = [string]$s.Identifier',
      '    SensorType = [string]$s.SensorType',
      '    Value = [double]$s.Value',
      '  }',
      '}',
      '$result | ConvertTo-Json -Compress -Depth 3'
    ].join('\n')

    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { timeout: 8000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
    )
    const text = stdout.trim()
    if (!text) return []
    const parsed = JSON.parse(text) as LhmSensor | LhmSensor[]
    return Array.isArray(parsed) ? parsed : [parsed]
  }
}
