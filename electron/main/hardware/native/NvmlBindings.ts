import type { BackendCapabilities, BackendStatus } from '../../../shared/types'
import { logger } from '../../utils/logger'

/**
 * NVML（NVIDIA Management Library）原生绑定。
 *
 * 设计原则：
 * - 全部调用惰性初始化且包裹 try/catch；无 NVIDIA 驱动 / 无权限时绝不使主进程崩溃。
 * - 只读监控（温度/占用/风扇/功耗/频率/显存）无需管理员权限。
 * - 写入类（功耗墙/风扇/VF 偏移）由 TuningBackend 在取得用户确认后调用，通常需管理员权限。
 * - 不触碰 VBIOS / 固件；所有设置重启后由驱动恢复默认。
 *
 * 参考：NVIDIA NVML API Reference（公开文档）。函数签名以 nvml.h 为准。
 */

type NvmlLib = ReturnType<typeof import('koffi')['load']>

interface NvmlFunctions {
  init: (...args: unknown[]) => number
  shutdown: (...args: unknown[]) => number
  getCount: (count: number[]) => number
  getHandleByIndex: (index: number, handle: unknown[]) => number
  getName: (handle: unknown, name: Buffer, length: number) => number
  getTemperature: (handle: unknown, sensor: number, temp: number[]) => number
  getUtilization: (handle: unknown, util: { gpu: number; memory: number }) => number
  getFanSpeed: (handle: unknown, fan: number, speed: number[]) => number
  getNumFans: (handle: unknown, count: number[]) => number
  getPowerUsage: (handle: unknown, mw: number[]) => number
  getPowerLimit: (handle: unknown, mw: number[]) => number
  setPowerLimit: (handle: unknown, mw: number) => number
  getClock: (handle: unknown, type: number, mhz: number[]) => number
  getMemory: (handle: unknown, info: { total: number; free: number; used: number }) => number
  setFanSpeed: (handle: unknown, fan: number, speed: number) => number
  setDefaultFanSpeed: (handle: unknown, fan: number) => number
  setCoreOffset: (handle: unknown, offsetKhz: number) => number
  setMemOffset: (handle: unknown, offsetKhz: number) => number
  getCoreOffset: (handle: unknown, offset: number[]) => number
  getMemOffset: (handle: unknown, offset: number[]) => number
  resetCoreOffset: (handle: unknown) => number
  resetMemOffset: (handle: unknown) => number
  getDriverVersion: (buf: Buffer, length: number) => number
  errorString: (code: number) => string
}

const NVML_SUCCESS = 0
const NVML_TEMPERATURE_GPU = 0
const NVML_CLOCK_SM = 0 // 图形/核心时钟
const NVML_CLOCK_MEM = 2

/** Windows 上 nvml.dll 的常见位置（按优先级） */
const CANDIDATE_PATHS = [
  'nvml.dll',
  'C:\\Windows\\System32\\nvml.dll',
  'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvml.dll'
]

export interface GpuReading {
  name: string
  tempC: number
  gpuLoadPct: number
  memLoadPct: number
  fanPct: number
  powerW: number
  coreClockMHz: number
  memClockMHz: number
  vramUsedPct: number
}

export interface GpuTuningSnapshot {
  powerLimitW: number | null
  coreOffsetMHz: number | null
  memOffsetMHz: number | null
}

export class NvmlBindings {
  private lib: NvmlLib | null = null
  private fn: NvmlFunctions | null = null
  private initialized = false
  private handles: unknown[] = []
  private lastError = ''
  private probeResult: BackendStatus | null = null

