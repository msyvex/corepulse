import type { BackendCapabilities } from '../../../shared/types'
import { logger } from '../../utils/logger'

/**
 * ADL（AMD Display Library）原生绑定。
 *
 * 设计原则与 NVML 绑定一致：
 * - 惰性初始化，全部调用包裹 try/catch；无 AMD 显卡 / 无驱动时绝不使主进程崩溃。
 * - 只读监控（占用/频率/温度/风扇）。温度与风扇在核显（APU）上通常返回 NOT_SUPPORTED(-100)，
 *   此时返回 null，由上层显示「--」，绝不伪造数据。
 * - 不提供写入能力：ADL Overdrive5 的调校接口对 APU 无效、对独显风险高，本项目暂不暴露。
 *
 * 参考：AMD ADL SDK 头文件 adl_sdk.h / adl_structures.h（公开文档）。
 */

type AdlLib = ReturnType<typeof import('koffi')['load']>

/** ADL 返回码：0 成功，-100 不支持，其余为通用错误 */
const ADL_OK = 0
const ADL_ERR_NOT_SUPPORTED = -100

const CANDIDATE_PATHS = ['atiadlxx.dll', 'C:\\Windows\\System32\\atiadlxx.dll', 'amdadlx64.dll']

export interface AdlReading {
  adapterName: string
  gpuLoadPct: number | null
  coreClockMHz: number | null
  memClockMHz: number | null
  tempC: number | null
  fanPct: number | null
}

interface AdlAdapter {
  index: number
  name: string
}

export class AdlBindings {
  private lib: AdlLib | null = null
  private fn: {
    create: (cb: unknown, enumConnected: number) => number
    destroy: () => number
    adapterCount: (out: number[]) => number
    adapterInfoGet: (ptr: unknown, size: number) => number
    adapterActive: (index: number, out: number[]) => number
    temperature: (index: number, thermal: number, out: unknown) => number
    activity: (index: number, out: unknown) => number
    fanSpeed: (index: number, thermal: number, out: unknown) => number
  } | null = null

  private koffi: typeof import('koffi') | null = null
  private adapter: AdlAdapter | null = null
  private structs: {
    info: unknown
    infoSize: number
    temperature: unknown
    temperatureSize: number
    activity: unknown
    activitySize: number
    fan: unknown
    fanSize: number
  } | null = null

  private initialized = false
  private lastError = ''
  /** 保留 ADL 申请的内存指针，避免被 GC 回收导致驱动侧访问非法地址 */
  private readonly keepAlive: unknown[] = []

  get available(): boolean {
    return this.adapter !== null
  }

  get error(): string {
    return this.lastError
  }

  get adapterName(): string {
    return this.adapter?.name ?? 'AMD GPU'
  }

  get capabilities(): BackendCapabilities {
    // ADL 只用于监控；调校能力一律为 false
    return {
      monitorGpu: this.available,
      setFan: false,
      setPowerLimit: false,
      setCoreOffset: false,
      setMemOffset: false
    }
  }

