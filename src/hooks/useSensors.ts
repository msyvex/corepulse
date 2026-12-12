import { useCallback, useEffect, useState } from 'react'
import type { SensorBridgeState } from '../../electron/shared/types'

const IDLE: SensorBridgeState = { status: 'not-installed', message: '检测中…', updatedAt: 0 }

/** 内置温度传感器组件的状态与操作 */
export function useSensors(): {
  state: SensorBridgeState
  busy: boolean
  install: () => Promise<void>
  uninstall: () => Promise<void>
} {
  const [state, setState] = useState<SensorBridgeState>(IDLE)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    void window.api.getSensorState().then((next) => {
      if (alive) setState(next)
    })
    const off = window.api.onSensorState((next) => setState(next))
    return () => {
      alive = false
      off()
    }
  }, [])

  const install = useCallback(async () => {
    setBusy(true)
    try {
      setState(await window.api.installSensors())
    } finally {
      setBusy(false)
    }
  }, [])

  const uninstall = useCallback(async () => {
    setBusy(true)
    try {
      setState(await window.api.uninstallSensors())
    } finally {
      setBusy(false)
    }
  }, [])

  return { state, busy: busy || state.status === 'installing', install, uninstall }
}

export function sensorStatusLabel(status: SensorBridgeState['status']): string {
  switch (status) {
    case 'not-installed':
      return '未安装'
    case 'installing':
      return '部署中'
    case 'installed':
      return '已安装'
    case 'ready':
      return '就绪'
    case 'declined':
      return '未授权'
    case 'needs-admin':
      return '需要管理员'
    case 'failed':
      return '部署失败'
  }
}
