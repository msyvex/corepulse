import { BrowserWindow } from 'electron'
import path from 'node:path'
import type { AppConfig, HardwareSnapshot, TuningState } from '../../shared/types'
import { IPC } from '../../shared/ipc-channels'

/**
 * 游戏内覆盖层：无边框、透明、置顶、默认鼠标穿透。
 * 仅渲染紧凑指标条，不参与主界面交互，避免影响游戏输入。
 */
export class OverlayWindow {
  readonly window: BrowserWindow
  private config: AppConfig

  constructor(config: AppConfig) {
    this.config = config
    const { x, y, opacity } = config.overlay

    this.window = new BrowserWindow({
      x,
      y,
      width: config.overlay.layout === 'vertical' ? 190 : 360,
      height: config.overlay.layout === 'vertical' ? 210 : 64,
      transparent: true,
      frame: false,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      closable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      opacity,
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    })

    if (process.env.ELECTRON_RENDERER_URL) {
      void this.window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/overlay.html`)
    } else {
      this.window.loadFile(path.join(__dirname, '../renderer/overlay.html'))
    }

    this.window.setAlwaysOnTop(true, 'screen-saver')
    this.applyInteractivity(config.overlay.clickThrough)
    this.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    this.window.once('ready-to-show', () => {
      if (config.overlay.enabled && config.overlay.visible) this.window.showInactive()
    })
  }

  private get alive(): boolean {
    return !this.window.isDestroyed()
  }

  applyConfig(config: AppConfig): void {
    if (!this.alive) return
    this.config = config
    const o = config.overlay
    const [currentW, currentH] = this.window.getSize()
    const targetW = o.layout === 'vertical' ? 190 : 360
    const targetH = o.layout === 'vertical' ? 210 : 64
    if (currentW !== targetW || currentH !== targetH) this.window.setSize(targetW, targetH)
    this.window.setOpacity(o.opacity)
    this.window.setPosition(o.x, o.y)
    this.applyInteractivity(o.clickThrough)
    if (!o.enabled || !o.visible) this.window.hide()
    else this.window.showInactive()
    this.send(IPC.CONFIG_CHANGED, config)
  }

  toggle(): boolean {
    if (!this.alive) return false
    const next = !this.window.isVisible()
    if (next) this.window.showInactive()
    else this.window.hide()
    return next
  }

  moveBy(dx: number, dy: number): void {
    if (!this.alive) return
    const [x, y] = this.window.getPosition()
    this.window.setPosition(x + dx, y + dy)
  }

  setVisible(visible: boolean): void {
    if (visible) this.window.showInactive()
    else this.window.hide()
  }

  sendSnapshot(snapshot: HardwareSnapshot): void {
    this.send(IPC.HW_METRICS, snapshot)
  }

  sendTuning(state: TuningState): void {
    this.send(IPC.TUNING_STATE, state)
  }

  private send(channel: string, payload: unknown): void {
    if (!this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
      this.window.webContents.send(channel, payload)
    }
  }

  private applyInteractivity(clickThrough: boolean): void {
    this.window.setIgnoreMouseEvents(clickThrough, { forward: false })
  }
}
