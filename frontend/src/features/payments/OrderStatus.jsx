import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Check, CheckCircle2, Clock, Copy, Loader2, XCircle } from 'lucide-react'
import { apiClient } from '../../api/client.js'
import { isTerminal, pollInterval } from '../../api/operations.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { useToast } from '../../components/feedback/Toast.jsx'
import { usePollingWindow } from '../../hooks/usePollingWindow.js'
import { useRequestIntent } from '../../hooks/useRequestIntent.js'
import { timestampLabel } from '../../lib/dates.js'
import { copyText, errorCodeLabel, shortId } from '../../lib/errors.js'
import { moneyLabel } from '../../lib/money.js'
import { useSession } from '../auth/SessionProvider.jsx'
import { PaymentQr } from './PaymentQr.jsx'
import { OrderCancellation } from './OrderCancellation.jsx'
import { OrderRecovery } from './OrderRecovery.jsx'

/** @typedef {import('../../api/generated').components['schemas']['Order']} Order */
/** @typedef {'done'|'current'|'warning'|'error'|'upcoming'} StepState */

const STATE_LABELS = {
  created: '正在创建订单',
  submitting: '正在向学校下单…',
  awaiting_payment: '等待扫码支付',
  submit_unknown: '下单结果待确认',
  status_unknown: '支付结果待确认',
  paid_confirmed: '支付成功',
  rejected: '下单未通过',
  expired_confirmed: '订单已过期',
  closed_confirmed: '订单已关闭',
}

const STEP_TITLES = ['创建订单', '微信扫码', '确认到账']

/** @param {Order} order @returns {[StepState, StepState, StepState]} */
function getStepStates(order) {
  if (order.paid_confirmed || order.state === 'paid_confirmed') return ['done', 'done', 'done']
  const beforeQr = ['created', 'submitting', 'submit_unknown', 'rejected'].includes(order.state)
  if (order.cancelled_at) return beforeQr ? ['warning', 'upcoming', 'upcoming'] : ['done', 'warning', 'upcoming']
  if (order.cancel_pending) return beforeQr ? ['warning', 'upcoming', 'upcoming'] : ['done', 'warning', 'upcoming']
  if (order.state === 'created' || order.state === 'submitting') return ['current', 'upcoming', 'upcoming']
  if (order.state === 'submit_unknown') return ['warning', 'upcoming', 'upcoming']
  if (order.state === 'rejected') return ['error', 'upcoming', 'upcoming']
  if (order.state === 'awaiting_payment') return ['done', order.check_paused ? 'warning' : 'current', 'upcoming']
  if (order.state === 'status_unknown') return ['done', 'warning', 'upcoming']
  return ['done', 'error', 'upcoming']
}

