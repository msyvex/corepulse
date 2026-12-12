import { useCallback, useEffect, useState } from 'react'
import type { AutoConfigReport } from '../../electron/shared/types'

/**
 * 硬件自动识别结果。
 * 主进程启动后异步识别，完成时通过 IPC 推送报告；界面无需轮询。
 */
export function useAutoConfig() {
  const [report, setReport] = useState<AutoConfigReport | null>(null)
  const [running, setRunning] = useState(false)

  useEffect(() => {
    let alive = true
    void window.api.getSystemProfile().then((value) => {
      if (alive && value) setReport(value)
    })
    const off = window.api.onAutoProfile((value) => {
      if (alive) setReport(value)
    })
    return () => { alive = false; off() }
  }, [])

  const rerun = useCallback(async (): Promise<AutoConfigReport | null> => {
    setRunning(true)
    try {
      const value = await window.api.runAutoConfig()
      setReport(value)
      return value
    } finally {
      setRunning(false)
    }
  }, [])

  return { report, running, rerun }
}
