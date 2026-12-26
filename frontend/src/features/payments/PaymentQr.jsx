import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Loader2, QrCode, RefreshCw } from 'lucide-react'
import { ApiError, apiClient } from '../../api/client.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { useRequestIntent } from '../../hooks/useRequestIntent.js'
import { shortTimeLabel } from '../../lib/dates.js'
import { errorCodeLabel } from '../../lib/errors.js'
import { moneyLabel } from '../../lib/money.js'
import { useSession } from '../auth/SessionProvider.jsx'

/** @param {{order: import('../../api/generated').components['schemas']['Order'], onRefresh: ()=>void}} props */
export function PaymentQr({ order, onRefresh }) {
  const { user, profile } = useSession()
  const { controller, submit, busy, coolingDown } = useRequestIntent()
  const [image, setImage] = useState('')
  const [imageError, setImageError] = useState('')
  const [error, setError] = useState('')
  const submitting = useRef(false)

  const query = useQuery({
    queryKey: ['payment-qr', user?.id, order.order_id, order.qr_status],
    retry: false,
    enabled: ['generating', 'ready'].includes(order.qr_status),
    queryFn: async ({ signal }) => apiClient.request(`/payment-orders/${order.order_id}/qr`, { signal, responseType: 'image' }),
    refetchInterval: current => current.state.data?.status === 202 && !['unknown', 'failed'].includes(current.state.data.data?.qr_status) ? 5000 : false,
    refetchIntervalInBackground: false,
  })

  useEffect(() => {
    if (query.data?.status !== 200) {
      setImage('')
      return
    }
    const url = URL.createObjectURL(query.data.data)
    setImage(url)
    setImageError('')
    return () => URL.revokeObjectURL(url)
  }, [query.data])

  async function refresh() {
    if (!profile || !controller || submitting.current || coolingDown) return
    submitting.current = true
    setError('')
    setImageError('')
    const path = `/payment-orders/${order.order_id}/qr-refresh`
    const previous = controller.restore().find(item => item.path === path && !item.id)
    try {
      const accepted = await submit(previous ?? controller.create(path))
      // 服务端订单摘要负责恢复；该刷新受理编号不产生第二个订单。
      controller.forget(accepted.key)
      await query.refetch()
      onRefresh()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '付款码刷新结果未确认，请稍候查看原订单。')
    } finally {
      submitting.current = false
    }
  }

  const qrExpiresLabel = shortTimeLabel(order.qr_expires_at)
  const checkDeadlineLabel = shortTimeLabel(order.check_deadline_at)
  const canRefreshQr = ['awaiting_payment', 'status_unknown'].includes(order.state) && order.qr_status !== 'unknown'
  const showPlaceholderLoading = !image && !imageError && ['generating', 'ready'].includes(order.qr_status)

  const placeholderText = imageError
    ? imageError
    : order.qr_status === 'unknown'
      ? '支付页面结果待确认，暂无法展示付款码。'
      : order.qr_status === 'failed'
        ? '付款码获取失败，原订单仍保留，可重新获取。'
        : order.qr_status === 'expired_confirmed'
          ? '当前付款码已过期，请点击下方重新获取付款码。'
          : order.qr_status === 'not_requested'
            ? '订单确认后将自动生成付款码。'
            : '正在获取付款码…'

  return <div className="payment-qr">
    <div className="payment-qr-header">
      <span className="payment-qr-label">微信扫码充值</span>
      <strong className="payment-qr-amount tabular">{moneyLabel(order.amount)}</strong>
      <p className="payment-qr-guide">请使用微信扫一扫支付</p>
    </div>

    {image && !imageError ? (
      <div className="payment-qr-frame">
        <img
          src={image}
          width={220}
          height={220}
          alt="此充值订单的微信支付二维码"
          onError={() => setImageError('付款码图片加载失败，请点击下方“重新获取付款码”。')}
        />
      </div>
    ) : (
      <div className="payment-qr-placeholder">
        {showPlaceholderLoading
          ? <Loader2 size={28} className="refresh-spinning" aria-hidden="true" />
          : order.qr_status === 'failed' || order.qr_status === 'unknown' || order.qr_status === 'expired_confirmed' || imageError
            ? <AlertTriangle size={28} aria-hidden="true" />
            : <QrCode size={28} aria-hidden="true" />}
        <p>{placeholderText}</p>
      </div>
    )}

    {image && !imageError && (
      <p className="payment-qr-tip">
        {qrExpiresLabel
          ? <>请于 <strong className="tabular">{qrExpiresLabel}</strong> 前扫码支付，完成后结果会自动更新。</>
          : '请尽快使用微信扫码支付，完成后结果会自动更新。'}
      </p>
    )}

    {checkDeadlineLabel && (
      <p className="payment-qr-deadline">
        系统将自动核对支付结果至 <span className="tabular">{checkDeadlineLabel}</span>。
      </p>
    )}

    {(query.error || error) && (
      <StatusBlock tone="error" compact title={error || query.error?.message || '付款码获取失败'} />
    )}

    {order.qr_error_code && (
      <p className="inline-alert inline-alert-error" role="alert">
        付款码异常：{errorCodeLabel(order.qr_error_code, '暂无法获取付款码')}。
      </p>
    )}

    {canRefreshQr && (
      <div className="actions payment-qr-actions">
        <button
          type="button"
          className="quiet"
          disabled={!profile || busy || coolingDown}
          onClick={() => { void refresh() }}
        >
          <RefreshCw className={busy ? 'refresh-spinning' : undefined} size={15} aria-hidden="true" />
          {busy ? '正在获取付款码…' : '重新获取付款码'}
        </button>
      </div>
    )}
  </div>
}
