import { BrowserWindow, shell } from 'electron'
import path from 'node:path'

export class MainWindow {
  readonly window: BrowserWindow

  constructor(onClosed?: () => void) {
    this.window = new BrowserWindow({
      width: 1080,
      height: 700,
      minWidth: 800,
      minHeight: 560,
      frame: false,
      backgroundColor: '#0a0d14',
      show: false,
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    })

    if (onClosed) this.window.on('closed', onClosed)

    if (process.env.ELECTRON_RENDERER_URL) {
      void this.window.loadURL(process.env.ELECTRON_RENDERER_URL)
    } else {
      this.window.loadFile(path.join(__dirname, '../renderer/index.html'))
    }

    this.window.webContents.setWindowOpenHandler(({ url }) => {
      void shell.openExternal(url)
      return { action: 'deny' }
    })
  }

  isAlive(): boolean {
    return !this.window.isDestroyed()
  }

  /** 安全显示：窗口已销毁时直接返回，由调用方决定是否重建 */
  restoreAndFocus(startMinimized = false): void {
    if (!this.isAlive()) return
    if (startMinimized) {
      // 开机自启 / 静默启动：主窗口直接隐藏到托盘，不闪现
      this.window.hide()
      return
    }
    if (this.window.isMinimized()) this.window.restore()
    this.window.show()
    this.window.focus()
  }

  /** 关闭 / 最小化到托盘：窗口保留在内存中，随时可从托盘恢复 */
  hideToTray(): void {
    if (!this.isAlive()) return
    if (this.window.isMinimized()) this.window.restore()
    this.window.hide()
  }

  send(channel: string, payload?: unknown): void {
    if (this.isAlive() && !this.window.webContents.isDestroyed()) {
      this.window.webContents.send(channel, payload)
    }
  }

  close(): void {
    if (this.isAlive()) this.window.close()
  }

  minimize(): void {
    if (this.isAlive()) this.window.minimize()
  }
}
