export const IPC = {
  CONFIG_GET: 'config:get',
  CONFIG_UPDATE: 'config:update',
  CONFIG_RESET: 'config:reset',
  CONFIG_CHANGED: 'config:changed',

  HW_SNAPSHOT: 'hw:snapshot',
  HW_HISTORY: 'hw:history',
  HW_METRICS: 'hw:metrics',
  HW_SWITCH_SOURCE: 'hw:switchSource',
  /** 读取最近一次硬件识别结果 */
  AUTO_PROFILE_GET: 'auto:profileGet',
  /** 立即重新识别并应用自动配置 */
  AUTO_CONFIGURE_RUN: 'auto:configureRun',
  /** 主进程完成自动配置后推送报告 */
  AUTO_PROFILE: 'auto:profile',
  /** 内置温度传感器组件（LibreHardwareMonitor）状态 / 安装 / 卸载 */
  SENSOR_STATUS: 'sensor:status',
  SENSOR_INSTALL: 'sensor:install',
  SENSOR_UNINSTALL: 'sensor:uninstall',
  SENSOR_STATE: 'sensor:state',

  TOAST: 'app:toast',
  TUNING_STATE: 'tuning:state',
  FAN_APPLY: 'tuning:fanApply',
  PROFILE_APPLY: 'tuning:profileApply',
  PROFILE_NEXT: 'tuning:profileNext',
  BACKEND_PROBE: 'tuning:backendProbe',
  TUNING_ROLLBACK: 'tuning:rollback',

  OVERLAY_TOGGLE: 'overlay:toggle',
  OVERLAY_MOVE: 'overlay:move',
  OVERLAY_STATE: 'overlay:state',
  STRESS_SET: 'app:stressSet',

  APP_MINIMIZE: 'app:minimize',
  APP_CLOSE: 'app:close'
} as const
