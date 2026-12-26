import { useState } from 'react'
import { useRequestIntent } from '../../hooks/useRequestIntent.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { ApiError } from '../../api/client.js'
import { isFeatureRejected } from '../../api/intents.js'

/** @param {{onAccepted: (id: string)=>void}} props */
export function BindingRecovery({ onAccepted }) {
  const { controller, submit, busy } = useRequestIntent()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const pending = controller?.restore().filter(item => (item.path === '/room-bindings' || item.method === 'DELETE') && !item.id) ?? []

  /** @param {import('../../api/intents.js').Intent} intent */
  async function retry(intent) {
    setError('')
    setNotice('')
    try {
      const value = await submit(intent)
      if (value.id) onAccepted(value.id)
    } catch (cause) {
      if (cause instanceof ApiError && cause.existingOperationId) {
        onAccepted(cause.existingOperationId)
      } else {
        setError(cause instanceof ApiError ? cause.message : '暂时无法确认提交结果，请稍后重试。')
      }
      if (isFeatureRejected(cause) || cause instanceof ApiError && [400, 403, 404, 409, 422].includes(cause.status)) {
        controller?.forget(intent.key)
      }
    }
  }

  return <>
    {pending.map(intent => (
      <StatusBlock
        key={intent.key}
        tone="warning"
        compact
        title={intent.method === 'DELETE' ? '有一笔删除绑定结果尚未确认' : '有一笔新增绑定结果尚未确认'}
      >
        <p>将继续核对上次提交的结果，不会重复向学校发送新请求。</p>
        <div className="actions">
          <button type="button" disabled={busy} onClick={() => { void retry(intent) }}>继续确认结果</button>
          <button
            type="button"
            className="quiet"
            disabled={busy}
            onClick={() => {
              controller?.forget(intent.key)
              setError('')
              setNotice('已停止本地重试；如果学校端实际已生效，点击“同步学校绑定”即可查看最新状态。')
            }}
          >
            不再重试
          </button>
        </div>
      </StatusBlock>
    ))}
    {error && <StatusBlock title={error} tone="error" compact />}
    {notice && <StatusBlock title={notice} compact />}
  </>
}
