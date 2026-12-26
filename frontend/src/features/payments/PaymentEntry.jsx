import { useState } from 'react'
import { CreditCard } from 'lucide-react'
import { PaymentDialog } from './PaymentDialog.jsx'
import { usePaymentCapability } from './usePaymentCapability.js'
import { useRequestIntent } from '../../hooks/useRequestIntent.js'

/** @param {{bindingId: string, displayName: string, disabled?: boolean, compact?: boolean, hideReason?: boolean}} props */
export function PaymentEntry({ bindingId, displayName, disabled = false, compact = false, hideReason = false }) {
  const [target, setTarget] = useState(/** @type {{id: string, name: string}|null} */ (null))
  const capability = usePaymentCapability(bindingId)
  const { controller } = useRequestIntent()
  const recovery = !!capability.data?.unresolved_order ||
    controller?.restore().some(item => item.kind === 'order' && item.body.binding_id === bindingId)
  const available = capability.profileAvailable && capability.data?.enabled
  const checking = capability.profileAvailable && capability.isPending
  const reason = !capability.profileAvailable
    ? '学校资料暂不可用，充值暂不可用'
    : capability.error
      ? '暂时无法确认充值是否开放'
      : (capability.data?.unavailable_reason ?? '')
  const label = recovery
    ? '查看原订单'
    : checking
      ? '正在检查充值…'
      : available
        ? '充值电费'
        : '充值暂不可用'
  return <>
    <span className={`payment-entry${hideReason ? ' payment-entry-inline' : ''}`}>
      <button
        type="button"
        className={compact ? 'text-button' : undefined}
        aria-label={recovery ? '查看原充值订单' : undefined}
        title={!available && !recovery && reason ? reason : undefined}
        disabled={disabled || (!available && !recovery)}
        onClick={() => setTarget({ id: bindingId, name: displayName })}
      >
        <CreditCard size={compact ? 14 : 17} aria-hidden="true" />
        {label}
      </button>
      {!hideReason && !available && !recovery && reason && <small className="field-hint">{reason}</small>}
      {!hideReason && capability.error && (
        <button type="button" className="text-button payment-retry-button" onClick={() => { void capability.refetch() }}>
          重新检查充值
        </button>
      )}
    </span>
    {target && <PaymentDialog key={target.id} bindingId={target.id} displayName={target.name} onClose={() => setTarget(null)} />}
  </>
}
