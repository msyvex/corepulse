import { useCallback, useEffect, useState } from 'react'
import type { BackendStatus } from '../../electron/shared/types'

/** 探测调校后端能力（异步，主进程加载 koffi / NVML） */
export function useBackends() {
  const [backends, setBackends] = useState<BackendStatus[]>([])
  const [probing, setProbing] = useState(true)

  const probe = useCallback(async () => {
    setProbing(true)
    try {
      setBackends(await window.api.probeBackends())
    } finally {
      setProbing(false)
    }
  }, [])

  useEffect(() => { void probe() }, [probe])

  return { backends, probing, probe }
}
