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
  private timer: NodeJS.Timeout | null = null
  private historyBuffer: HardwareSnapshot[] = []
  private readonly listeners = new Set<SampleListener>()
  private failureStreak = 0
  private stress = false

  constructor(
    private readonly config: ConfigService,
    private readonly notifyError: (title: string, detail: string) => void
  ) {
    const wanted = config.get().general.dataSource
    if (this.registry.has(wanted)) {
      this.provider = this.registry.create(wanted)
    } else {
      this.notifyError(
        '数据源不可用',
        `配置的数据源「${wanted}」尚未注册，已自动回退到模拟数据源。请在设置中更改。`
      )
      this.provider = this.registry.create('simulated')
    }
  }

  start(): void {
    // 真实后端启动可能失败（无 GPU / 无权限）；异步探测后按需回退到模拟源
    void this.provider.start().catch((error) => {
      const detail = stripTrailingPunctuation(error instanceof Error ? error.message : String(error))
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

  private async sample(): Promise<void> {
    try {
      const snapshot = await this.provider.read()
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
    void this.provider.read().then((snapshot) => {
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
    logger.info('压力演示模式:', enabled ? '开启' : '关闭')
  }

  isStress(): boolean {
    return this.stress
  }

  get sourceLabel(): string {
    return this.provider.name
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

    if (!this.registry.has(id)) {
      this.provider = this.registry.create('simulated')
      const message = `数据源「${id}」尚未接入，已回退到模拟数据源。`
      this.notifyError('数据源不可用', message)
      if (wasRunning) this.start()
      return { ok: false, source: 'simulated', message }
    }

    const candidate = this.registry.create(id)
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
      void candidate.stop()
      if (wasRunning) this.startTimer()
      return { ok: false, source: this.provider.id, message: detail }
    }
  }
}

function emptySnapshot(source: string): HardwareSnapshot {
  const values = {} as Record<MetricKey, number>
  for (const key of METRIC_KEYS) values[key] = 0
  return { t: Date.now(), source, values }
}

/** 去掉末尾标点，拼接提示语时不会出现「。。」 */
function stripTrailingPunctuation(text: string): string {
  return text.replace(/[\s。．.！!？?，,；;]+$/u, '')
}
