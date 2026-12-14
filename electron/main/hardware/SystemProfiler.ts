import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { promisify } from 'node:util'
import type { DataSourceId, GpuTier, SystemProfile } from '../../shared/types'
import { logger } from '../utils/logger'
import { nvml } from './native/NvmlBindings'
import { recordDiagnosis } from './SensorDiagnosis'

const execFileAsync = promisify(execFile)

/**
 * 本机硬件自动识别。
 *
 * 数据来源全部为只读、零安装：
 * - CPU / 内存 / 显卡型号 / 显示器 / 系统版本：PowerShell CIM（Win32_*）
 * - NVIDIA 驱动能力：NVML（nvml.dll）实际初始化结果
 * - AMD 驱动能力：atiadlxx.dll 是否存在
 * - LibreHardwareMonitor：WMI 命名空间是否可查询
 *
 * 识别失败时返回「未知」档位而不是抛错，保证应用永远能启动。
 */

interface RawGpu {
  Name?: string
  Driver?: string
  VramBytes?: number
}

interface RawProbe {
  ok?: boolean
  reason?: string
  osCaption?: string
  osBuild?: string
  cpuName?: string
  cpuCores?: number
  cpuThreads?: number
  cpuMaxClockMHz?: number
  ramGB?: number
  displays?: number
  lhmRunning?: boolean
  lhmNamespace?: boolean
  lhmSensors?: number
  lhmTempUsable?: boolean
  lhmCpuChannel?: boolean
  lhmGpuChannel?: boolean
  gpus?: RawGpu[]
}

const PS_SCRIPT = [
  '$ErrorActionPreference = "SilentlyContinue"',
  'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }',
  '$OutputEncoding = [System.Text.Encoding]::UTF8',
  'try {',
  '  $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop',
  '  $cs = Get-CimInstance Win32_ComputerSystem',
  '  $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1',
  '  $regPath = "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0000"',
  '  $regVram = 0',
  '  try { $v = (Get-ItemProperty -Path $regPath -Name "HardwareInformation.qwMemorySize" -ErrorAction Stop)."HardwareInformation.qwMemorySize"; if ($v) { $regVram = [double]$v } } catch { }',
  '  $gpus = @()',
  '  $idx = 0',
  '  foreach ($g in (Get-CimInstance Win32_VideoController)) {',
  '    $vram = 0',
  '    if ($g.AdapterRAM) { $vram = [double]$g.AdapterRAM }',
  '    if ($idx -eq 0 -and $regVram -gt $vram) { $vram = $regVram }',
  '    $gpus += [pscustomobject]@{',
  '      Name = [string]$g.Name',
  '      Driver = [string]$g.DriverVersion',
  '      VramBytes = $vram',
  '    }',
  '    $idx = $idx + 1',
  '  }',
  '  $lhm = $false',
  '  $lhmNamespace = $false',
  '  $lhmSensors = 0',
  // 注意：命名空间能查通不代表 LHM 在跑。LHM 退出后命名空间会留在 WMI 仓库里，
  // 但 Sensor 实例数为 0；只有实例数 > 0 才算「真的在线」。
  '  try { $lhmItems = @(Get-CimInstance -Namespace "root/LibreHardwareMonitor" -ClassName Sensor -ErrorAction Stop); $lhmNamespace = $true; $lhmSensors = $lhmItems.Count } catch { $lhmNamespace = $false; $lhmSensors = 0 }',
  '  if ($lhmSensors -gt 0) { $lhm = $true }',
  // 有传感器实例还不够：未提权时温度通道会全部返回 0，必须看有没有真的读到温度
  '  $lhmTempUsable = $false',
  '  $lhmCpuChannel = $false',
  '  $lhmGpuChannel = $false',
  '  foreach ($s in $lhmItems) {',
  '    if ([string]$s.SensorType -ne "Temperature") { continue }',
  '    $id = [string]$s.Identifier',
  '    if ($id -match "cpu") { $lhmCpuChannel = $true }',
  '    if ($id -match "gpu") { $lhmGpuChannel = $true }',
  // 只认 CPU/GPU 温度：NVMe 温度不需要管理员权限也能读到，拿它当「温度可读」会误判
  '    if ($id -notmatch "cpu" -and $id -notmatch "gpu") { continue }',
  '    try { $tv = [double]$s.Value; if ($tv -gt 0 -and $tv -le 150) { $lhmTempUsable = $true } } catch { }',
  '  }',
  '  @{',
  '    ok = $true',
  '    osCaption = [string]$os.Caption',
  '    osBuild = [string]($os.Caption + " " + $os.BuildNumber)',
  '    cpuName = [string]$cpu.Name',
  '    cpuCores = [int]$cpu.NumberOfCores',
  '    cpuThreads = [int]$cpu.NumberOfLogicalProcessors',
  '    cpuMaxClockMHz = [int]$cpu.MaxClockSpeed',
  '    ramGB = [math]::Round(([double]$cs.TotalPhysicalMemory) / 1GB, 1)',
  '    displays = [int](@(Get-CimInstance Win32_DesktopMonitor).Count)',
  '    lhmRunning = $lhm',
  '    lhmNamespace = $lhmNamespace',
  '    lhmSensors = [int]$lhmSensors',
  '    lhmTempUsable = $lhmTempUsable',
  '    lhmCpuChannel = $lhmCpuChannel',
  '    lhmGpuChannel = $lhmGpuChannel',
  '    gpus = $gpus',
  '  } | ConvertTo-Json -Compress -Depth 5',
  '} catch {',
  '  @{ ok = $false; reason = [string]$_.Exception.Message } | ConvertTo-Json -Compress',
  '}'
].join('\n')

