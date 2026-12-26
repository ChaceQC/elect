import { useRef, useState } from 'react'
import { ApiError } from '../../api/client.js'
import { isFeatureRejected } from '../../api/intents.js'
import { Modal } from '../../components/Modal.jsx'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { useRequestIntent } from '../../hooks/useRequestIntent.js'

/** @param {{binding: import('../../api/generated').components['schemas']['Binding'], isDefault: boolean,
 * onClose: ()=>void, onAccepted: (id: string)=>void}} props */
export function RemoveBindingDialog({ binding, isDefault, onClose, onAccepted }) {
  const { controller, submit, busy } = useRequestIntent()
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  const submitting = useRef(false)
  const intent = useRef(/** @type {import('../../api/intents.js').Intent|null} */ (null))

  async function remove() {
    if (!controller || submitting.current || !confirmed) return
    submitting.current = true
    setError('')
    try {
      intent.current ??= controller.create(`/room-bindings/${binding.id}`, {}, 'operation', 'DELETE')
      const value = await submit(intent.current)
      if (value.id) onAccepted(value.id)
      onClose()
    } catch (cause) {
      if (cause instanceof ApiError && cause.existingOperationId) {
        onAccepted(cause.existingOperationId)
        onClose()
      } else {
        setError(cause instanceof Error ? cause.message : '暂时无法确认删除结果，请稍后重试或查看操作进度。')
      }
      if ((isFeatureRejected(cause) || cause instanceof ApiError && [400, 403, 404, 409, 422].includes(cause.status)) && intent.current) {
        controller.forget(intent.current.key)
        intent.current = null
      }
    } finally {
      submitting.current = false
    }
  }

  return <Modal open title="删除寝室绑定" onClose={() => { if (!busy) onClose() }}>
    <p>即将解除 <strong>{binding.display_name}</strong> 的学校绑定，历史用电记录会保留。</p>
    {isDefault && (
      <StatusBlock title="这是当前默认寝室" tone="warning" compact>
        <p>解绑完成后默认寝室将被清空，监控会先暂停等待你重新选择默认寝室；确认期间仍可手动关闭监控。</p>
      </StatusBlock>
    )}
    <label className="checkbox-row remove-confirm-check">
      <input type="checkbox" disabled={busy} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
      <span>我确认解除该寝室的学校绑定</span>
    </label>
    {error && <StatusBlock title={error} tone="error" compact />}
    <div className="modal-actions">
      <button type="button" className="quiet" disabled={busy} onClick={onClose}>取消</button>
      <button type="button" className="danger" disabled={!confirmed || busy} onClick={() => { void remove() }}>
        {busy ? '正在提交…' : intent.current ? '重试删除' : '确认删除绑定'}
      </button>
    </div>
  </Modal>
}
