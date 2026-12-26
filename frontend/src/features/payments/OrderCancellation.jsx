import { useRef, useState } from 'react'
import { apiClient } from '../../api/client.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'

/** @typedef {import('../../api/generated').components['schemas']['Order']} Order */
/** @param {{order: Order, onChange: (order: Order)=>void}} props */
export function OrderCancellation({ order, onChange }) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const writing = useRef(false)

  async function cancel() {
    if (writing.current) return
    writing.current = true
    setBusy(true)
    setError('')
    try {
      const result = await apiClient.request(`/payment-orders/${order.order_id}/cancel`, {
        method: 'POST',
        body: { expected_version: order.version },
      })
      onChange(/** @type {Order} */ (result.data))
      setConfirm(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '停止处理结果未确认，请稍候查看原订单状态。')
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  return <div className="order-cancellation">
    {error && (
      <StatusBlock tone="error" compact title={error}>
        <p>请等待订单状态更新，再决定是否停止处理。</p>
      </StatusBlock>
    )}
    {confirm ? (
      <StatusBlock tone="warning" compact title="确认停止处理此订单？">
        <p>停止后可重新下单，但不会取消学校订单或退款；旧二维码可能仍有效，请勿再扫。</p>
        <div className="actions">
          <button type="button" className="danger" disabled={busy} onClick={() => { void cancel() }}>
            {busy ? '正在停止处理…' : '确认停止处理'}
          </button>
          <button type="button" className="quiet" disabled={busy} onClick={() => setConfirm(false)}>
            保留原订单
          </button>
        </div>
      </StatusBlock>
    ) : (
      <div className="actions">
        <button type="button" className="danger-quiet" onClick={() => setConfirm(true)}>
          停止处理此订单
        </button>
      </div>
    )}
  </div>
}