  /** 惰性初始化。返回是否可用。多次调用安全。 */
  init(): boolean {
    if (this.initialized) return this.handles.length > 0 || this.probeResult?.available === true
    this.initialized = true

    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const koffi = require('koffi') as typeof import('koffi')
      let loaded: NvmlLib | null = null
      let loadError = ''
      for (const candidate of CANDIDATE_PATHS) {
        try {
          loaded = koffi.load(candidate)
          break
        } catch (error) {
          loadError = error instanceof Error ? error.message : String(error)
        }
      }
      if (!loaded) {
        // 原始 koffi 报错（英文 + 系统消息）对用户没有意义，转成可操作的结论
        throw new Error(/shared library|找不到|not found|cannot open/i.test(loadError)
          ? '未找到 nvml.dll：本机未安装 NVIDIA 显卡或驱动，无需使用 NVML 数据源'
          : `无法加载 nvml.dll：${loadError}`)
      }
      this.lib = loaded

      // 注册结构体类型（后续函数签名按名称引用）
      koffi.struct('nvmlUtilization_t', { gpu: 'uint', memory: 'uint' })
      koffi.struct('nvmlMemory_t', { total: 'uint64', free: 'uint64', used: 'uint64' })

      this.fn = {
        init: loaded.func('int nvmlInit_v2()'),
        shutdown: loaded.func('int nvmlShutdown()'),
        getCount: loaded.func('int nvmlDeviceGetCount_v2(int *count)'),
        getHandleByIndex: loaded.func('int nvmlDeviceGetHandleByIndex_v2(unsigned int index, void **handle)'),
        getName: loaded.func('int nvmlDeviceGetName(void *handle, char *name, unsigned int length)'),
        getTemperature: loaded.func('int nvmlDeviceGetTemperature(void *handle, int sensor, unsigned int *temp)'),
        getUtilization: loaded.func('int nvmlDeviceGetUtilizationRates(void *handle, nvmlUtilization_t *util)'),
        getFanSpeed: loaded.func('int nvmlDeviceGetFanSpeed_v2(void *handle, unsigned int fan, unsigned int *speed)'),
        getNumFans: loaded.func('int nvmlDeviceGetNumFans(void *handle, unsigned int *count)'),
        getPowerUsage: loaded.func('int nvmlDeviceGetPowerUsage(void *handle, unsigned int *mw)'),
        getPowerLimit: loaded.func('int nvmlDeviceGetEnforcedPowerLimit(void *handle, unsigned int *mw)'),
        setPowerLimit: loaded.func('int nvmlDeviceSetPowerManagementLimit(void *handle, unsigned int mw)'),
        getClock: loaded.func('int nvmlDeviceGetClockInfo(void *handle, int type, unsigned int *mhz)'),
        getMemory: loaded.func('int nvmlDeviceGetMemoryInfo(void *handle, nvmlMemory_t *info)'),
        setFanSpeed: loaded.func('int nvmlDeviceSetFanSpeed_v2(void *handle, unsigned int fan, unsigned int speed)'),
        setDefaultFanSpeed: loaded.func('int nvmlDeviceSetDefaultFanSpeed_v2(void *handle, unsigned int fan)'),
        setCoreOffset: loaded.func('int nvmlDeviceSetGpcClkVfOffset(void *handle, int offsetKhz)'),
        setMemOffset: loaded.func('int nvmlDeviceSetMemClkVfOffset(void *handle, int offsetKhz)'),
        getCoreOffset: loaded.func('int nvmlDeviceGetGpcClkVfOffset(void *handle, int *offsetKhz)'),
        getMemOffset: loaded.func('int nvmlDeviceGetMemClkVfOffset(void *handle, int *offsetKhz)'),
        resetCoreOffset: loaded.func('int nvmlDeviceResetGpcClkVfOffset(void *handle)'),
        resetMemOffset: loaded.func('int nvmlDeviceResetMemClkVfOffset(void *handle)'),
        getDriverVersion: loaded.func('int nvmlSystemGetDriverVersion(char *version, unsigned int length)'),
        errorString: loaded.func('const char *nvmlErrorString(int result)')
      }

      const rc = this.fn.init()
      if (rc !== NVML_SUCCESS) throw new Error(`nvmlInit_v2 失败：${this.err(rc)}`)

      const count = [0]
      const crc = this.fn.getCount(count)
      if (crc !== NVML_SUCCESS) throw new Error(`nvmlDeviceGetCount 失败：${this.err(crc)}`)
      if (count[0] <= 0) throw new Error('未检测到 NVIDIA GPU')

      this.handles = []
      for (let i = 0; i < count[0]; i++) {
        const handle: unknown[] = [null]
        const hrc = this.fn.getHandleByIndex(i, handle)
        if (hrc === NVML_SUCCESS && handle[0]) this.handles.push(handle[0])
      }
      if (!this.handles.length) throw new Error('无法获取 NVIDIA GPU 句柄')

      const driverBuf = Buffer.alloc(80)
      let driver = '未知'
      try {
        if (this.fn.getDriverVersion(driverBuf, driverBuf.length) === NVML_SUCCESS) {
          driver = driverBuf.toString('utf8').split('\0')[0]
        }
      } catch { /* 忽略 */ }

      logger.info(`NVML 初始化成功：${this.handles.length} 张 GPU，驱动 ${driver}`)
      this.probeResult = this.buildStatus(true, `驱动 ${driver} · ${this.handles.length} 张 GPU`)
      return true
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      logger.warn('NVML 不可用：', this.lastError)
      this.probeResult = this.buildStatus(false, this.lastError)
      // 清理半初始化状态
      try { this.fn?.shutdown() } catch { /* 忽略 */ }
      this.fn = null
      this.lib = null
      this.handles = []
      return false
    }
  }

  private buildStatus(available: boolean, details: string): BackendStatus {
    const capabilities: BackendCapabilities = {
      monitorGpu: available,
      setFan: available,
      setPowerLimit: available,
      setCoreOffset: available,
      setMemOffset: available
    }
    return {
      id: 'nvml',
      name: 'NVIDIA NVML（驱动层）',
      available,
      reason: available ? '驱动已就绪' : this.lastError,
      capabilities,
      details
    }
  }

  status(): BackendStatus {
    if (!this.probeResult) this.init()
    return this.probeResult ?? this.buildStatus(false, this.lastError || '未初始化')
  }

  /** 读取主 GPU 的真实遥测数据 */
  read(index = 0): GpuReading {
    if (!this.fn || !this.handles.length) {
      throw new Error(`NVML 未初始化：${this.lastError}`)
    }
    const f = this.fn
    const h = this.handles[Math.min(index, this.handles.length - 1)]
    const ok = (rc: number, label: string): void => {
      if (rc !== NVML_SUCCESS) throw new Error(`${label} 失败：${this.err(rc)}`)
    }

    const nameBuf = Buffer.alloc(256)
    ok(f.getName(h, nameBuf, nameBuf.length), '读取 GPU 名称')

    const temp = [0]
    ok(f.getTemperature(h, NVML_TEMPERATURE_GPU, temp), '读取温度')

    const util = { gpu: 0, memory: 0 }
    ok(f.getUtilization(h, util), '读取占用率')

    const fanCount = [0]
    let fanPct = 0
    if (f.getNumFans(h, fanCount) === NVML_SUCCESS && fanCount[0] > 0) {
      const speed = [0]
      if (f.getFanSpeed(h, 0, speed) === NVML_SUCCESS) fanPct = speed[0]
    }

    const mw = [0]
    let powerW = 0
    if (f.getPowerUsage(h, mw) === NVML_SUCCESS) powerW = mw[0] / 1000

    const core = [0]
    const memClock = [0]
    if (f.getClock(h, NVML_CLOCK_SM, core) === NVML_SUCCESS) { /* 核心时钟 */ }
    if (f.getClock(h, NVML_CLOCK_MEM, memClock) === NVML_SUCCESS) { /* 显存时钟 */ }

    const memory = { total: 0, free: 0, used: 0 }
    let vramUsedPct = 0
    if (f.getMemory(h, memory) === NVML_SUCCESS && memory.total > 0) {
      vramUsedPct = (memory.used / memory.total) * 100
    }

    return {
      name: nameBuf.toString('utf8').split('\0')[0] || 'NVIDIA GPU',
      tempC: temp[0],
      gpuLoadPct: util.gpu,
      memLoadPct: util.memory,
      fanPct,
      powerW,
      coreClockMHz: core[0],
      memClockMHz: memClock[0],
      vramUsedPct
    }
  }

  /** 读取当前调校状态（功耗墙、核心/显存偏移），用于回滚前快照 */
  tuningSnapshot(index = 0): GpuTuningSnapshot {
    if (!this.fn || !this.handles.length) throw new Error('NVML 未初始化')
    const f = this.fn
    const h = this.handles[Math.min(index, this.handles.length - 1)]
    const result: GpuTuningSnapshot = { powerLimitW: null, coreOffsetMHz: null, memOffsetMHz: null }

    const limit = [0]
    if (f.getPowerLimit(h, limit) === NVML_SUCCESS && limit[0] > 0) result.powerLimitW = limit[0] / 1_000_000

    const core = [0]
    if (f.getCoreOffset(h, core) === NVML_SUCCESS) result.coreOffsetMHz = core[0] / 1000

    const mem = [0]
    if (f.getMemOffset(h, mem) === NVML_SUCCESS) result.memOffsetMHz = mem[0] / 1000

    return result
  }

  setPowerLimitW(watts: number, index = 0): void {
    if (!this.fn || !this.handles.length) throw new Error('NVML 未初始化')
    const h = this.handles[Math.min(index, this.handles.length - 1)]
    const mw = Math.round(watts * 1_000_000) // NVML 功耗墙单位为毫瓦
    const rc = this.fn.setPowerLimit(h, mw)
    if (rc !== NVML_SUCCESS) throw new Error(`设置功耗墙失败：${this.err(rc)}（通常需要管理员权限）`)
  }

  setFanPercent(pct: number, index = 0): void {
    if (!this.fn || !this.handles.length) throw new Error('NVML 未初始化')
    const h = this.handles[Math.min(index, this.handles.length - 1)]
    const fanCount = [0]
    this.fn.getNumFans(h, fanCount)
    const fans = Math.max(1, fanCount[0])
    for (let i = 0; i < fans; i++) {
      const rc = this.fn.setFanSpeed(h, i, Math.round(pct))
      if (rc !== NVML_SUCCESS) throw new Error(`设置风扇失败：${this.err(rc)}（通常需要管理员权限与手动风扇策略）`)
    }
  }

  restoreDefaultFan(index = 0): void {
    if (!this.fn || !this.handles.length) return
    const h = this.handles[Math.min(index, this.handles.length - 1)]
    const fanCount = [0]
    this.fn.getNumFans(h, fanCount)
    for (let i = 0; i < Math.max(1, fanCount[0]); i++) {
      try { this.fn.setDefaultFanSpeed(h, i) } catch { /* 忽略 */ }
    }
  }

  setCoreOffsetMHz(mhz: number, index = 0): void {
    if (!this.fn || !this.handles.length) throw new Error('NVML 未初始化')
    const h = this.handles[Math.min(index, this.handles.length - 1)]
    const rc = this.fn.setCoreOffset(h, Math.round(mhz * 1000))
    if (rc !== NVML_SUCCESS) throw new Error(`设置核心偏移失败：${this.err(rc)}（该 API 已弃用，可能需要管理员权限）`)
  }

  setMemOffsetMHz(mhz: number, index = 0): void {
    if (!this.fn || !this.handles.length) throw new Error('NVML 未初始化')
    const h = this.handles[Math.min(index, this.handles.length - 1)]
    const rc = this.fn.setMemOffset(h, Math.round(mhz * 1000))
    if (rc !== NVML_SUCCESS) throw new Error(`设置显存偏移失败：${this.err(rc)}（该 API 已弃用，可能需要管理员权限）`)
  }

  resetOffsets(index = 0): void {
    if (!this.fn || !this.handles.length) return
    const h = this.handles[Math.min(index, this.handles.length - 1)]
    try { this.fn.resetCoreOffset(h) } catch { /* 忽略 */ }
    try { this.fn.resetMemOffset(h) } catch { /* 忽略 */ }
  }

  shutdown(): void {
    if (this.fn && this.initialized) {
      try { this.fn.shutdown() } catch { /* 忽略 */ }
    }
    this.fn = null
    this.lib = null
    this.handles = []
    this.initialized = false
  }

  private err(code: number): string {
    try {
      const msg = this.fn?.errorString(code)
      return msg && msg !== 'Unknown Error' ? `${code} - ${msg}` : String(code)
    } catch {
      return String(code)
    }
  }
}

/** 进程级单例 */
export const nvml = new NvmlBindings()
