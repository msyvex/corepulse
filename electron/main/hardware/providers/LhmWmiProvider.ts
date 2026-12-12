import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { HardwareSnapshot, MetricKey } from '../../../shared/types'
import { logger } from '../../utils/logger'
import type { HardwareProvider } from '../provider'
import { CpuSampler } from '../native/CpuSampler'

const execFileAsync = promisify(execFile)

interface LhmSensor {
  Name: string
  Identifier: string
  SensorType: string
  Value: number
}

/** PowerShell 侧统一以 JSON 回传结果，避免把原始报错（含命令行、GBK 乱码）直接透给界面 */
interface LhmProbe {
  ok: boolean
  data?: LhmSensor | LhmSensor[]
  reason?: string
  id?: string
  code?: string
}

const PS_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }',
  '$OutputEncoding = [System.Text.Encoding]::UTF8',
  'try {',
  '  $items = Get-CimInstance -Namespace "root/LibreHardwareMonitor" -ClassName Sensor -ErrorAction Stop',
  '  $result = @()',
  '  foreach ($s in $items) {',
  '    $result += [pscustomobject]@{',
  '      Name = [string]$s.Name',
  '      Identifier = [string]$s.Identifier',
  '      SensorType = [string]$s.SensorType',
  '      Value = [double]$s.Value',
  '    }',
  '  }',
  '  @{ ok = $true; data = $result } | ConvertTo-Json -Compress -Depth 4',
  '} catch {',
  '  @{',
  '    ok = $false',
  '    reason = [string]$_.Exception.Message',
  '    id = [string]$_.FullyQualifiedErrorId',
  '    code = ("0x{0:X8}" -f [int]$_.Exception.HResult)',
  '  } | ConvertTo-Json -Compress',
  '}'
].join('\n')

/** 把 WMI 的英文/乱码错误翻译成可操作的中文说明（导出以便单测与复用到其他 WMI 数据源） */
export function describeWmiFailure(probe: LhmProbe): string {
  const raw = `${probe.reason ?? ''} ${probe.id ?? ''} ${probe.code ?? ''}`
  const message = (probe.reason ?? '').replace(/\s+/g, ' ').trim()

  if (/InvalidNamespace|0x8004100E|无效命名空间|无效的命名空间/i.test(raw)) {
    return '未发现 LibreHardwareMonitor 的 WMI 命名空间。请先安装并运行 LibreHardwareMonitor，在「Options → WMI」中勾选允许 WMI 访问，然后重试。'
  }
  if (/Access.?denied|AccessDenied|0x80041003|拒绝访问|0x80070005/i.test(raw)) {
    return 'WMI 访问被拒绝。请以管理员身份同时运行 CorePulse 和 LibreHardwareMonitor 后重试。'
  }
  if (/not.?found|找不到|0x80041002/i.test(raw)) {
    return '未找到传感器实例。请确认 LibreHardwareMonitor 正在运行且已识别到硬件。'
  }
  if (/0x80041010|InvalidClass|无效的类/i.test(raw)) {
    return 'WMI 类不可用。请升级 LibreHardwareMonitor，或在「Options → WMI」中开启传感器导出。'
  }
  if (/timed out|超时/i.test(raw)) {
    return '查询超时。LibreHardwareMonitor 可能未响应，请重启后重试。'
  }
  if (message) {
    // 兜底：只保留一句，裁剪长度，避免整段命令行与堆栈涌进界面
    const brief = message.length > 140 ? `${message.slice(0, 140)}…` : message
    return `WMI 查询失败（${probe.code ?? '未知错误'}）：${brief}。请确认 LibreHardwareMonitor 以管理员身份运行并开启 WMI 访问。`
  }
  return '无法连接 LibreHardwareMonitor WMI。请确认其以管理员身份运行并在选项中开启 WMI 访问。'
}

/**
 * LibreHardwareMonitor WMI 数据源。
 *
 * 前置条件：用户需自行安装 LibreHardwareMonitor，并以管理员身份运行，
 * 在 Options 中开启 WMI 支持（root\LibreHardwareMonitor）。
 *
 * 覆盖范围：CPU/GPU 温度、占用、功耗、风扇、频率等真实传感器。
 * FPS 不由 LHM 提供，保留模拟基线。读取失败时抛出可读中文异常，由 HardwareService 回退。
 */
export class LhmWmiProvider implements HardwareProvider {
  readonly id = 'lhm'
  readonly name = 'LibreHardwareMonitor（WMI 真实传感器）'

  private readonly cpu = new CpuSampler()
  private ready = false
  /** 失败退避：避免 WMI 不可用时每秒都拉起 PowerShell 进程 */
  private cooldownUntil = 0
  private lastError = ''

  async start(): Promise<void> {
    this.cpu.reset()
    const sensors = await this.querySensors(true)
    this.ready = true
    logger.info('LibreHardwareMonitor WMI 探测成功，传感器数量:', sensors.length)
  }

  async stop(): Promise<void> {
    this.ready = false
  }

  async read(): Promise<HardwareSnapshot> {
    if (!this.ready) await this.start()
    const cpu = this.cpu.read()
    const values: Partial<Record<MetricKey, number>> = {
      cpuLoad: cpu.cpuLoad,
      cpuClock: cpu.cpuClock,
      ramUsed: cpu.ramUsed
    }
    const sensors = await this.querySensors(false)
    const pick = (predicate: (s: LhmSensor) => boolean): number | null => {
      const found = sensors.find(predicate)
      return found ? Number(found.Value) : null
    }

    // identifier 形如 /cpu/0/temperature/0、/gpu-nvidia/0/load/0
    const set = (key: MetricKey, value: number | null, digits = 1): void => {
      if (value !== null && Number.isFinite(value)) {
        values[key] = Math.round(value * 10 ** digits) / 10 ** digits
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

    return { t: Date.now(), source: this.id, values }
  }

  /**
   * 通过 PowerShell 查询 LHM 的 WMI 传感器。
   * @param strict true 用于启动探测（失败必须抛出）；false 用于采样（受退避保护）
   */
  private async querySensors(strict: boolean): Promise<LhmSensor[]> {
    const now = Date.now()
    if (!strict && now < this.cooldownUntil && this.lastError) {
      throw new Error(this.lastError)
    }

    let probe: LhmProbe
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT],
        { timeout: 12000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
      )
      const text = stdout.trim()
      if (!text) {
        probe = { ok: false, reason: 'PowerShell 未返回任何数据' }
      } else {
        try {
          probe = JSON.parse(text) as LhmProbe
        } catch {
          probe = { ok: false, reason: '返回内容不是合法 JSON' }
        }
      }
    } catch (error) {
      // execFile 自身失败：命令不存在、被杀、超时等，这里只取关键信息
      const err = error as { code?: string; killed?: boolean; signal?: string; message?: string }
      if (err.killed || /timed out/i.test(err.message ?? '')) {
        probe = { ok: false, reason: 'timed out' }
      } else if (err.code === 'ENOENT') {
        probe = { ok: false, reason: '找不到 powershell.exe' }
      } else {
        probe = { ok: false, reason: err.message ?? 'PowerShell 调用失败' }
      }
    }

    if (!probe.ok) {
      const message = describeWmiFailure(probe)
      this.cooldownUntil = Date.now() + 8000
      this.lastError = message
      logger.warn('LHM WMI 查询失败:', probe.code ?? '-', (probe.reason ?? '').slice(0, 200))
      throw new Error(message)
    }

    this.cooldownUntil = 0
    this.lastError = ''
    const data = probe.data ?? []
    return Array.isArray(data) ? data : [data]
  }
}
