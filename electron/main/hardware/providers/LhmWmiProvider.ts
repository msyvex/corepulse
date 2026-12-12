import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { HardwareSnapshot, MetricKey } from '../../../shared/types'
import { logger } from '../../utils/logger'
import type { HardwareProvider } from '../provider'
import { CpuSampler } from '../native/CpuSampler'

const execFileAsync = promisify(execFile)

export interface LhmSensor {
  Name: string
  Identifier: string
  SensorType: string
  Value: number
}

/** LHM 命名空间在、但没有传感器实例时的统一说法（Provider / 自动配置 / 界面复用同一句） */
export const LHM_NO_SENSOR_MESSAGE =
  'LibreHardwareMonitor 的 WMI 命名空间存在，但查不到任何传感器实例：进程未运行或未以管理员身份运行'

/** PowerShell 侧统一以 JSON 回传结果，避免把原始报错（含命令行、GBK 乱码）直接透给界面 */
interface LhmProbe {
  ok: boolean
  data?: LhmSensor | LhmSensor[]
  /** 因值是 NaN/Infinity 被跳过的传感器个数（仅用于日志） */
  skipped?: number
  reason?: string
  id?: string
  code?: string
}

const PS_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }',
  '$OutputEncoding = [System.Text.Encoding]::UTF8',
  'try {',
  '  $items = @()',
  '  try { $items = @(Get-CimInstance -Namespace "root/LibreHardwareMonitor" -ClassName Sensor -ErrorAction Stop) } catch { }',
  // 部分 LHM 版本只实现 DCOM 接口，CIM 查询会返回空集合，这里回退一次
  '  if ($items.Count -eq 0) { $items = @(Get-WmiObject -Namespace "root\\LibreHardwareMonitor" -Class Sensor -ErrorAction Stop) }',
  '  $result = @()',
  '  $skipped = 0',
  '  foreach ($s in $items) {',
  // LHM 里有些传感器（如未接的电压通道）读出来是 NaN，
  // ConvertTo-Json 会原样输出 NaN —— 而 NaN 不是合法 JSON，JSON.parse 整段失败，
  // 结果是「一个坏传感器拖垮全部读数」。这类值直接跳过，不当成 0 上报。
  '    $v = 0.0',
  '    try { $v = [double]$s.Value } catch { $skipped = $skipped + 1; continue }',
  '    if ([double]::IsNaN($v) -or [double]::IsInfinity($v)) { $skipped = $skipped + 1; continue }',
  '    $result += [pscustomobject]@{',
  '      Name = [string]$s.Name',
  '      Identifier = [string]$s.Identifier',
  '      SensorType = [string]$s.SensorType',
  '      Value = $v',
  '    }',
  '  }',
  '  @{ ok = $true; data = $result; skipped = $skipped } | ConvertTo-Json -Compress -Depth 4',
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
 * 解码子进程输出：PowerShell 5.1 在重定向管道下可能输出 UTF-16LE，
 * 直接按 UTF-8 解析会得到夹着 NUL 的乱码，JSON.parse 必然失败。
 */
function decodeOutput(raw: Buffer | string): string {
  if (typeof raw === 'string') return raw
  if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) return raw.subarray(2).toString('utf16le')
  // 抽样判断：UTF-16LE 的 ASCII 文本每隔一个字节就是 0x00
  let zeros = 0
  const sample = Math.min(raw.length, 400)
  for (let i = 1; i < sample; i += 2) if (raw[i] === 0) zeros++
  const pairs = Math.floor(sample / 2)
  if (pairs > 10 && zeros / pairs > 0.6) return raw.toString('utf16le')
  return raw.toString('utf8')
}

/**
 * 从 PowerShell 输出里取出 JSON 主体。
 * 真实环境里 stdout 可能带 UTF-8 BOM、前后空白，或夹着警告行，
 * 直接 JSON.parse 会失败，这里按首个 { 到最后一个 } 截取。
 */
