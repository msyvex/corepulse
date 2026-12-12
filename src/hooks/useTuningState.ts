import { useEffect, useState } from 'react'
import type { TuningState } from '../../electron/shared/types'

const initial: TuningState = {
  fan: { enabled: false, appliedAt: null, mode: 'dry-run' },
  overclock: { activeProfileId: 'stock', appliedAt: null, mode: 'dry-run' }
}

export function useTuningState() {
  const [state, setState] = useState<TuningState>(initial)

  useEffect(() => {
    const off = window.api.onTuningState(setState)
    return off
  }, [])

  return state
}