  init(): boolean {
    if (this.initialized) return this.available
    this.initialized = true

    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const koffi = require('koffi') as typeof import('koffi')
      this.koffi = koffi

      let loaded: AdlLib | null = null
      let loadError = ''
      for (const candidate of CANDIDATE_PATHS) {
        try {
          loaded = koffi.load(candidate)
          break
        } catch (error) {
          loadError = error instanceof Error ? error.message : String(error)
        }
      }
      if (!loaded) throw new Error(`无法加载 atiadlxx.dll：${loadError}`)
      this.lib = loaded

      // ADL 需要一个内存分配回调；用 koffi.alloc 分配并长期持有
      koffi.proto('void *CorePulseAdlAlloc(size_t size)')
      const allocCb = (size: number): unknown => {
        const ptr = koffi.alloc('uint8', Math.max(size, 1))
        this.keepAlive.push(ptr)
        return ptr
      }

      const infoStruct = koffi.struct('CorePulseAdapterInfo', {
        iSize: 'int',
        iAdapterIndex: 'int',
        strUDID: koffi.array('char', 256),
        iBusNumber: 'int',
        iDeviceNumber: 'int',
        iFunctionNumber: 'int',
        iVendorID: 'int',
        strAdapterName: koffi.array('char', 256),
        strDisplayName: koffi.array('char', 256),
        iPresent: 'int',
        iExist: 'int',
        strDriverPath: koffi.array('char', 256),
        strDriverPathExt: koffi.array('char', 256),
        strPNPString: koffi.array('char', 256),
        iOSDisplayIndex: 'int'
      })
      const tempStruct = koffi.struct('CorePulseAdlTemperature', { iSize: 'int', iTemperature: 'int' })
      const activityStruct = koffi.struct('CorePulseAdlActivity', {
        iSize: 'int',
        iEngineClock: 'int',
        iMemoryClock: 'int',
        iVddc: 'int',
        iActivityPercent: 'int',
        iCurrentPerformanceLevel: 'int',
        iCurrentBusSpeed: 'int',
        iCurrentBusLanes: 'int',
        iMaximumBusLanes: 'int',
        iReserved: 'int'
      })
      const fanStruct = koffi.struct('CorePulseAdlFan', { iSize: 'int', iSpeedType: 'int', iFanSpeed: 'int', iFlags: 'int' })

      this.structs = {
        info: infoStruct,
        infoSize: koffi.sizeof(infoStruct) as number,
        temperature: tempStruct,
        temperatureSize: koffi.sizeof(tempStruct) as number,
        activity: activityStruct,
        activitySize: koffi.sizeof(activityStruct) as number,
        fan: fanStruct,
        fanSize: koffi.sizeof(fanStruct) as number
      }

      this.fn = {
        create: loaded.func('int ADL_Main_Control_Create(CorePulseAdlAlloc *callback, int enumConnectedAdapters)'),
        destroy: loaded.func('int ADL_Main_Control_Destroy()'),
        adapterCount: loaded.func('int ADL_Adapter_NumberOfAdapters_Get(_Out_ int *lpNumAdapters)'),
        adapterInfoGet: loaded.func('int ADL_Adapter_AdapterInfo_Get(_Inout_ CorePulseAdapterInfo *lpInfo, int iInputSize)'),
        adapterActive: loaded.func('int ADL_Adapter_Active_Get(int iAdapterIndex, _Out_ int *lpStatus)'),
        temperature: loaded.func(
          'int ADL_Overdrive5_Temperature_Get(int iAdapterIndex, int iThermalControllerIndex, _Inout_ CorePulseAdlTemperature *lpTemperature)'
        ),
        activity: loaded.func('int ADL_Overdrive5_CurrentActivity_Get(int iAdapterIndex, _Inout_ CorePulseAdlActivity *lpActivity)'),
        fanSpeed: loaded.func(
          'int ADL_Overdrive5_FanSpeed_Get(int iAdapterIndex, int iThermalControllerIndex, _Inout_ CorePulseAdlFan *lpFanSpeedValue)'
        )
      }

      const rc = this.fn.create(allocCb, 1)
      if (rc !== ADL_OK) throw new Error(`ADL_Main_Control_Create 失败（返回码 ${rc}）`)

      const count = [0]
      if (this.fn.adapterCount(count) !== ADL_OK || count[0] <= 0) throw new Error('ADL 未检测到显示适配器')

      const { infoSize } = this.structs
      const buffer = koffi.alloc('uint8', infoSize * count[0])
      this.keepAlive.push(buffer)
      if (this.fn.adapterInfoGet(buffer, infoSize * count[0]) !== ADL_OK) throw new Error('ADL 适配器信息读取失败')

      // 同一物理 GPU 会因为多个显示输出重复出现，这里取第一个 active 的适配器
      for (let i = 0; i < count[0]; i++) {
        const decoded = koffi.decode(buffer, i * infoSize, infoStruct) as {
          iAdapterIndex: number
          strAdapterName: unknown
          iPresent: number
        }
        const active = [0]
        this.fn.adapterActive(i, active)
        const name = String(decoded.strAdapterName ?? '').split('\0')[0]
        if (active[0] === 1) {
          this.adapter = { index: decoded.iAdapterIndex ?? i, name: name || 'AMD GPU' }
          break
        }
      }
      if (!this.adapter) throw new Error('没有处于活动状态的 AMD 适配器')

      logger.info('ADL 初始化成功，适配器:', this.adapter.name)
      return true
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      logger.info('ADL 不可用:', this.lastError)
      this.adapter = null
      return false
    }
  }

  read(): AdlReading | null {
    if (!this.available) return null
    if (!this.fn || !this.structs || !this.koffi) return null

    const { index } = this.adapter as AdlAdapter
    const koffi = this.koffi

    const activity = {
      iSize: this.structs.activitySize,
      iEngineClock: 0,
      iMemoryClock: 0,
      iVddc: 0,
      iActivityPercent: 0,
      iCurrentPerformanceLevel: 0,
      iCurrentBusSpeed: 0,
      iCurrentBusLanes: 0,
      iMaximumBusLanes: 0,
      iReserved: 0
    }
    const activityRc = this.fn.activity(index, activity)

    const temperature = { iSize: this.structs.temperatureSize, iTemperature: 0 }
    const tempRc = this.fn.temperature(index, 0, temperature)

    const fan = { iSize: this.structs.fanSize, iSpeedType: 0, iFanSpeed: 0, iFlags: 0 }
    const fanRc = this.fn.fanSpeed(index, 0, fan)

    const okActivity = activityRc === ADL_OK
    const okTemp = tempRc === ADL_OK && temperature.iTemperature > 0
    const okFan = fanRc === ADL_OK && fan.iSpeedType === 1

    return {
      adapterName: this.adapterName,
      gpuLoadPct: okActivity ? clampPercent(activity.iActivityPercent) : null,
      coreClockMHz: okActivity && activity.iEngineClock > 0 ? Math.round(activity.iEngineClock / 100) : null,
      memClockMHz: okActivity && activity.iMemoryClock > 0 ? Math.round(activity.iMemoryClock / 100) : null,
      // 温度单位是 1/1000 摄氏度；APU 上常返回 NOT_SUPPORTED，此时保持 null
      tempC: okTemp ? Math.round(temperature.iTemperature / 1000) : null,
      // iSpeedType=1 表示百分比，否则是 RPM；界面统一按百分比展示，故仅接受百分比
      fanPct: okFan ? clampPercent(fan.iFanSpeed) : null
    }
  }

  /**
   * 释放 ADL 上下文。
   *
   * 注意：ADL_Main_Control_Create 在同一进程内只能成功一次，销毁后再初始化会返回
   * REINITIALIZATION 错误，表现为「GPU 占用/频率突然全是 --」。
   * 因此这里不做真正的销毁，上下文保留到进程退出由系统回收。
   */
  destroy(): void {
    // 故意留空：见上方说明
  }

  /** 供状态面板展示的说明文本 */
  describe(): string {
    if (this.available) return `ADL 可用（${this.adapterName}）`
    return this.lastError || '未检测到 AMD 显卡或驱动未安装 ADL'
  }
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

/** ADL 返回码含义（用于日志排查） */
export function adlResultText(rc: number): string {
  if (rc === ADL_OK) return '成功'
  if (rc === ADL_ERR_NOT_SUPPORTED) return '该功能在驱动/硬件上不受支持'
  return `返回码 ${rc}`
}

/**
 * 进程级单例：ADL 全局只能初始化一次，多个 NativeProvider 实例必须共用同一份上下文。
 * 与 NvmlBindings 的 nvml 单例保持一致的用法。
 */
export const adl = new AdlBindings()
