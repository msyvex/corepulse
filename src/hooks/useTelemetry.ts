import { useEffect, useState } from 'react'
import type { HardwareSnapshot } from '../../electron/shared/types'

export function useTelemetry() {
  const [history, setHistory] = useState<HardwareSnapshot[]>([])

  useEffect(() => {
    let alive = true
    void window.api.getHistory().then((items) => {
      if (alive) setHistory(items)
    })
    const off = window.api.onMetrics((snapshot) => {
      setHistory((prev) => [...prev.slice(-179), snapshot])
    })
    return () => { alive = false; off() }
  }, [])

  return { history, latest: history[history.length - 1] ?? null }
}