/** 判断 CPU 厂商 */
export function cpuVendorOf(name: string): SystemProfile['cpu']['vendor'] {
  if (/intel|core\s*i\d|xEON|Pentium|Celeron/i.test(name)) return 'intel'
  if (/amd|ryzen|athlon|threadripper|EPYC/i.test(name)) return 'amd'
  return 'other'
}

/** 判断 GPU 厂商 */
export function gpuVendorOf(name: string): SystemProfile['gpu']['vendor'] {
  if (/nvidia|geforce|rtx|gtx|quadro|tesla/i.test(name)) return 'nvidia'
  if (/amd|radeon|firepro|instinct/i.test(name)) return 'amd'
  if (/intel|arc|iris|uhd|hd graphics/i.test(name)) return 'intel'
  return 'other'
}

/** 是否为核显：Intel 的 UHD/Iris/HD Graphics、AMD 的 Radeon Graphics / Vega 系列 */
export function isIntegratedGpu(name: string): boolean {
  if (/intel/i.test(name) && /(uhd|iris|hd)\s*graphics/i.test(name)) return true
  if (/(radeon|vega).*(graphics)/i.test(name) && !/\brx\b|\bpro\b|xt|firepro|instinct/i.test(name)) return true
  return false
}

/** 按显存 + 型号归类的档位，用于安全阈值与风扇曲线 */
export function gpuTierOf(name: string, vramGB: number, integrated: boolean): GpuTier {
  if (integrated) return 'entry'
  if (/rtx\s*(4090|4080|5090|5080)|rx\s*(7900\s*xtx|7900\s*xt|9070)/i.test(name)) return 'flagship'
  if (/rtx\s*(4070|3080|3090|5070|2080)|rx\s*(7800|6900|6800)/i.test(name)) return 'high'
  if (vramGB >= 16) return 'flagship'
  if (vramGB >= 12) return 'high'
  if (vramGB >= 8) return 'mainstream'
  if (vramGB > 0) return 'entry'
  return 'unknown'
}

/** 是否为低功耗移动平台 */
function isMobileCpu(name: string): boolean {
  return /\b\d{4}\s*(u|h|hs|p|hx)\b/i.test(name) || /mobile|ultra\s*\d+\s*(u|h)/i.test(name)
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

async function readWindowsHardware(): Promise<RawProbe | null> {
  if (process.platform !== 'win32') return null
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT],
      { timeout: 15000, maxBuffer: 2 * 1024 * 1024, windowsHide: true }
    )
    const text = stdout.trim()
    if (!text) return { ok: false, reason: 'PowerShell 未返回数据' }
    return JSON.parse(text) as RawProbe
  } catch (error) {
    logger.warn('硬件识别（CIM）失败:', error instanceof Error ? error.message : String(error))
    return { ok: false, reason: '无法通过 PowerShell 读取硬件信息' }
  }
}

/** 传感器组件的探测结果：在线 ≠ 命名空间存在，也 ≠ 温度可读 */
interface LhmProbeState {
  online: boolean
  namespace: boolean
  sensors: number
  /** 真的读到有效温度 */
  tempUsable: boolean
  cpuChannel: boolean
  gpuChannel: boolean
  /** 有温度通道但值恒为 0：组件缺管理员权限 */
  needsElevation: boolean
}

