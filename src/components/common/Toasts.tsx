import type { ToastMessage } from '../../../electron/shared/types'

interface ToastsProps {
  toasts: ToastMessage[]
  onDismiss: (id: string) => void
}

const icon: Record<ToastMessage['level'], string> = {
  info: 'i',
  success: '✓',
  warning: '!',
  error: '×'
}

export function Toasts({ toasts, onDismiss }: ToastsProps) {
  return (
    <div className="toast-stack">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.level}`} role="status">
          <span className="toast-icon">{icon[toast.level]}</span>
          <div className="toast-body">
            <div className="toast-title">{toast.title}</div>
            {toast.detail && <div className="toast-detail">{toast.detail}</div>}
          </div>
          <button className="toast-close" onClick={() => onDismiss(toast.id)} aria-label="关闭提示">×</button>
        </div>
      ))}
    </div>
  )
}
