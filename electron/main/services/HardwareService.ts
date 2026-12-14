import type { HardwareSnapshot, MetricKey } from '../../shared/types'
import { METRIC_KEYS } from '../../shared/types'
import { ProviderRegistry } from '../hardware/ProviderRegistry'
import type { HardwareProvider } from '../hardware/provider'
import { logger } from '../utils/logger'
import type { ConfigService } from './ConfigService'

type SampleListener = (snapshot: HardwareSnapshot) => void

export class HardwareService {
  private readonly registry = new ProviderRegistry()
  private provider: HardwareProvider
  /**
   * 本机系统数据源实例（复用）。
   * AMD ADL 在同一进程内只能初始化一次，重复创建 AdlBindings 会返回 REINITIALIZATION 错误，
   * 表现为「GPU 占用/频率全部变 --」，所以这个实例必须全流程共享。
   */
  private nativeProvider: HardwareProvider | null = null
  private timer: NodeJS.Timeout | null = null
  private historyBuffer: HardwareSnapshot[] = []
  private readonly listeners = new Set<SampleListener>()
  private failureStreak = 0
  private stress = false
  /**
   * 可选的传感器叠加层（内置 LibreHardwareMonitor）。
   * 只补当前数据源读不到的指标，例如 AMD 核显温度、CPU 温度。
   */
  private overlay: (() => Promise<{ values: Partial<Record<MetricKey, number>>; from: 'lhm' | 'acpi' } | null>) | null = null

  constructor(
    private readonly config: ConfigService,
    private readonly notifyError: (title: string, detail: string) => void
  ) {
    const wanted = config.get().general.dataSource
    if (this.registry.has(wanted)) {
      this.provider = wanted === 'native' ? this.nativeOf() : this.registry.create(wanted)
    } else {
      this.notifyError(
        '数据源不可用',
        `配置的数据源「${wanted}」尚未注册，已自动回退到模拟数据源。请在设置中更改。`
      )
      this.provider = this.registry.create('simulated')
    }
  }

  /** 取（或懒创建）本机系统数据源实例：ADL 不能重复初始化，必须复用 */
  private nativeOf(): HardwareProvider {
    if (!this.nativeProvider) this.nativeProvider = this.registry.create('native')
    return this.nativeProvider
  }

  start(): void {
    // 真实后端启动可能失败（无 GPU / 无权限）；异步探测后按需回退
    void this.provider.start().catch((error) => {
      const detail = stripTrailingPunctuation(error instanceof Error ? error.message : String(error))
      // 回退顺序：本机系统（真实数据，零依赖）→ 模拟源。
      // 直接跳到模拟源会让用户以为整个监控都是假的，是最不该出现的降级路径。
      if (this.provider.id !== 'native') {
        logger.warn(`数据源「${this.provider.id}」启动失败，回退到本机系统数据源:`, detail)
        void this.provider.stop().catch(() => undefined)
        const native = this.nativeOf()
        void native.start().then(() => {
          this.provider = native
          this.failureStreak = 0
          this.emitImmediate()
          this.notifyError('数据源已切回本机系统', `${detail} 已改用本机系统数据源（CPU / 内存 / AMD GPU 真实读数）。`)
        }).catch((nativeError) => {
          logger.warn('本机系统数据源也不可用，回退到模拟源:', nativeError)
          this.provider = this.registry.create('simulated')
          void this.provider.start().catch(() => undefined)
          this.notifyError('数据源不可用', '本机系统数据源也无法读取，已临时启用模拟数据源（非真实读数）。')
        })
        return
      }
      logger.warn('数据源启动失败，回退到模拟源:', detail)
      this.notifyError('数据源启动失败', `${detail} 已自动回退到模拟数据源。`)
      void this.provider.stop().catch(() => undefined)
      this.provider = this.registry.create('simulated')
      void this.provider.start().catch(() => undefined)
    })
    this.startTimer()
    this.emitImmediate()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    void this.provider.stop()
  }

  startTimer(): void {
    if (this.timer) clearInterval(this.timer)
    const ms = Math.max(200, this.config.get().general.pollIntervalMs)
    this.timer = setInterval(() => void this.sample(), ms)
    logger.info('采样间隔:', ms, 'ms')
  }

  /** 注册传感器叠加层；返回 null 表示当前无数据，不影响主数据源 */
  setSensorOverlay(
    fn: (() => Promise<{ values: Partial<Record<MetricKey, number>>; from: 'lhm' | 'acpi' } | null>) | null
  ): void {
    this.overlay = fn
  }

  /** 用传感器叠加层补齐缺失指标：已有真实值的键一律不动 */
  private async applyOverlay(snapshot: HardwareSnapshot): Promise<void> {
    if (!this.overlay) return
    try {
      const extra = await this.overlay()
      if (!extra) return
      for (const key of METRIC_KEYS) {
        const value = extra.values[key]
        if (snapshot.values[key] === undefined && typeof value === 'number' && Number.isFinite(value)) {
          snapshot.values[key] = value
        }
      }
      if (Object.keys(extra.values).length > 0) snapshot.sensorsFrom = extra.from
    } catch {
      // 叠加层失败只影响温度类指标，主数据源继续工作
    }
  }

  private async sample(): Promise<void> {
    try {
      const snapshot = await this.provider.read()
      await this.applyOverlay(snapshot)
      snapshot.stress = this.stress
      this.failureStreak = 0
      const size = Math.max(10, this.config.get().general.historySize)
      this.historyBuffer.push(snapshot)
      if (this.historyBuffer.length > size) this.historyBuffer.shift()
      this.listeners.forEach((listener) => listener(snapshot))
    } catch (error) {
      this.failureStreak += 1
      logger.error('硬件采样失败:', error)
      if (this.failureStreak === 3) {
        this.notifyError('硬件采样异常', '连续多次读取失败，请检查数据源状态或切换数据源。')
      }
    }
  }

