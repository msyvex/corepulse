import { BrowserWindow, ipcMain } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import type { AppConfig, FanCurve, ToastLevel } from '../../shared/types'
import type { OverlayWindow } from '../windows/OverlayWindow'
import type { AutoConfigService } from './AutoConfigService'
import type { ConfigService } from './ConfigService'
import type { HardwareService } from './HardwareService'
import type { SensorBridge } from './SensorBridge'
import type { TuningService } from './TuningService'

interface RouterDeps {
  config: ConfigService
  hardware: HardwareService
  tuning: TuningService
  autoConfig: AutoConfigService
  sensors: SensorBridge
  overlay: OverlayWindow
  notify: (level: ToastLevel, title: string, detail?: string) => void
  /** 托盘是否可用且用户允许驻留 */
  canStayInTray: () => boolean
}

/** 集中注册所有 IPC 通道，渲染层只能通过 preload 暴露的 API 访问 */
export function registerIpc({ config, hardware, tuning, autoConfig, sensors, overlay, notify, canStayInTray }: RouterDeps): void {
  ipcMain.handle(IPC.CONFIG_GET, () => config.get())
  ipcMain.handle(IPC.CONFIG_UPDATE, (_event, patch: unknown) => {
    try {
      config.update(patch)
      return { ok: true, config: config.get() }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      notify('error', '配置保存失败', detail)
      return { ok: false, error: detail, config: config.get() }
    }
  })
  ipcMain.handle(IPC.CONFIG_RESET, () => {
    config.reset()
    return config.get()
  })

  ipcMain.handle(IPC.HW_SNAPSHOT, () => hardware.snapshot())
  ipcMain.handle(IPC.HW_HISTORY, () => hardware.history())
  ipcMain.handle(IPC.HW_SWITCH_SOURCE, (_event, id: string) => hardware.switchSource(id))
  ipcMain.handle(IPC.AUTO_PROFILE_GET, () => autoConfig.getLastReport())
  ipcMain.handle(IPC.AUTO_CONFIGURE_RUN, async () => {
    const report = await autoConfig.run(true)
    notify(report.ok ? 'success' : 'warning', '硬件识别完成', report.message)
    return report
  })

  ipcMain.handle(IPC.SENSOR_STATUS, () => sensors.getState())
  ipcMain.handle(IPC.SENSOR_INSTALL, async () => {
    const state = await sensors.install('manual')
    broadcastSensorState(state)
    return state
  })
  ipcMain.handle(IPC.SENSOR_UNINSTALL, async () => {
    const state = await sensors.uninstall()
    broadcastSensorState(state)
    return state
  })

  ipcMain.handle(IPC.FAN_APPLY, (_event, curve: FanCurve, confirmed?: boolean) => tuning.applyFanCurve(curve, Boolean(confirmed)))
  ipcMain.handle(IPC.PROFILE_APPLY, (_event, id: string, confirmed?: boolean) => tuning.applyProfile(id, Boolean(confirmed)))
  ipcMain.handle(IPC.PROFILE_NEXT, () => tuning.cycleProfile())
  ipcMain.handle(IPC.BACKEND_PROBE, () => tuning.probeBackends())
  ipcMain.handle(IPC.TUNING_ROLLBACK, () => tuning.rollback())

  ipcMain.handle(IPC.OVERLAY_TOGGLE, () => {
    const visible = overlay.toggle()
    const next = config.update({ overlay: { visible } }) as AppConfig
    return next.overlay.visible
  })
  ipcMain.handle(IPC.OVERLAY_MOVE, (_event, dx: number, dy: number) => {
    overlay.moveBy(dx, dy)
  })
  ipcMain.handle(IPC.STRESS_SET, (_event, enabled: boolean) => {
    hardware.setStress(Boolean(enabled))
    notify('info', Boolean(enabled) ? '压力测试已开启' : '压力测试已关闭')
    return hardware.isStress()
  })

  ipcMain.on(IPC.APP_MINIMIZE, () => {
    const toTray = canStayInTray()
    for (const w of BrowserWindow.getAllWindows()) {
      if (w === overlay.window || w.isDestroyed()) continue
      if (toTray) w.hide()
      else w.minimize()
    }
  })
  ipcMain.on(IPC.APP_CLOSE, () => {
    const toTray = canStayInTray()
    for (const w of BrowserWindow.getAllWindows()) {
      if (w === overlay.window || w.isDestroyed()) continue
      if (toTray) w.hide()
      else w.close()
    }
  })
}

/** 把传感器组件状态推给所有窗口（渲染层据此刷新设置页卡片） */
export function broadcastSensorState(state: import('../../shared/types').SensorBridgeState): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(IPC.SENSOR_STATE, state)
    }
  }
}
