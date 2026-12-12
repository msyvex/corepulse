import { Menu, Tray, nativeImage } from 'electron'
import type { AppConfig } from '../../shared/types'
import { logger } from '../utils/logger'

/** 32×32 内联 PNG 图标：深色圆底 + 青色脉冲环，避免额外资源文件与打包路径问题 */
const TRAY_ICON_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAtElEQVR4nO3UwQ2AIAyFYQcw0ZuJR4/uv4l7uILeCaXvtVQkwaRH/T8VmKbernndn9I0iYZirHE3Ivew47qhcUOsYQ3yadyMqBnPIdxxbdGZEcxDlu3MTul+9VdoAC0uIeDtycSlL5Qi4POh9PZo3IXQAGicRQzAAPQDCN+GzQ+iXx3FEgBBIC8gAliENMh92TiDYAeOp4AaCOjTRyFMcQnBQKBV74EwYw7XQFSJs5iQaOT1AonqaDo62ybGAAAAAElFTkSuQmCC'

export interface TrayCallbacks {
  /** 单击托盘图标 / 菜单项：显示或重建主窗口 */
  showMainWindow: () => void
  /** 切换覆盖层显隐，返回切换后是否可见 */
  toggleOverlay: () => boolean
  /** 真正退出应用（由托盘菜单触发，绕过"关闭到托盘"） */
  quit: () => void
}

/**
 * 系统托盘：Windows/Linux 常驻入口。
 * 主界面关闭或最小化后进程继续运行，通过托盘恢复；只有托盘菜单「退出」才结束进程。
 */
export class TrayService {
  private readonly tray: Tray
  private readonly callbacks: TrayCallbacks
  private overlayVisible = true

  constructor(callbacks: TrayCallbacks) {
    this.callbacks = callbacks
    const source = nativeImage.createFromDataURL(`data:image/png;base64,${TRAY_ICON_BASE64}`)
    const icon = source.isEmpty() ? undefined : source.resize({ width: 16, height: 16 })
    this.tray = new Tray(icon ?? source)
    this.tray.setToolTip('CorePulse · 游戏硬件监控与调校')
    this.tray.on('click', () => this.callbacks.showMainWindow())
    this.tray.on('double-click', () => this.callbacks.showMainWindow())
    this.rebuildMenu()
    logger.info('系统托盘已初始化')
  }

  /** 配置或覆盖层状态变化时刷新菜单文案 */
  sync(config: AppConfig): void {
    this.overlayVisible = config.overlay.enabled && config.overlay.visible
    this.rebuildMenu()
  }

  setOverlayVisible(visible: boolean): void {
    this.overlayVisible = visible
    this.rebuildMenu()
  }

  private rebuildMenu(): void {
    if (this.tray.isDestroyed()) return
    const menu = Menu.buildFromTemplate([
      { label: '显示主界面', click: () => this.callbacks.showMainWindow() },
      { type: 'separator' },
      {
        label: this.overlayVisible ? '隐藏游戏内覆盖层' : '显示游戏内覆盖层',
        click: () => this.callbacks.toggleOverlay()
      },
      { type: 'separator' },
      { label: '退出 CorePulse', click: () => this.callbacks.quit() }
    ])
    this.tray.setContextMenu(menu)
  }

  destroy(): void {
    if (!this.tray.isDestroyed()) this.tray.destroy()
  }
}
