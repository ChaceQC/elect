import { useRef, useState } from 'react'
import { apiClient } from '../../api/client.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { useSession } from '../auth/SessionProvider.jsx'

/** @typedef {import('../../api/generated').components['schemas']['Order']} Order */
/** @param {{order: Order, onChange: (order: Order)=>Promise<unknown>, onRefresh: ()=>Promise<unknown>}} props */
export function OrderRecovery({ order, onChange, onRefresh }) {
  const { profile } = useSession()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const writing = useRef(false)

  async function resume() {
    if (writing.current || !profile) return
    writing.current = true
    setBusy(true)
    setError('')
    try {
      const result = await apiClient.request(`/payment-orders/${order.order_id}/resume-check`, {
        method: 'POST',
        body: { expected_version: order.version },
      })
      await onChange(/** @type {Order} */ (result.data))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '恢复核对结果未确认，请稍后重试。')
      await onRefresh()
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  return <div className="order-recovery">
    <StatusBlock tone="warning" compact title="自动核对已暂停">
      <p>超过 15 分钟未查到付款结果，已暂停自动核对。已付款请点“继续核对原订单”；未付款想重下请点“停止处理此订单”。</p>
      {error && <p className="inline-alert inline-alert-error" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" disabled={busy || !profile} onClick={() => { void resume() }}>
          {busy ? '正在恢复核对…' : '继续核对原订单'}
        </button>
      </div>
    </StatusBlock>
  </div>
}
