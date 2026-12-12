import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import { IPC } from '../shared/ipc-channels'
import type { AppConfig, ToastLevel, ToastMessage } from '../shared/types'
import { logger } from './utils/logger'
import { ConfigService } from './services/ConfigService'
import { AutoConfigService } from './services/AutoConfigService'
import { HardwareService } from './services/HardwareService'
import { HotkeyService } from './services/HotkeyService'
import { registerIpc } from './services/IpcRouter'
import { TrayService } from './services/TrayService'
import { TuningService } from './services/TuningService'
import { MainWindow } from './windows/MainWindow'
import { OverlayWindow } from './windows/OverlayWindow'

let mainWindow: MainWindow | null = null
let overlay: OverlayWindow | null = null
let hotkeys: HotkeyService | null = null
let hardware: HardwareService | null = null
let tuningService: TuningService | null = null
let autoConfigService: AutoConfigService | null = null
let configService: ConfigService | null = null
let tray: TrayService | null = null
let isQuitting = false

/** 只有在托盘可用且用户开启驻留时，关闭窗口才转为隐藏；否则按普通桌面应用退出 */
const canStayInTray = (): boolean => Boolean(tray && configService?.get().general.minimizeToTray)

const toast = (level: ToastLevel, title: string, detail?: string): void => {
  const message: ToastMessage = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    level,
    title,
    detail,
    at: Date.now()
  }
  // 关闭信息浮窗后仅记录日志，不向界面推送 Toast
  if (configService && !configService.get().general.showNotifications) {
    logger.info(`[静默/${level}] ${title}`, detail ?? '')
    return
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(IPC.TOAST, message)
    }
  }
  logger.info(`[${level}] ${title}`, detail ?? '')
}

/** 显示主窗口；若已被销毁则安全重建，避免 activate/second-instance/托盘访问已销毁对象 */
const showOrRestoreMainWindow = (startMinimized = false): void => {
  if (mainWindow?.isAlive()) {
    mainWindow.restoreAndFocus(startMinimized)
    return
  }
  mainWindow = new MainWindow(() => {
    mainWindow = null
    // 驻留托盘模式下，窗口销毁不退出；否则按传统桌面应用行为退出
    if (!isQuitting && !canStayInTray()) app.quit()
  })
  mainWindow.restoreAndFocus(startMinimized)
}

/** 开机自启：写入 Windows 登录项。开发模式跳过，避免把 electron.exe 写进启动项 */
const applyAutoLaunch = (enabled: boolean): void => {
  if (!app.isPackaged) {
    logger.info('开发模式：跳过开机自启写入（仅打包版本生效）')
    return
  }
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      path: app.getPath('exe'),
      args: enabled ? ['--startup'] : []
    })
    logger.info(`开机自启已${enabled ? '启用' : '关闭'}`)
  } catch (error) {
    logger.error('开机自启设置失败', error)
  }
}

const quitApp = (): void => {
  isQuitting = true
  app.quit()
}

app.setName('CorePulse')

/**
 * 打包版在 Windows 上是 GUI 进程，stdout 可能不存在或被调用方关闭；
 * 写入时报 EPIPE 会变成未捕获异常直接杀掉主进程，这里统一吞掉。
 */
