import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import defaultConfig from '../../../config/default-config.json'
import type { AppConfig } from '../../shared/types'
import { clone, deepMerge } from '../utils/deep-merge'
import { logger } from '../utils/logger'

type ChangeListener = (config: AppConfig, patch: unknown) => void

export class ConfigService {
  private readonly file: string
  private data: AppConfig
  private readonly listeners = new Set<ChangeListener>()
  /** 是否把旧版的模拟数据源自动迁移到了真实数据源（用于启动时提示用户） */
  private migratedToRealSource = false

  constructor() {
    this.file = path.join(app.getPath('userData'), 'config.json')
    this.data = this.load()
    logger.info('配置文件:', this.file)
  }

  get migratedFromDemo(): boolean {
    return this.migratedToRealSource
  }

  private load(): AppConfig {
    try {
      if (fs.existsSync(this.file)) {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as unknown
        const merged = deepMerge(clone(defaultConfig) as AppConfig, raw)
        return this.migrate(merged)
      }
    } catch (error) {
      logger.error('配置读取失败，已回退到默认配置:', error)
      return clone(defaultConfig) as AppConfig
    }
    return clone(defaultConfig) as AppConfig
  }

  /**
   * 配置结构迁移。
   * v1 → v2：旧版本默认使用模拟数据源，导致用户看到的一切都是假数据。
   * 升级后若用户从未主动改成真实数据源，自动切到零依赖的本机真实数据源，并立即落盘。
   */
  private migrate(config: AppConfig): AppConfig {
    const version = config.general.configVersion ?? 1
    if (version >= 2) return config

    if (config.general.dataSource === 'simulated') {
      config.general.dataSource = 'native'
      this.migratedToRealSource = true
    }
    config.general.configVersion = 2

    try {
      this.writeToDisk(config)
      logger.info('配置已迁移到 v2，数据源:', config.general.dataSource)
    } catch (error) {
      logger.warn('配置迁移写盘失败，将在下次启动重试:', error)
    }
    return config
  }

  get(): AppConfig {
    return this.data
  }

  /** 局部更新配置，写盘后广播变更 */
  update(patch: unknown): AppConfig {
    const next = deepMerge(this.data, patch) as AppConfig
    this.commit(next, patch)
    return this.data
  }

  replace(config: AppConfig): AppConfig {
    this.commit(deepMerge(clone(defaultConfig) as AppConfig, config) as AppConfig, config)
    return this.data
  }

  reset(): AppConfig {
    const next = clone(defaultConfig) as AppConfig
    this.commit(next, next)
    return this.data
  }

  onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private commit(next: AppConfig, patch: unknown): void {
    this.data = next
    this.save()
    this.listeners.forEach((listener) => listener(this.data, patch))
  }

  private save(): void {
    this.writeToDisk(this.data)
  }

  private writeToDisk(config: AppConfig): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const temp = `${this.file}.tmp`
      fs.writeFileSync(temp, JSON.stringify(config, null, 2), 'utf8')
      fs.renameSync(temp, this.file)
    } catch (error) {
      logger.error('配置写入失败:', error)
      throw new Error(`配置写入失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
