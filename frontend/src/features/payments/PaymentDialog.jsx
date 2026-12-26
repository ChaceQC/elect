import { useEffect, useId, useRef, useState } from 'react'
import Decimal from 'decimal.js'
import { Building2 } from 'lucide-react'
import { ApiError } from '../../api/client.js'
import { isFeatureRejected } from '../../api/intents.js'
import { Modal } from '../../components/Modal.jsx'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { useRequestIntent } from '../../hooks/useRequestIntent.js'
import { stripTrailingZeros, validateAmount } from '../../lib/money.js'
import { usePaymentCapability } from './usePaymentCapability.js'
import { OrderStatus } from './OrderStatus.jsx'

const PRESET_AMOUNTS = ['1.00', '10.00', '20.00', '50.00', '100.00']
const DECIMAL_INPUT = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/

/** @param {string} raw @param {{minimum: string, maximum: string, step: string}|null} limits */
function getAmountError(raw, limits) {
  if (!limits) return ''
  const trimmed = raw.trim()
  if (!trimmed) return '请输入充值金额。'
  if (!DECIMAL_INPUT.test(trimmed)) return '请输入有效的正数金额，最多保留两位小数。'
  const value = new Decimal(trimmed)
  if (!value.isFinite()) return '请输入有效的充值金额。'
  const min = new Decimal(limits.minimum)
  const max = new Decimal(limits.maximum)
  const step = new Decimal(limits.step)
  if (value.lt(min)) return `充值金额不能低于 ${stripTrailingZeros(limits.minimum)} 元。`
  if (value.gt(max)) return `充值金额不能高于 ${stripTrailingZeros(limits.maximum)} 元。`
  if (!value.minus(min).mod(step).isZero()) {
    return `充值金额须从 ${stripTrailingZeros(limits.minimum)} 元起，每次递增 ${stripTrailingZeros(limits.step)} 元。`
  }
  return ''
}

