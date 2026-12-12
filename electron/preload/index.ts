import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '../shared/ipc-channels'
import type { CorePulseApi } from '../shared/api'
import type {
  AppConfig,
  AutoConfigReport,
  BackendStatus,
  ConfigUpdateResult,
  FanCurve,
  HardwareSnapshot,
  OcProfile,
  SensorBridgeState,
  ToastMessage,
  TuningResult,
  TuningState
} from '../shared/types'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args) as Promise<T>

const subscribe = <T>(channel: string, callback: (payload: T) => void): (() => void) => {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: CorePulseApi = {
  getConfig: () => invoke<AppConfig>(IPC.CONFIG_GET),
  updateConfig: (patch) => invoke<ConfigUpdateResult>(IPC.CONFIG_UPDATE, patch),
  resetConfig: () => invoke<AppConfig>(IPC.CONFIG_RESET),
  getSnapshot: () => invoke<HardwareSnapshot>(IPC.HW_SNAPSHOT),
  getHistory: () => invoke<HardwareSnapshot[]>(IPC.HW_HISTORY),
  onMetrics: (callback) => subscribe<HardwareSnapshot>(IPC.HW_METRICS, callback),
  onConfigChanged: (callback) => subscribe<AppConfig>(IPC.CONFIG_CHANGED, callback),
  onToast: (callback) => subscribe<ToastMessage>(IPC.TOAST, callback),
  onTuningState: (callback) => subscribe<TuningState>(IPC.TUNING_STATE, callback),
  toggleOverlay: () => invoke<boolean>(IPC.OVERLAY_TOGGLE),
  moveOverlay: (dx, dy) => invoke<void>(IPC.OVERLAY_MOVE, dx, dy),
  setStress: (enabled) => invoke<boolean>(IPC.STRESS_SET, enabled),
  applyFanCurve: (curve: FanCurve, confirmed?: boolean) => invoke<TuningResult>(IPC.FAN_APPLY, curve, Boolean(confirmed)),
  applyProfile: (id, confirmed?: boolean) => invoke<TuningResult>(IPC.PROFILE_APPLY, id, Boolean(confirmed)),
  nextProfile: () => invoke<OcProfile | null>(IPC.PROFILE_NEXT),
  probeBackends: () => invoke<BackendStatus[]>(IPC.BACKEND_PROBE),
  rollbackTuning: () => invoke<TuningResult>(IPC.TUNING_ROLLBACK),
  switchDataSource: (id: string) => invoke<{ ok: boolean; source: string; message: string }>(IPC.HW_SWITCH_SOURCE, id),
  getSystemProfile: () => invoke<AutoConfigReport | null>(IPC.AUTO_PROFILE_GET),
  runAutoConfig: () => invoke<AutoConfigReport>(IPC.AUTO_CONFIGURE_RUN),
  onAutoProfile: (callback) => subscribe<AutoConfigReport>(IPC.AUTO_PROFILE, callback),
  getSensorState: () => invoke<SensorBridgeState>(IPC.SENSOR_STATUS),
  installSensors: () => invoke<SensorBridgeState>(IPC.SENSOR_INSTALL),
  uninstallSensors: () => invoke<SensorBridgeState>(IPC.SENSOR_UNINSTALL),
  onSensorState: (callback) => subscribe<SensorBridgeState>(IPC.SENSOR_STATE, callback),
  minimize: () => ipcRenderer.send(IPC.APP_MINIMIZE),
  close: () => ipcRenderer.send(IPC.APP_CLOSE)
}

contextBridge.exposeInMainWorld('api', api)
