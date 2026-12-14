import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { logger } from '../utils/logger'

const execFileAsync = promisify(execFile)
const PS_EXE = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

/** 缓存 5 秒：ACPI 热区刷新本来就慢，采样频率再高也读不出更多信息 */
const CACHE_MS = 5000
/** 读不到时也缓存一会儿，避免每帧都去起一次 PowerShell */
const FAIL_CACHE_MS = 60000

let cache: { at: number; value: number | undefined } | null = null

/**
 * ACPI 热区温度（不依赖内核驱动）。
 *
 * 为什么需要它：CPU 温度要靠内核驱动读 MSR/SMN，而 Windows 11 会拦下
 * WinRing0 这一类「易受攻击驱动」（驱动黑名单 / 内存完整性 / 安全软件），
 * 此时 LibreHardwareMonitor 即使以管理员身份运行，温度与功耗也恒为 0。
 * ACPI 热区是固件自己暴露给系统的，普通权限就能读，能给一个真实但较粗的温度。
 *
 * 数据来源：`Win32_PerfFormattedData_Counters_ThermalZoneInformation`，
 * `HighPrecisionTemperature` 单位是 1/10 开尔文（3562 → 356.2K → 83.05°C）。
 * 多个热区时取最高的那个：CPU/SoC 所在的热区通常就是最热的。
 */
export async function readAcpiCpuTemp(): Promise<number | undefined> {
  if (cache && Date.now() - cache.at < (cache.value === undefined ? FAIL_CACHE_MS : CACHE_MS)) {
    return cache.value
  }
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    'Get-CimInstance -ClassName Win32_PerfFormattedData_Counters_ThermalZoneInformation |',
    '  ForEach-Object { "{0}|{1}|{2}" -f $_.Name, $_.HighPrecisionTemperature, $_.Temperature }'
  ].join('\n')

  let value: number | undefined
  try {
    const { stdout } = await execFileAsync(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      timeout: 8000,
      windowsHide: true,
      maxBuffer: 256 * 1024
    })
    const candidates: number[] = []
    for (const line of stdout.split(/\r?\n/)) {
      const [name, high, plain] = line.trim().split('|')
      if (!name || !name.startsWith('\\_SB')) continue
      // 优先高精度字段（1/10 K），退回整数字段（K）
      const tenth = Number(high)
      const celsius = Number.isFinite(tenth) && tenth > 0 ? tenth / 10 - 273.15 : Number(plain) - 273.15
      if (!Number.isFinite(celsius)) continue
      if (celsius >= 20 && celsius <= 110) candidates.push(celsius)
    }
    if (candidates.length > 0) value = Math.max(...candidates)
  } catch (error) {
    logger.warn('读取 ACPI 热区温度失败:', error instanceof Error ? error.message : String(error))
  }
  cache = { at: Date.now(), value }
  if (value !== undefined) logger.info(`ACPI 热区温度: ${value.toFixed(1)}°C`)
  return value
}

/** 清空缓存（切换数据源或重新探测时用） */
export function resetAcpiCache(): void {
  cache = null
}
