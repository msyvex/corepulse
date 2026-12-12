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

  constructor() {
    this.file = path.join(app.getPath('userData'), 'config.json')
    this.data = this.load()
    logger.info('配置文件:', this.file)
  }

  private load(): AppConfig {
    try {
      if (fs.existsSync(this.file)) {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as unknown
        return deepMerge(clone(defaultConfig) as AppConfig, raw)
      }
    } catch (error) {
      logger.error('配置读取失败，已回退到默认配置:', error)
      return clone(defaultConfig) as AppConfig
    }
    return clone(defaultConfig) as AppConfig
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
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const temp = `${this.file}.tmp`
      fs.writeFileSync(temp, JSON.stringify(this.data, null, 2), 'utf8')
      fs.renameSync(temp, this.file)
    } catch (error) {
      logger.error('配置写入失败:', error)
      throw new Error(`配置写入失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