function extractJson(raw: string): string {
  const text = raw.replace(/^\uFEFF/, '').trim()
  if (!text) return ''
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) return ''
  const body = text.slice(start, end + 1)
  // 兜底：NaN / Infinity 不是合法 JSON，出现一个就会让整段解析失败
  return body.replace(/(?<=[:\[,]\s*)-?(?:NaN|Infinity)(?=\s*[,\]}])/g, 'null')
}

/** WMI 不可用时的退避窗口与上次错误，模块级共享给所有调用方 */
let cooldownUntil = 0
let lastError = ''

/**
 * 查询 LHM 的 WMI 传感器（模块级：Provider 与传感器桥共用）。
 * @param strict true 用于启动探测（失败必须抛出）；false 用于采样（受 8 秒退避保护）
 */
export async function queryLhmSensors(strict = true): Promise<LhmSensor[]> {
  if (!strict && Date.now() < cooldownUntil && lastError) throw new Error(lastError)

  let probe: LhmProbe
  try {
    const psArgs = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT]
    const { stdout } = await execFileAsync('powershell.exe', psArgs, {
      timeout: 12000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      encoding: 'buffer'
    })
    const decoded = decodeOutput(stdout)
    const text = extractJson(decoded)
    if (!text) logger.warn('LHM WMI 原始输出片段:', decoded.slice(0, 200).replace(/\s+/g, ' '))
    if (!text) {
      probe = { ok: false, reason: 'PowerShell 未返回任何数据' }
    } else {
      try {
        probe = JSON.parse(text) as LhmProbe
      } catch (parseError) {
        const reason = parseError instanceof Error ? parseError.message : String(parseError)
        logger.warn(
          'LHM WMI JSON 解析失败:',
          reason,
          '| 长度', text.length,
          '| 尾部', text.slice(-120).replace(/\s+/g, ' '),
          '| 控制字符', /[\u0000-\u0008\u000e-\u001f]/.test(text) ? '有' : '无'
        )
        probe = { ok: false, reason: `返回内容不是合法 JSON（${reason}）` }
      }
    }
  } catch (error) {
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
    cooldownUntil = Date.now() + 8000
    lastError = message
    logger.warn('LHM WMI 查询失败:', probe.code ?? '-', (probe.reason ?? '').slice(0, 200))
    throw new Error(message)
  }

  cooldownUntil = 0
  lastError = ''
  const data = probe.data ?? []
  return Array.isArray(data) ? data : [data]
}

/**
 * 把 WMI 传感器映射成 CorePulse 指标。
 * identifier 形如 /amdcpu/0/temperature/2、/gpu-amd/0/load/0。
 *
 * 两条硬规则：
 * - 只接受物理上合理的读数。LHM 未提权时温度/功耗会返回 0，把 0 当温度上报比显示 -- 更糟。
 * - 优先选语义准确的传感器。例如 GPU 负载要取「GPU Core」，不能取「D3D Timer 0」这类计数器。
 */
