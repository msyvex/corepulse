import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent } from 'react'
import type { AppConfig } from '../../electron/shared/types'
import { METRICS } from '../../electron/shared/types'
import { useTelemetry } from '../hooks/useTelemetry'
import { formatValue, statusColor } from '../utils'

export function OverlayApp() {
  const [config, setConfig] = useState<AppConfig | null>(null)
  const { latest } = useTelemetry()
  const drag = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    let alive = true
    void window.api.getConfig().then((value) => { if (alive) setConfig(value) })
    return window.api.onConfigChanged((value) => setConfig(value))
  }, [])

  if (!config || !latest) return null

  const style = { '--overlay-scale': config.overlay.scale } as CSSProperties
  const draggable = !config.overlay.clickThrough

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!draggable) return
    drag.current = { x: event.screenX, y: event.screenY }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return
    const dx = event.screenX - drag.current.x
    const dy = event.screenY - drag.current.y
    drag.current = { x: event.screenX, y: event.screenY }
    void window.api.moveOverlay(dx, dy)
  }
  const onPointerUp = () => { drag.current = null }

  return (
    <div
      className={`ov-root ov-${config.overlay.layout} ${draggable ? 'ov-draggable' : ''}`}
      style={style}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      <div className="ov-brand">CP</div>
      {config.overlay.metrics.map((key) => {
        const meta = METRICS[key]
        const raw = latest.values[key]
        // 读不到的指标显示 --，不用 0 冒充
        const color = raw === undefined ? 'rgba(148,163,184,0.75)' : statusColor(meta, raw)
        return (
          <div className={`ov-item ${key === 'fps' ? 'ov-fps' : ''}`} key={key}>
            <span className="ov-label">{meta.short}</span>
            <span className="ov-value" style={{ color }}>{formatValue(key, raw)}<small>{meta.unit}</small></span>
          </div>
        )
      })}
      {latest.stress && <div className="ov-stress">压力演示</div>}
    </div>
  )
}