/** @param {{bindingId: string, displayName: string, onClose: ()=>void}} props */
export function PaymentDialog({ bindingId, displayName, onClose }) {
  const { controller, submit, busy } = useRequestIntent()
  const capability = usePaymentCapability(bindingId)
  const rules = capability.data
  const [amount, setAmount] = useState(() => (rules?.min_amount ? stripTrailingZeros(rules.min_amount) : ''))
  const [touched, setTouched] = useState(false)
  const [orderId, setOrderId] = useState(/** @type {string|null} */ (null))
  const [frozen, setFrozen] = useState(/** @type {import('../../api/intents.js').Intent|null} */ (null))
  const [error, setError] = useState('')
  const submitting = useRef(false)
  const initializedDefault = useRef(Boolean(rules?.min_amount))
  const amountInputId = useId()
  const hintId = useId()
  const errorId = useId()

  const restored = controller?.restore().find(
    item => item.kind === 'order' && item.path === '/payment-orders' && item.body.binding_id === bindingId,
  )
  const intent = frozen ?? restored
  const id = orderId ?? rules?.unresolved_order?.order_id ?? intent?.id ?? null

  useEffect(() => { if (id && !orderId) setOrderId(id) }, [id, orderId])

  useEffect(() => {
    if (!rules?.min_amount || initializedDefault.current) return
    initializedDefault.current = true
    const defaultValue = stripTrailingZeros(rules.min_amount)
    setAmount(current => (current === '' ? defaultValue : current))
  }, [rules?.min_amount])

  const trimmed = amount.trim()
  const normalized = DECIMAL_INPUT.test(trimmed) ? new Decimal(trimmed).toFixed(2) : ''
  const limits = rules ? { minimum: rules.min_amount, maximum: rules.max_amount, step: rules.amount_step } : null
  const valid = !!limits && validateAmount(normalized, limits)
  const amountError = rules?.enabled && !intent ? getAmountError(amount, limits) : ''
  const showAmountError = Boolean(amountError && (touched || trimmed !== ''))
  const presets = rules?.enabled && !intent && limits
    ? PRESET_AMOUNTS.filter(value => validateAmount(value, limits))
    : []

  async function create() {
    if (!capability.profileAvailable || !controller || submitting.current || id || (!intent && (!valid || !rules?.enabled))) return
    submitting.current = true
    setError('')
    const request = intent ?? controller.create('/payment-orders', { binding_id: bindingId, amount: normalized }, 'order')
    setFrozen(request)
    try {
      const accepted = await submit(request)
      setOrderId(accepted.id)
    } catch (cause) {
      if (cause instanceof ApiError && cause.existingOperationId) setOrderId(cause.existingOperationId)
      else setError(cause instanceof ApiError ? cause.message : '下单结果暂未确认，请点击下方按钮继续确认上次下单。')
      if (isFeatureRejected(cause) || (cause instanceof ApiError && [400, 403, 404, 422].includes(cause.status))) {
        controller.forget(request.key)
        setFrozen(null)
      }
      void capability.refetch()
    } finally {
      submitting.current = false
    }
  }

  function handleStartNew() {
    void capability.refetch().then(result => {
      const minAmount = result.data?.min_amount ?? rules?.min_amount
      setOrderId(null)
      setFrozen(null)
      setTouched(false)
      setError('')
      if (minAmount) {
        initializedDefault.current = true
        setAmount(stripTrailingZeros(minAmount))
      } else {
        initializedDefault.current = false
        setAmount('')
      }
    })
  }

  const describedBy = [rules ? hintId : '', showAmountError ? errorId : ''].filter(Boolean).join(' ') || undefined

  return <Modal open title="充值电费" onClose={onClose}>
    <div className="payment-room">
      <Building2 size={20} aria-hidden="true" />
      <span>充值寝室：<strong>{displayName}</strong></span>
    </div>
    {!capability.profileAvailable
      ? <StatusBlock tone="warning" compact title="学校资料暂不可用，充值暂不可用" />
      : capability.isPending && <StatusBlock compact title="正在加载充值规则与原订单…" />}
    {capability.error && (
      <StatusBlock
        tone="error"
        compact
        title={capability.error.message}
        action={{ label: '重新加载充值规则', onClick: () => { void capability.refetch() } }}
      />
    )}
    {rules && !rules.enabled && (
      <StatusBlock
        tone={id ? 'warning' : 'info'}
        compact
        title={rules.unavailable_reason ?? '充值暂未开放'}
      />
    )}
    {id ? (
      <OrderStatus key={id} id={id} hideRoomName onStartNew={handleStartNew} />
    ) : (rules?.enabled || intent) && <>
      <div className="payment-amount">
        <label htmlFor={amountInputId}>充值金额（元）</label>
        <input
          id={amountInputId}
          inputMode="decimal"
          maxLength={16}
          placeholder={rules ? `请输入 ${stripTrailingZeros(rules.min_amount)}–${stripTrailingZeros(rules.max_amount)} 元` : '请输入充值金额'}
          value={intent ? String(intent.body.amount) : amount}
          disabled={busy || !!intent || !rules?.enabled}
          aria-invalid={showAmountError ? 'true' : undefined}
          aria-describedby={describedBy}
          onChange={event => {
            const next = event.target.value
            setAmount(next)
            setError('')
            if (next.trim() === '') setTouched(false)
          }}
          onBlur={() => setTouched(true)}
          onKeyDown={event => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            if (valid && !busy && !intent && rules?.enabled) void create()
            else setTouched(true)
          }}
        />
        {rules && (
          <p id={hintId} className="payment-rules-hint">
            单笔 {stripTrailingZeros(rules.min_amount)}–{stripTrailingZeros(rules.max_amount)} 元 · 每次递增 {stripTrailingZeros(rules.amount_step)} 元
          </p>
        )}
        {showAmountError && <p id={errorId} className="form-error" role="alert">{amountError}</p>}
      </div>
      {presets.length > 0 && (
        <div className="payment-presets" role="group" aria-label="快捷充值金额">
          {presets.map(value => {
            const clean = stripTrailingZeros(value)
            const selected = normalized === value
            return (
              <button
                type="button"
                className={selected ? 'quiet selected' : 'quiet'}
                aria-pressed={selected}
                key={value}
                onClick={() => {
                  setAmount(clean)
                  setTouched(true)
                  setError('')
                }}
              >
                {clean} 元
              </button>
            )
          })}
        </div>
      )}
      {intent && (
        <StatusBlock tone="warning" compact title="上次下单结果待确认">
          <p>已锁定寝室与金额，再次点击会继续确认原订单，不会重复下单。</p>
        </StatusBlock>
      )}
      {error && <StatusBlock tone="error" compact title={error} />}
      <div className="modal-actions">
        <button type="button" className="quiet" disabled={busy} onClick={onClose}>取消</button>
        <button
          type="button"
          disabled={!capability.profileAvailable || busy || capability.isPending || (!intent && (!rules?.enabled || !valid))}
          onClick={() => { void create() }}
        >
          {busy ? '正在生成付款码…' : intent ? '继续确认上次下单' : '生成付款码'}
        </button>
      </div>
    </>}
  </Modal>
}