export function metricsFromSensors(sensors: LhmSensor[]): Partial<Record<MetricKey, number>> {
  const values: Partial<Record<MetricKey, number>> = {}
  const pick = (
    predicate: (s: LhmSensor) => boolean,
    min = -Infinity,
    max = Infinity
  ): number | null => {
    for (const sensor of sensors) {
      if (!predicate(sensor)) continue
      // null / undefined / NaN 一律当作没有该读数，绝不当 0 上报
      const value = Number(sensor.Value)
      if (Number.isFinite(value) && value >= min && value <= max) return value
    }
    return null
  }
  const set = (key: MetricKey, value: number | null, digits = 1): void => {
    if (value !== null && Number.isFinite(value)) {
      values[key] = Math.round(value * 10 ** digits) / 10 ** digits
    }
  }
  const isTemp = (s: LhmSensor): boolean => s.SensorType === 'Temperature'
  const isCpu = (s: LhmSensor): boolean => /cpu/i.test(s.Identifier)
  const isGpu = (s: LhmSensor): boolean => /gpu/i.test(s.Identifier)

  // 温度：0°C 及以下视为「读不到」（多半是没提权），不显示成真实温度
  set('cpuTemp', pick((s) => isTemp(s) && isCpu(s) && /package|total|tctl|tdie/i.test(s.Name), 1, 150)
    ?? pick((s) => isTemp(s) && isCpu(s) && !/#\d/.test(s.Name), 1, 150))
  set('cpuLoad', pick((s) => s.SensorType === 'Load' && isCpu(s) && /^CPU Total$/i.test(s.Name), 0, 100)
    ?? pick((s) => s.SensorType === 'Load' && isCpu(s) && /total/i.test(s.Name), 0, 100))
  set('cpuPower', pick((s) => s.SensorType === 'Power' && isCpu(s) && /package/i.test(s.Name), 0.5, 1000))
  set('cpuClock', pick((s) => s.SensorType === 'Clock' && isCpu(s) && /core #0/i.test(s.Name), 1, 10000), 2)

  set('gpuTemp', pick((s) => isTemp(s) && isGpu(s) && /core|hot ?spot/i.test(s.Name), 1, 150)
    ?? pick((s) => isTemp(s) && isGpu(s), 1, 150))
  // 先取「GPU Core」负载；D3D 计数器（Timer / Compute / Video）不是利用率，必须排除
  set('gpuLoad', pick((s) => s.SensorType === 'Load' && isGpu(s) && /^GPU Core$/i.test(s.Name), 0, 100)
    ?? pick((s) => s.SensorType === 'Load' && isGpu(s) && !/d3d|timer/i.test(s.Name), 0, 100))
  set('gpuPower', pick((s) => s.SensorType === 'Power' && isGpu(s), 0.5, 1000))
  set('gpuFan', pick((s) => s.SensorType === 'Fan' && isGpu(s), 0, 100))
  set('gpuClock', pick((s) => s.SensorType === 'Clock' && isGpu(s) && /core/i.test(s.Name), 1, 10000), 0)

  // 显存：只要「GPU Memory Used」本身，D3D Shared/Dedicated 是别的口径
  set('gpuVram', pick((s) => isGpu(s) && /^GPU Memory Used$/i.test(s.Name), 0), 0)

  return values
}

export class LhmWmiProvider implements HardwareProvider {
  readonly id = 'lhm'
  readonly name = 'LibreHardwareMonitor（WMI 真实传感器）'

  private readonly cpu = new CpuSampler()
  private ready = false

  async start(): Promise<void> {
    this.cpu.reset()
    const sensors = await queryLhmSensors(true)
    // 关键：命名空间能查通 ≠ LHM 在运行。
    // LHM 0.9.x 通过 WMI Instrumentation 注册命名空间，进程退出后命名空间仍留在
    // WMI 仓库里，但一个传感器实例都查不到。此时若判为「可用」，自动配置会把数据源
    // 切到 lhm，而 lhm 只能给出 CPU 占用/频率/内存，反而丢掉 ADL 的 GPU 占用与频率。
    if (sensors.length === 0) {
      logger.warn('LibreHardwareMonitor WMI 命名空间存在但没有传感器实例，判为不可用')
      throw new Error(LHM_NO_SENSOR_MESSAGE)
    }
    this.ready = true
    logger.info('LibreHardwareMonitor WMI 探测成功，传感器数量:', sensors.length)
  }

  async stop(): Promise<void> {
    this.ready = false
  }

  async read(): Promise<HardwareSnapshot> {
    if (!this.ready) await this.start()
    const cpu = this.cpu.read()
    const sensors = await queryLhmSensors(false)
    // CPU 占用 / 频率 / 内存统一用操作系统级采样，口径与任务管理器一致；
    // LHM 的 CPU 负载是另一套时间窗，混用会让数字在两个来源之间跳动。
    const values = {
      ...metricsFromSensors(sensors),
      cpuLoad: cpu.cpuLoad,
      cpuClock: cpu.cpuClock,
      ramUsed: cpu.ramUsed
    }

    return { t: Date.now(), source: this.id, values }
  }

}