/** 推理出建议的数据源与依据 */
function decideSource(
  gpu: SystemProfile['gpu'],
  nvmlAvailable: boolean,
  nvmlReason: string,
  adlDllPresent: boolean,
  lhm: LhmProbeState
): { source: DataSourceId; reason: string } {
  if (gpu.vendor === 'nvidia' && !gpu.integrated) {
    if (nvmlAvailable) {
      return { source: 'nvml', reason: `检测到 NVIDIA ${gpu.name}，NVML 驱动接口可用，可读取真实温度/功耗/风扇` }
    }
    return { source: 'native', reason: `检测到 NVIDIA ${gpu.name}，但 NVML 不可用（${nvmlReason}），先用系统级 CPU/内存数据` }
  }
  // 只有真的查到传感器实例，才推荐切到 lhm —— 否则会丢掉 ADL 提供的 GPU 占用/频率
  if (lhm.online && lhm.tempUsable) {
    return { source: 'lhm', reason: `LibreHardwareMonitor 的 WMI 传感器已在线（${lhm.sensors} 个），可读取 CPU/GPU 温度与功耗` }
  }
  if (lhm.needsElevation) {
    return {
      source: 'native',
      reason: `LibreHardwareMonitor 在线（${lhm.sensors} 个传感器），但缺少管理员权限，温度恒为 0：先保留本机系统数据源，授权后温度才会补齐`
    }
  }
  const stale = lhm.namespace ? '（WMI 命名空间存在但没有传感器实例，传感器进程未运行）' : ''
  if (adlDllPresent) {
    return { source: 'native', reason: `检测到 AMD 显示适配器（${gpu.name}），通过 ADL 读取占用与频率；温度需内置温度组件${stale}` }
  }
  return { source: 'native', reason: `使用系统级真实数据（CPU 占用/频率、内存），无需额外安装${stale}` }
}

/** 基于实测可读指标生成解锁建议 */
function buildHints(
  readable: ReadonlySet<string>,
  profile: Pick<SystemProfile, 'gpu' | 'recommendedSource'>,
  lhm: LhmProbeState
): string[] {
  const hints: string[] = []
  // 「有没有传感器」「读不读得到」是两件事：未提权时传感器上百个、温度恒为 0
  const sensorNote = lhm.needsElevation
    ? '内置温度组件的温度通道读数为 0：可能是组件缺管理员权限，也可能是内核驱动被系统拦下 —— 在「设置 → 温度传感器」查看具体原因。'
    : lhm.tempUsable
      ? '内置温度组件已在线，但这块显卡没有暴露该温度通道（多数核显与部分驱动不上报温度）。'
      : lhm.online
        ? '内置温度组件已在线，但温度通道尚未上报有效值，可稍等几秒或点「立即重新识别并配置」。'
        : lhm.namespace
          ? '内置温度组件的 WMI 命名空间存在但没有传感器实例：进程未运行或未提权，重新启用一次即可。'
          : '温度需要读取主板/显卡传感器，CorePulse 会内置部署对应的传感器组件（首次弹一次管理员授权）。'
  if (!readable.has('gpuTemp')) {
    hints.push(
      profile.gpu.vendor === 'nvidia'
        ? `GPU 温度当前读不到：确认 NVIDIA 驱动正常（NVML 数据源）；若已是 NVML，请以管理员身份运行。${sensorNote}`
        : `GPU 温度当前读不到：AMD 核显/部分驱动不通过 ADL 上报温度。${sensorNote}`
    )
  }
  if (!readable.has('cpuTemp')) {
    hints.push(`CPU 温度读不到：操作系统不提供该值，只能由传感器组件读取。${sensorNote}`)
  }
  if (!readable.has('fps')) {
    hints.push('帧率需要 PresentMon 这类 ETW 采集器（尚未接入），因此显示 -- 属正常，其余指标均为真实值。')
  }
  return hints
}

/**
 * 识别本机硬件并给出建议数据源。
 * 同时会实际初始化 NVML，因此其可用性是真实结果而非猜测。
 */