/** @param {Order} order */
function getOrderPresentation(order) {
  if (order.paid_confirmed || order.state === 'paid_confirmed') {
    const desc = order.balance_refresh_state === 'succeeded'
      ? '支付成功，已刷新最新余额。'
      : order.balance_refresh_state === 'failed'
        ? '支付已成功，但自动刷新余额失败，请稍后在寝室页面刷新余额。'
        : order.balance_refresh_state === 'pending'
          ? '支付已成功，正在为你刷新最新余额…'
          : '支付已成功，请以学校最新余额为准。'
    return { title: STATE_LABELS.paid_confirmed, description: desc, tone: /** @type {'success'} */ ('success'), kind: /** @type {'success'} */ ('success') }
  }
  if (order.cancelled_at) {
    return {
      title: '已停止处理此订单',
      description: '已停止继续处理，现在可以重新下单。不会取消学校订单，也不会退款；旧二维码可能仍有效，请勿再扫。',
      tone: /** @type {'warning'} */ ('warning'),
      kind: /** @type {'warning'} */ ('warning'),
    }
  }
  if (order.cancel_pending) {
    return {
      title: '正在停止处理此订单',
      description: '正在停止本系统继续处理此订单，请等待当前请求完成；此操作不会撤销学校订单。',
      tone: /** @type {'warning'} */ ('warning'),
      kind: /** @type {'loading'} */ ('loading'),
    }
  }
  if (order.state === 'rejected') {
    return { title: STATE_LABELS.rejected, description: '学校未通过本次下单请求，可重新选择金额再次充值。', tone: /** @type {'error'} */ ('error'), kind: /** @type {'error'} */ ('error') }
  }
  if (order.state === 'expired_confirmed') {
    return { title: STATE_LABELS.expired_confirmed, description: '该笔订单已超时过期，如需充值请重新发起。', tone: /** @type {'error'} */ ('error'), kind: /** @type {'error'} */ ('error') }
  }
  if (order.state === 'closed_confirmed') {
    return { title: STATE_LABELS.closed_confirmed, description: '该笔订单已在学校端关闭，如需充值请重新发起。', tone: /** @type {'error'} */ ('error'), kind: /** @type {'error'} */ ('error') }
  }
  if (order.state === 'created' || order.state === 'submitting') {
    return { title: STATE_LABELS[order.state], description: '正在与学校系统通信，请稍候，结果会自动更新。', tone: /** @type {'info'} */ ('info'), kind: /** @type {'loading'} */ ('loading') }
  }
  if (order.state === 'submit_unknown' || order.state === 'status_unknown') {
    return {
      title: STATE_LABELS[order.state],
      description: order.check_paused
        ? '自动核对已暂停，请根据下方提示决定是否继续核对原订单。'
        : '学校暂未返回明确结果，后台会自动继续核对，请勿重复下单。',
      tone: /** @type {'warning'} */ ('warning'),
      kind: /** @type {'warning'} */ ('warning'),
    }
  }
  return {
    title: STATE_LABELS.awaiting_payment,
    description: order.check_paused
      ? '自动核对已暂停，请根据下方提示继续核对或停止处理。'
      : '请扫描下方二维码完成支付，支付完成后结果会自动更新。',
    tone: order.check_paused ? /** @type {'warning'} */ ('warning') : /** @type {'info'} */ ('info'),
    kind: order.check_paused ? /** @type {'warning'} */ ('warning') : /** @type {'waiting'} */ ('waiting'),
  }
}

/** @param {{kind: 'success'|'loading'|'waiting'|'warning'|'error'}} props */
function StatusIcon({ kind }) {
  if (kind === 'success') return <CheckCircle2 size={22} aria-hidden="true" />
  if (kind === 'loading') return <Loader2 size={22} className="refresh-spinning" aria-hidden="true" />
  if (kind === 'warning') return <AlertTriangle size={22} aria-hidden="true" />
  if (kind === 'error') return <XCircle size={22} aria-hidden="true" />
  return <Clock size={22} aria-hidden="true" />
}