  /** 立即推一帧，避免界面首次打开时空白 */
  private emitImmediate(): void {
    void this.provider.read().then(async (snapshot) => {
      await this.applyOverlay(snapshot)
      snapshot.stress = this.stress
      this.historyBuffer.push(snapshot)
      this.listeners.forEach((listener) => listener(snapshot))
    }).catch(() => undefined)
  }

  snapshot(): HardwareSnapshot {
    return this.historyBuffer[this.historyBuffer.length - 1] ?? emptySnapshot(this.provider.id)
  }

  history(): HardwareSnapshot[] {
    return [...this.historyBuffer]
  }

  subscribe(listener: SampleListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  setStress(enabled: boolean): void {
    this.stress = enabled
    this.provider.setStress?.(enabled)
    logger.info('压力测试模式:', enabled ? '开启' : '关闭')
  }

  isStress(): boolean {
    return this.stress
  }

  get sourceLabel(): string {
    return this.provider.name
  }

  /** 当前生效的数据源 id（自动配置据此判断是否需要切换） */
  get sourceId(): string {
    return this.provider.id
  }

  /**
   * 实测某个数据源到底能读到哪些指标。
   *
   * 用途是「自动识别」：面板与覆盖层只展示真实读得到的指标，读不到的显示 -- 而不是假值。
   * - 目标就是当前数据源时，直接对运行中的实例采样，避免重复初始化驱动（ADL 尤其不能再建一次）。
   * - 其他数据源临时实例化，采样后立即释放；失败返回空集合，由调用方决定回退。
   */
  async probeMetrics(id: string): Promise<MetricKey[]> {
    const keys = new Set<MetricKey>()
    const collect = (snapshot: HardwareSnapshot): void => {
      for (const key of METRIC_KEYS) {
        const value = snapshot.values[key]
        if (typeof value === 'number' && Number.isFinite(value)) keys.add(key)
      }
    }

    if (id === this.provider.id) {
      // 当前数据源要把传感器叠加层一起算进去：温度是由叠加层补上来的，
      // 不并入的话即使传感器已就绪，面板也不会把温度加回来。
      const readMerged = async (): Promise<HardwareSnapshot> => {
        const snapshot = await this.provider.read()
        await this.applyOverlay(snapshot)
        return snapshot
      }
      collect(this.snapshot())
      for (let i = 0; i < 2; i++) {
        await delay(400)
        try {
          collect(await readMerged())
        } catch {
          break
        }
      }
      return METRIC_KEYS.filter((key) => keys.has(key))
    }

    if (!this.registry.has(id)) return []

    const shared = id === 'native'
    const temp = shared ? this.nativeOf() : this.registry.create(id)
    try {
      await temp.start()
      for (let i = 0; i < 2; i++) {
        await delay(350)
        collect(await temp.read())
      }
    } catch (error) {
      logger.warn(`数据源「${id}」能力探测失败:`, error instanceof Error ? error.message : String(error))
    } finally {
      // 本机系统实例是共享的，不能 stop（会把 ADL 上下文销毁掉）
      if (!shared) await temp.stop().catch(() => undefined)
    }
    return METRIC_KEYS.filter((key) => keys.has(key))
  }

  registerProvider(id: string, factory: () => HardwareProvider): void {
    this.registry.register(id, factory)
  }

  /**
   * 运行时切换数据源。真实后端初始化失败时自动回退到模拟源并提示，
   * 避免配置写入成功但界面无数据。
   */
  async switchSource(id: string): Promise<{ ok: boolean; source: string; message: string }> {
    const wasRunning = this.timer !== null
    if (wasRunning && this.timer) clearInterval(this.timer)
    this.timer = null

    // 已经在这个数据源上：直接返回，避免无谓地 stop/start（ADL 尤其经不起折腾）
    if (id === this.provider.id && this.registry.has(id)) {
      if (wasRunning) this.startTimer()
      return { ok: true, source: id, message: `已在使用的数据源：${this.provider.name}` }
    }

    if (!this.registry.has(id)) {
      this.provider = this.registry.create('simulated')
      const message = `数据源「${id}」尚未接入，已回退到模拟数据源。`
      this.notifyError('数据源不可用', message)
      if (wasRunning) this.start()
      return { ok: false, source: 'simulated', message }
    }

    const candidate = id === 'native' ? this.nativeOf() : this.registry.create(id)
    try {
      await candidate.start()
      void this.provider.stop()
      this.provider = candidate
      this.failureStreak = 0
      if (wasRunning) this.startTimer()
      this.emitImmediate()
      const message = `已切换到数据源：${candidate.name}`
      logger.info(message)
      return { ok: true, source: candidate.id, message }
    } catch (error) {
      const detail = stripTrailingPunctuation(error instanceof Error ? error.message : String(error))
      this.notifyError('数据源切换失败', `${detail} 已保持原数据源。`)
      if (id !== 'native') void candidate.stop()
      if (wasRunning) this.startTimer()
      return { ok: false, source: this.provider.id, message: detail }
    }
  }
}

/** 首帧尚未采样时返回空值集：界面显示 --，不伪造 0 */
function emptySnapshot(source: string): HardwareSnapshot {
  return { t: Date.now(), source, values: {} }
}

/** 去掉末尾标点，拼接提示语时不会出现「。。」 */
function stripTrailingPunctuation(text: string): string {
  return text.replace(/[\s。．.！!？?，,；;]+$/u, '')
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
