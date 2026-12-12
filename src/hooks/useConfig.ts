import { useCallback, useEffect, useState } from 'react'
import type { AppConfig, ConfigUpdateResult } from '../../electron/shared/types'

export function useConfig() {
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let alive = true
    void window.api.getConfig().then((value) => { if (alive) setConfig(value) })
    const off = window.api.onConfigChanged(setConfig)
    return () => { alive = false; off() }
  }, [])

  const update = useCallback(async (patch: unknown): Promise<ConfigUpdateResult> => {
    setSaving(true)
    try {
      const result = await window.api.updateConfig(patch)
      setConfig(result.config)
      return result
    } finally {
      setSaving(false)
    }
  }, [])

  const reset = useCallback(async () => {
    const value = await window.api.resetConfig()
    setConfig(value)
    return value
  }, [])

  return { config, saving, update, reset }
}
