import { useCallback, useEffect, useState } from 'react'
import type { ToastMessage } from '../../electron/shared/types'

export function useToasts(enabled = true) {
  const [toasts, setToasts] = useState<ToastMessage[]>([])

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id))
  }, [])

  useEffect(() => {
    const off = window.api.onToast((message) => {
      if (!enabled) return
      setToasts((prev) => [...prev.slice(-4), message])
      window.setTimeout(() => dismiss(message.id), 5000)
    })
    return off
  }, [dismiss, enabled])

  // 关闭浮窗时清空残留提示
  useEffect(() => {
    if (!enabled) setToasts([])
  }, [enabled])

  return { toasts, dismiss }
}
