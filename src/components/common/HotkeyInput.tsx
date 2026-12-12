import { useState } from 'react'

interface HotkeyInputProps {
  value: string
  onChange: (value: string) => void
}

function normalizeKey(key: string): string {
  if (/^[a-z]$/i.test(key)) return key.toUpperCase()
  if (key === ' ') return 'Space'
  const map: Record<string, string> = {
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    Enter: 'Return', Escape: 'Escape', Delete: 'Delete', Backspace: 'Backspace'
  }
  return map[key] ?? key
}

export function HotkeyInput({ value, onChange }: HotkeyInputProps) {
  const [capturing, setCapturing] = useState(false)

  return (
    <input
      className={`hotkey-input ${capturing ? 'capturing' : ''}`}
      readOnly
      value={capturing ? '请按下组合键…' : value}
      onFocus={() => setCapturing(true)}
      onBlur={() => setCapturing(false)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') { setCapturing(false); event.currentTarget.blur(); return }
        if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return
        event.preventDefault()
        const parts: string[] = []
        if (event.ctrlKey || event.metaKey) parts.push('CommandOrControl')
        if (event.altKey) parts.push('Alt')
        if (event.shiftKey) parts.push('Shift')
        parts.push(normalizeKey(event.key))
        if (parts.length < 2) return
        onChange(parts.join('+'))
        setCapturing(false)
        event.currentTarget.blur()
      }}
      title="点击后按下组合键，Esc 取消"
    />
  )
}
