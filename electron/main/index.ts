import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import { IPC } from '../shared/ipc-channels'
import type { AppConfig, ToastLevel, ToastMessage } from '../shared/types'
import { logger } from './utils/logger'
import { readAcpiCpuTemp } from './hardware/AcpiThermal'
import { ConfigService } from './services/ConfigService'
import { AutoConfigService } from './services/AutoConfigService'
import { HardwareService } from './services/HardwareService'
import { HotkeyService } from './services/HotkeyService'
import { broadcastSensorState, registerIpc } from './services/IpcRouter'
import { SensorBridge } from './services/SensorBridge'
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
let sensorBridge: SensorBridge | null = null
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

/** 开机自启：写入 Windows 登录项。开发模式跳过，避免把 electron.exe 写进启动项 */const applyAutoLaunch = (enabled: boolean): void => {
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

/**
 * 创建托盘。托盘是否存在完全由 general.minimizeToTray 决定：
 * 开关关闭时必须销毁图标，否则用户会看到一个再也点不动的托盘图标。
 */
const ensureTray = (config: ConfigService): void => {
  if (tray) {
    tray.sync(config.get())
    return
  }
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
}

/** 销毁托盘图标，并把「关闭到托盘」相关行为恢复成普通桌面应用 */
const destroyTray = (): void => {
  tray?.destroy()
  tray = null
  // 图标没了还留着隐藏窗口，用户就再也找不到主界面了
  if (!mainWindow?.isAlive()) showOrRestoreMainWindow()
}

/**
 * 首次运行自动部署温度传感器组件。
 * 只在「温度读不到 + 没装过 + 用户没拒绝过」时执行，且只弹一次 UAC。
 */
const autoInstallSensors = async (): Promise<void> => {
  const bridge = sensorBridge
  if (!bridge) {
    logger.warn('温度组件未初始化，跳过自动部署')
    return
  }
  if (bridge.isInstalled()) {
    logger.info('温度组件已安装，跳过自动部署')
    return
  }
  if (bridge.wasDeclined()) {
    logger.info('用户已取消过温度组件的授权，跳过自动部署（可在设置页手动启用）')
    return
  }
  const report = autoConfigService?.getLastReport()
  // 温度读不到（CPU 或 GPU 任一）就值得部署一次传感器组件
  const readableNow = new Set(report?.profile.readableMetrics ?? [])
  const missingTemp = !report || !readableNow.has('cpuTemp') || !readableNow.has('gpuTemp')
  if (!missingTemp) {
    logger.info('温度类指标已可读，无需部署温度组件')
    return
  }
  logger.info(
    `温度类指标不可读（可读: ${[...readableNow].join(',') || '无'}），开始自动部署内置温度传感器`
  )
  const state = await bridge.install('auto')
  broadcastSensorState(state)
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
    const autoConfig = new AutoConfigService(
      config,
      hardware,
      (title, detail) => toast('warning', title, detail),
      // 延迟求值：传感器桥在稍后才创建，闭包里读模块变量即可
      () => sensorBridge?.getState() ?? null
    )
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

    // 内置温度传感器：已安装就拉起，读数叠加到任何数据源之上（只补缺失指标）
    const sensors = new SensorBridge(
      (level, title, detail) => toast(level, title, detail),
      () => {
        // 温度可读后重新探测指标能力，让面板自动补上温度类指标
        void autoConfig.run(true).then((report) => {
          mainWindow?.send(IPC.AUTO_PROFILE, report)
          broadcastSensorState(sensors.getState())
        })
      }
    )
    sensorBridge = sensors
    hardware.setSensorOverlay(async () => {
      const lhm = (await sensors.read()) ?? {}
      // LHM 能给出 CPU 温度就别碰 ACPI；给出其它键（显存/风扇等）时也一并带上
      if (lhm.cpuTemp !== undefined) return { values: lhm, from: 'lhm' }
      const acpi = await readAcpiCpuTemp()
      if (acpi === undefined) return Object.keys(lhm).length > 0 ? { values: lhm, from: 'lhm' } : null
      // WinRing0 被系统拦下时 LHM 的 CPU 温度恒为 0，用 ACPI 热区补一个真实但较粗的值
      return { values: { ...lhm, cpuTemp: acpi }, from: 'acpi' }
    })
    if (sensors.isInstalled()) {
      // 先确保在跑（温度恒为 0 时会自愈提权），再确保开机自启任务存在
      void sensors.ensureRunning().then(() => sensors.ensureAutostart())
    }

    overlay = new OverlayWindow(config.get())
    registerIpc({ config, hardware, tuning, autoConfig, sensors, overlay, notify: toast, canStayInTray })

    // 托盘由开关决定：开启才创建，关闭时确保不残留图标
    if (config.get().general.minimizeToTray) ensureTray(config)
    else destroyTray()

    applyAutoLaunch(config.get().general.autoLaunch)

    // 开机自启时主窗口隐藏到托盘，覆盖层仍按配置显示，实现"静默启动 + 游戏内监控"
    const launchedAtLogin =
      app.getLoginItemSettings().wasOpenedAtLogin || process.argv.includes('--startup')
    // 没有托盘时不能隐藏主窗口，否则用户既看不到界面也无处恢复
    const wantHidden = launchedAtLogin || config.get().general.startMinimized
    showOrRestoreMainWindow(wantHidden && Boolean(tray))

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
      if (changed.general?.minimizeToTray !== undefined) {
        if (next.general.minimizeToTray) {
          ensureTray(config)
        } else {
          destroyTray()
          logger.info('已关闭托盘驻留：关闭窗口将直接退出')
        }
      }
      if (changed.general?.showNotifications !== undefined) {
        // 渲染层会据此清空当前正在显示的提示，避免关掉开关后旧提示还挂在界面上
        mainWindow?.send(IPC.CONFIG_CHANGED, next)
      }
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
        toast('info', enabled ? '压力测试已开启' : '压力测试已关闭')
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
      // 首次运行且温度类指标读不到时，自动部署内置传感器（会弹一次管理员授权）
      void autoInstallSensors()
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
