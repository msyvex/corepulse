import { useState } from 'react'

interface RiskConfirmDialogProps {
  title: string
  action: string
  onConfirm: () => void
  onCancel: () => void
}

/** 硬件写入前的二次确认对话框。用户必须主动勾选风险已知晓才能确认。 */
export function RiskConfirmDialog({ title, action, onConfirm, onCancel }: RiskConfirmDialogProps) {
  const [ack, setAck] = useState(false)
  return (
    <div className="modal-mask" onMouseDown={onCancel}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h3>⚠ {title}</h3>
        <p>你正在尝试<strong>直接写入显卡驱动层设置</strong>。请务必了解以下风险：</p>
        <ul>
          <li>错误的偏移或功耗设置可能导致系统不稳定、画面异常或驱动崩溃。</li>
          <li>本操作不刷写固件，所有设置重启后由驱动恢复默认；但运行期间的异常需你自行承担。</li>
          <li>写入通常需要<strong>管理员权限</strong>；部分 GPU / 驱动不支持全部项目，会写入失败。</li>
          <li>温度超过阈值时看门狗会自动回滚，但不保证覆盖所有异常情况。</li>
        </ul>
        <label className="switch-row">
          <span>我已阅读并了解上述风险，自愿继续</span>
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
        </label>
        <div className="modal-actions">
          <button className="btn btn-ghost" onClick={onCancel}>取消</button>
          <button className="btn btn-primary" disabled={!ack} onClick={onConfirm}>{action}</button>
        </div>
      </div>
    </div>
  )
}
