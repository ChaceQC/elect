import { useRef, useState } from 'react'
import { ApiError } from '../../api/client.js'
import { isFeatureRejected } from '../../api/intents.js'
import { Modal } from '../../components/Modal.jsx'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { useRequestIntent } from '../../hooks/useRequestIntent.js'
import { useNow } from '../../hooks/useNow.js'
import { serverNow } from '../../lib/dates.js'

/** @param {{candidate: import('./CandidateSearch.jsx').Candidate, onCancel: ()=>void,
 * onAccepted: (id: string)=>void, cancelLabel?: string}} props */
export function BindingConfirmView({ candidate, onCancel, onAccepted, cancelLabel = '取消' }) {
  const { controller, submit, busy } = useRequestIntent()
  const intent = useRef(/** @type {import('../../api/intents.js').Intent|null} */ (null))
  const submitting = useRef(false)
  const [error, setError] = useState('')
  const now = serverNow(useNow())

  async function bind() {
    if (!controller || submitting.current) return
    submitting.current = true
    setError('')
    try {
      intent.current ??= controller.create('/room-bindings', { candidate_id: candidate.candidate_id })
      const accepted = await submit(intent.current)
      if (accepted.id) onAccepted(accepted.id)
    } catch (cause) {
      if (cause instanceof ApiError && cause.existingOperationId) {
        onAccepted(cause.existingOperationId)
      } else {
        setError(cause instanceof ApiError ? cause.message : '暂时无法确认绑定结果，请重试或查看操作进度。')
      }
      if ((isFeatureRejected(cause) || cause instanceof ApiError && [400, 403, 404, 409, 422].includes(cause.status)) && intent.current) {
        controller.forget(intent.current.key)
        intent.current = null
      }
    } finally {
      submitting.current = false
    }
  }

  const expired = Date.parse(candidate.expires_at) <= now
  return <div className="binding-confirm">
    <p>即将绑定寝室 <strong>{candidate.display_name}</strong>。</p>
    <p className="muted">若已有默认寝室，本次新增不会改变原默认；若这是首次绑定，学校确认后将自动设为默认寝室。</p>
    {expired && !intent.current && (
      <StatusBlock title="房间信息已过期，请返回重新获取" tone="warning" compact />
    )}
    {error && <StatusBlock title={error} tone="error" compact />}
    <div className="modal-actions">
      <button type="button" className="quiet" disabled={busy} onClick={onCancel}>{cancelLabel}</button>
      <button type="button" disabled={busy || (expired && !intent.current)} onClick={() => { void bind() }}>
        {busy ? '正在提交…' : intent.current ? '重试绑定' : '确认绑定'}
      </button>
    </div>
  </div>
}

/** @param {{candidate: import('./CandidateSearch.jsx').Candidate, onClose: ()=>void,
 * onAccepted: (id: string)=>void}} props */
export function BindingDialog({ candidate, onClose, onAccepted }) {
  return <Modal open title="确认新增寝室绑定" onClose={onClose}>
    <BindingConfirmView
      candidate={candidate}
      cancelLabel="取消"
      onCancel={onClose}
      onAccepted={id => {
        onAccepted(id)
        onClose()
      }}
    />
  </Modal>
}