/** @param {{id: string, hideRoomName?: boolean, onStartNew?: ()=>void}} props */
export function OrderStatus({ id, hideRoomName = false, onStartNew }) {
  const { user } = useSession()
  const cache = useQueryClient()
  const { controller } = useRequestIntent()
  const toast = useToast()
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef(/** @type {ReturnType<typeof setTimeout>|null} */ (null))
  const polling = usePollingWindow(`${user?.id}:order:${id}`, Infinity)

  const query = useQuery({
    queryKey: ['payment-order', user?.id, id],
    retry: false,
    staleTime: 0,
    enabled: Boolean(user && id && polling.visible),
    queryFn: async ({ signal }) => /** @type {Order} */ (
      (await apiClient.request(`/payment-orders/${id}`, { signal })).data),
    refetchInterval: current => (current.state.data?.cancelled_at || current.state.data?.check_paused) && !current.state.data.paid_confirmed
      ? false
      : pollInterval(
        'order',
        current.state.data?.state === 'paid_confirmed' && current.state.data.balance_refresh_state === 'pending'
          ? 'awaiting_payment'
          : current.state.data?.state,
        polling.elapsed(),
        polling.visible,
      ),
    refetchIntervalInBackground: false,
  })

  const order = query.data
  const refresh = () => { polling.restart(); return query.refetch() }

  /** @param {Order} value */
  const updateOrder = async value => {
    await cache.cancelQueries({ queryKey: ['payment-order', user?.id, id] })
    polling.restart()
    cache.setQueryData(['payment-order', user?.id, id], value)
    await cache.invalidateQueries({ queryKey: ['payment-capabilities', user?.id, value.binding_id] })
  }

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current)
  }, [])

  useEffect(() => {
    if (!order || (!order.cancelled_at && !isTerminal('order', order.state))) return
    for (const intent of controller?.restore() ?? []) {
      if (intent.kind === 'order' && intent.id === id) controller?.forget(intent.key)
    }
    void cache.invalidateQueries({ queryKey: ['payment-capabilities', user?.id, order.binding_id] })
    if (order.paid_confirmed) {
      for (const prefix of ['balance', 'overview', 'bindings', 'binding-view']) {
        void cache.invalidateQueries({ queryKey: [prefix, user?.id] })
      }
    }
  }, [order, controller, cache, user?.id, id])

  async function handleCopyOrderId() {
    if (!order) return
    const ok = await copyText(order.order_id)
    if (ok) {
      setCopied(true)
      toast({ message: '订单号已复制', tone: 'success' })
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(false), 2000)
    } else {
      toast({ message: '复制失败，请稍后重试', tone: 'error' })
    }
  }

  const steps = order ? getStepStates(order) : null
  const presentation = order ? getOrderPresentation(order) : null
  const isActive = Boolean(order && !isTerminal('order', order.state) && !order.cancelled_at)
  const canStartNew = Boolean(
    order && onStartNew && (
      (order.cancelled_at && !order.paid_confirmed) ||
      ['rejected', 'expired_confirmed', 'closed_confirmed'].includes(order.state)
    ),
  )

  return <section className="payment-order" aria-live="polite">
    {query.isPending && <StatusBlock compact title="正在加载订单状态…" />}
    {query.error && <StatusBlock tone="error" compact title={query.error.message} />}
    {order && steps && presentation && <>
      <ol className="order-stepper" aria-label="充值进度">
        {STEP_TITLES.map((stepTitle, index) => {
          const stepState = steps[index]
          return (
            <li
              key={stepTitle}
              className={`order-step order-step-${stepState}`}
              aria-current={stepState === 'current' || stepState === 'warning' || stepState === 'error' ? 'step' : undefined}
            >
              <span className="order-step-badge" aria-hidden="true">
                {stepState === 'done'
                  ? <Check size={14} />
                  : stepState === 'error'
                    ? <XCircle size={14} />
                    : stepState === 'warning'
                      ? <AlertTriangle size={13} />
                      : index + 1}
              </span>
              <span className="order-step-label">{stepTitle}</span>
            </li>
          )
        })}
      </ol>

      <div className={`order-status-head order-status-${presentation.tone}`}>
        <span className="order-status-icon"><StatusIcon kind={presentation.kind} /></span>
        <div className="order-status-copy">
          <div className="order-status-title-row">
            <h3 className="order-status-title">{presentation.title}</h3>
            {isActive && order.check_paused && !order.cancel_pending && (
              <span className="pill pill-warning">已暂停核对</span>
            )}
          </div>
          <p className="order-status-desc">{presentation.description}</p>
        </div>
      </div>

      {order.error_code && (
        <p className="inline-alert inline-alert-error" role="alert">
          最近核对未完成：{errorCodeLabel(order.error_code)}。
        </p>
      )}

      {isActive && !order.cancel_pending && (
        order.check_paused
          ? <OrderRecovery order={order} onChange={updateOrder} onRefresh={refresh} />
          : <PaymentQr order={order} onRefresh={() => { void refresh() }} />
      )}

      <div className="order-meta">
        <div className="order-meta-row">
          <span className="order-meta-label">充值金额</span>
          <strong className="order-meta-amount tabular">{moneyLabel(order.amount)}</strong>
        </div>
        {!hideRoomName && order.binding_display_name && (
          <div className="order-meta-row">
            <span className="order-meta-label">充值寝室</span>
            <span className="order-meta-value">{order.binding_display_name}</span>
          </div>
        )}
        <div className="order-meta-row">
          <span className="order-meta-label">订单号</span>
          <span className="order-id-group">
            <code className="tabular" title={order.order_id}>{shortId(order.order_id)}</code>
            <button
              type="button"
              className="quiet copy-button"
              aria-label="复制完整订单号"
              onClick={() => { void handleCopyOrderId() }}
            >
              {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              {copied ? '已复制' : '复制单号'}
            </button>
          </span>
        </div>
        {order.last_checked_at && (
          <div className="order-meta-row">
            <span className="order-meta-label">最近核对</span>
            <span className="order-meta-value tabular">{timestampLabel(order.last_checked_at)}</span>
          </div>
        )}
      </div>

      {isActive && !order.cancel_pending && (
        <OrderCancellation order={order} onChange={updateOrder} />
      )}

      {canStartNew && (
        <div className="actions order-actions">
          <button type="button" onClick={onStartNew}>重新选择充值金额</button>
        </div>
      )}

      {isActive && <p className="order-footer-note">关闭窗口不会取消订单。</p>}
    </>}
  </section>
}