export async function detectSystemProfile(): Promise<SystemProfile> {
  const raw = await readWindowsHardware()

  // 只有一个真实 GPU 需要展示：优先独立显卡，其次第一个适配器
  const gpuList = (raw?.gpus ?? []).filter((g) => (g.Name ?? '').length > 0)
  const discrete = gpuList.find((g) => !isIntegratedGpu(g.Name ?? ''))
  const chosen = discrete ?? gpuList[0]

  const gpuName = chosen?.Name ?? '未检测到显卡'
  const gpuVendor = gpuVendorOf(gpuName)
  const integrated = chosen ? isIntegratedGpu(gpuName) : true
  const vramBytes = chosen?.VramBytes ?? 0
  const vramGB = vramBytes > 0 ? round(vramBytes / 1024 ** 3, 0) : 0
  const tier = gpuTierOf(gpuName, vramGB, integrated)

  const cpuName = raw?.cpuName ?? '未知处理器'
  const cpu = {
    name: cpuName.replace(/\s+/g, ' ').trim(),
    vendor: cpuVendorOf(cpuName),
    cores: raw?.cpuCores ?? 0,
    threads: raw?.cpuThreads ?? 0,
    maxClockGHz: raw?.cpuMaxClockMHz ? round(raw.cpuMaxClockMHz / 1000, 2) : 0,
    mobile: isMobileCpu(cpuName)
  }

  const nvmlStatus = nvml.status()
  const adlDllPresent = checkAdlPresent()
  const lhm: LhmProbeState = {
    online: raw?.lhmRunning === true,
    namespace: raw?.lhmNamespace === true,
    sensors: raw?.lhmSensors ?? 0,
    tempUsable: raw?.lhmTempUsable === true,
    cpuChannel: raw?.lhmCpuChannel === true,
    gpuChannel: raw?.lhmGpuChannel === true,
    needsElevation:
      raw?.lhmRunning === true &&
      raw?.lhmTempUsable !== true &&
      (raw?.lhmCpuChannel === true || raw?.lhmGpuChannel === true)
  }
  recordDiagnosis({
    online: lhm.online,
    count: lhm.sensors,
    cpuChannel: lhm.cpuChannel,
    gpuChannel: lhm.gpuChannel,
    tempUsable: lhm.tempUsable,
    needsElevation: lhm.needsElevation
  })

  const gpuInfo: SystemProfile['gpu'] = {
    name: gpuName,
    vendor: gpuVendor,
    integrated,
    vramGB,
    tier,
    driverVersion: chosen?.Driver ?? ''
  }

  const { source, reason } = decideSource(gpuInfo, nvmlStatus.available, nvmlStatus.reason, adlDllPresent, lhm)

  const backendList = [
    {
      id: 'nvml',
      name: 'NVIDIA NVML（驱动层）',
      available: nvmlStatus.available && gpuVendor === 'nvidia',
      reason: nvmlStatus.available
        ? (gpuVendor === 'nvidia' ? nvmlStatus.reason : '本机无 NVIDIA 显卡，不需要')
        : nvmlStatus.reason
    },
    {
      id: 'adl',
      name: 'AMD ADL（驱动层）',
      available: adlDllPresent && gpuVendor === 'amd',
      reason: !adlDllPresent
        ? '未找到 atiadlxx.dll'
        : (gpuVendor === 'amd' ? 'atiadlxx.dll 已找到' : '本机无 AMD 显卡，不需要')
    },
    {
      id: 'lhm',
      name: 'LibreHardwareMonitor（WMI 传感器）',
      available: lhm.online,
      reason: lhm.online
        ? lhm.needsElevation
          ? `WMI 传感器在线（${lhm.sensors} 个），但缺管理员权限，温度恒为 0`
          : `WMI 传感器在线（${lhm.sensors} 个）${lhm.tempUsable ? '' : '，温度通道未上报有效值'}`
        : lhm.namespace
          ? '命名空间存在但查不到传感器实例：进程未运行或未提权'
          : '未检测到运行的 LibreHardwareMonitor 或未开启 WMI'
    },
    {
      id: 'native',
      name: '本机系统（操作系统计数器）',
      available: raw?.ok !== false,
      reason: raw?.ok === false ? (raw.reason ?? 'CIM 查询失败') : '系统计数器始终可用'
    }
  ]

  const osText = raw?.osBuild ?? `${process.platform} ${process.arch}`

  // 指纹只包含稳定字段，避免内存占用等波动导致每次重启都误判为「硬件变化」
  const fingerprint = createHash('sha1')
    .update([cpu.name, gpuName, String(vramGB), String(raw?.ramGB ?? 0), osText].join('|'))
    .digest('hex')
    .slice(0, 16)

  const profile: SystemProfile = {
    fingerprint,
    detectedAt: Date.now(),
    cpu,
    gpu: gpuInfo,
    ramGB: raw?.ramGB ?? 0,
    displays: Math.max(1, raw?.displays ?? 1),
    os: osText,
    backends: backendList,
    recommendedSource: source,
    reason,
    readableMetrics: [],
    hints: []
  }

  profile.hints = buildHints(new Set<string>(), profile, lhm)
  logger.info(`硬件识别：${cpu.name} / ${gpuName} / ${profile.ramGB}GB / 建议数据源 ${source}`)
  return profile
}

function checkAdlPresent(): boolean {
  const candidates = ['atiadlxx.dll', 'amdadlx64.dll']
  for (const name of candidates) {
    try {
      if (fs.existsSync(name)) return true
    } catch { /* 忽略 */ }
  }
  if (process.platform === 'win32') {
    const system32 = process.env.SystemRoot ? `${process.env.SystemRoot}\\System32` : 'C:\\Windows\\System32'
    return fs.existsSync(`${system32}\\atiadlxx.dll`)
  }
  return false
}

