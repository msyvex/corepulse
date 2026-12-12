import { globalShortcut } from 'electron'
import type { AppConfig } from '../../shared/types'
import { logger } from '../utils/logger'

export type HotkeyAction = 'toggleOverlay' | 'cycleProfile' | 'stressMode' | 'lockOverlay'

export class HotkeyService {
  private readonly actions: Record<HotkeyAction, () => void>
  private readonly registered = new Set<string>()
  private readonly notifyError: (title: string, detail: string) => void

  constructor(actions: Record<HotkeyAction, () => void>, notifyError: (title: string, detail: string) => void) {
    this.actions = actions
    this.notifyError = notifyError
  }

  apply(hotkeys: AppConfig['hotkeys']): void {
    this.unregisterAll()
    for (const action of Object.keys(this.actions) as HotkeyAction[]) {
      const accelerator = hotkeys[action]
      if (!accelerator) continue
      try {
        const ok = globalShortcut.register(accelerator, () => {
          logger.info('触发快捷键:', accelerator, action)
          this.actions[action]()
        })
        if (!ok) {
          this.notifyError('快捷键注册失败', `「${accelerator}」可能已被其他程序占用，可在设置中更换。`)
        } else {
          this.registered.add(accelerator)
        }
      } catch (error) {
        this.notifyError('快捷键无效', `${accelerator}：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    logger.info('已注册快捷键:', [...this.registered].join(', ') || '无')
  }

  unregisterAll(): void {
    for (const accelerator of this.registered) {
      try { globalShortcut.unregister(accelerator) } catch { /* 忽略重复注销 */ }
    }
    this.registered.clear()
  }

  destroy(): void {
    this.unregisterAll()
  }
}