for (const stream of [process.stdout, process.stderr]) {
  stream?.on?.('error', () => undefined)
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => showOrRestoreMainWindow())
  app.on('activate', () => showOrRestoreMainWindow())

  void app.whenReady().then(() => {
    isQuitting = false
    logger.attachFile(path.join(app.getPath('userData'), 'logs', 'corepulse.log'))
    const config = new ConfigService()
    configService = config
    hardware = new HardwareService(config, (title, detail) => toast('error', title, detail))
    const autoConfig = new AutoConfigService(config, hardware, (title, detail) => toast('warning', title, detail))
    autoConfigService = autoConfig
    const tuning = new TuningService(config, hardware, toast, () => autoConfig.getProfile())
    tuningService = tuning

    if (config.migratedFromDemo) {
      toast(
        'info',
        '已切换到真实数据源',
        '检测到旧版配置使用的是模拟数据源，已自动切换为「本机系统」数据源：CPU 占用/频率、内存占用、AMD GPU 占用/频率来自真实硬件。温度与帧率需要额外组件，详见设置页说明。'
      )
    }

    overlay = new OverlayWindow(config.get())
    registerIpc({ config, hardware, tuning, autoConfig, overlay, notify: toast, canStayInTray })

    try {
      tray = new TrayService({
        showMainWindow: () => showOrRestoreMainWindow(),
        toggleOverlay: () => {
          const visible = overlay?.toggle() ?? false
          config.update({ overlay: { visible } })
          return visible
        },
        quit: () => quitApp()
      })
      tray.sync(config.get())
    } catch (error) {
      // 少数无系统托盘环境（部分 Linux / 沙箱）降级为普通窗口模式
      logger.warn('系统托盘初始化失败，已降级为普通窗口模式:', error)
      tray = null
    }

    applyAutoLaunch(config.get().general.autoLaunch)

    // 开机自启时主窗口隐藏到托盘，覆盖层仍按配置显示，实现"静默启动 + 游戏内监控"
    const launchedAtLogin =
      app.getLoginItemSettings().wasOpenedAtLogin || process.argv.includes('--startup')
    showOrRestoreMainWindow(launchedAtLogin || config.get().general.startMinimized)

    hardware.subscribe((snapshot) => {
      mainWindow?.send(IPC.HW_METRICS, snapshot)
      overlay?.sendSnapshot(snapshot)
    })

    tuning.subscribe((state) => {
      mainWindow?.send(IPC.TUNING_STATE, state)
      overlay?.sendTuning(state)
    })

    config.onChange((next, patch) => {
      const changed = (patch ?? next) as Partial<AppConfig>
      if (changed.general?.pollIntervalMs !== undefined) hardware?.startTimer()
      if (changed.general?.dataSource !== undefined) {
        void hardware?.switchSource(next.general.dataSource)
      }
      if (changed.general?.autoLaunch !== undefined) applyAutoLaunch(next.general.autoLaunch)
      if (changed.hotkeys !== undefined) hotkeys?.apply(next.hotkeys)
      if (changed.overlay !== undefined) {
        overlay?.applyConfig(next)
        tray?.sync(next)
      }
      if (changed.tuning !== undefined) tuning.syncWatchdog()
      mainWindow?.send(IPC.CONFIG_CHANGED, next)
    })

    hotkeys = new HotkeyService({
      toggleOverlay: () => {
        const visible = overlay?.toggle() ?? false
        config.update({ overlay: { visible } })
        toast('info', visible ? '覆盖层已显示' : '覆盖层已隐藏')
      },
      cycleProfile: () => {
        const profile = tuning.cycleProfile()
        if (profile) toast('info', `当前方案：${profile.name}`)
      },
      stressMode: () => {
        const enabled = !hardware?.isStress()
        hardware?.setStress(enabled)
        toast('info', enabled ? '压力演示已开启' : '压力演示已关闭')
      },
      lockOverlay: () => {
        const clickThrough = !config.get().overlay.clickThrough
        config.update({ overlay: { clickThrough } })
        toast('info', clickThrough ? '覆盖层已锁定（鼠标穿透）' : '覆盖层已解锁（可拖动）')
      }
    }, (title, detail) => toast('error', title, detail))
    hotkeys.apply(config.get().hotkeys)

    hardware.start()

    // 每次启动自动识别本机硬件并按结果自动配置（异步执行，不阻塞首屏）
    void autoConfig.run().then((report) => {
      mainWindow?.send(IPC.AUTO_PROFILE, report)
      if (!report.ok) {
        toast('warning', '硬件自动识别未完成', report.message)
        return
      }
      if (report.changes.length > 0) {
        const detail = report.changes.map((c) => `${c.label}：${c.from} → ${c.to}`).join('；')
        toast('success', '已按本机硬件自动配置', detail)
      } else {
        logger.info('硬件识别：', report.message)
      }
    }).catch((error) => {
      logger.error('硬件自动识别失败:', error)
    })
  })

  app.on('window-all-closed', () => {
    // 托盘常驻：关闭所有窗口不退出，只有托盘菜单「退出」才结束进程
    if (process.platform !== 'darwin' && !canStayInTray()) app.quit()
  })

  app.on('before-quit', () => {
    isQuitting = true
    // 硬件模式下退出前回滚驱动层写入，避免遗留手动风扇 / 超频设置
    if (tuningService && configService?.get().tuning.mode === 'hardware') {
      tuningService.rollback()
    }
    tuningService?.shutdown()
    hardware?.stop()
    hotkeys?.destroy()
    tray?.destroy()
  })
}
