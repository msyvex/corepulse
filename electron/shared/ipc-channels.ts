export const IPC = {
  CONFIG_GET: 'config:get',
  CONFIG_UPDATE: 'config:update',
  CONFIG_RESET: 'config:reset',
  CONFIG_CHANGED: 'config:changed',

  HW_SNAPSHOT: 'hw:snapshot',
  HW_HISTORY: 'hw:history',
  HW_METRICS: 'hw:metrics',
  HW_SWITCH_SOURCE: 'hw:switchSource',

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
