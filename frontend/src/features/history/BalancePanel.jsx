import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ArrowRight, Wallet } from 'lucide-react'
import Decimal from 'decimal.js'
import { apiClient } from '../../api/client.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { serverNow, timestampLabel } from '../../lib/dates.js'
import { isBalanceStale } from '../../lib/balance.js'
import { errorCodeLabel } from '../../lib/errors.js'
import { useSession } from '../auth/SessionProvider.jsx'
import { PaymentEntry } from '../payments/PaymentEntry.jsx'
import { QueryActionButton, QueryActionFeedback, useQueryAction } from './QueryAction.jsx'

/** @param {{bindingId: string, displayName?: string, variant?: 'overview'|'details', isDefault?: boolean, threshold?: string}} props */
export function BalancePanel({ bindingId, displayName, variant = 'details', isDefault = false, threshold }) {
  const { user } = useSession()
  const query = useQuery({
    queryKey: ['balance', user?.id, bindingId],
    enabled: !!user,
    queryFn: async ({ signal }) => /** @type {import('../../api/generated').components['schemas']['Balance']} */ (
      (await apiClient.request(`/room-bindings/${bindingId}/balance`, { signal })).data
    ),
  })
  const balance = query.data
  const [staleTick, setStaleTick] = useState(0)
  const fetchedAtMs = balance?.fetched_at ? Date.parse(balance.fetched_at) : NaN

  useEffect(() => {
    if (!balance || balance.amount == null || balance.stale || !Number.isFinite(fetchedAtMs)) return
    const remaining = fetchedAtMs + 300_000 - serverNow()
    if (remaining <= 0) return
    const timer = setTimeout(() => setStaleTick(value => value + 1), remaining + 50)
    return () => clearTimeout(timer)
  }, [balance, fetchedAtMs])

  const refreshAction = useQueryAction({
    path: `/room-bindings/${bindingId}/balance-refresh`,
    label: '刷新学校余额',
    autoRefresh: true,
    resetKey: bindingId,
  })

  const now = staleTick >= 0 ? serverNow() : serverNow()
  const amountDec = balance?.amount != null ? new Decimal(balance.amount) : null
  const hasAmount = amountDec !== null
  const negative = Boolean(amountDec && amountDec.isNegative())
  const stale = hasAmount && isBalanceStale(balance, now)
  const low = Boolean(amountDec && !negative && threshold != null && amountDec.lt(threshold))
  const overview = variant === 'overview'

  const statusBadge = !balance
    ? null
    : !hasAmount
      ? { label: '余额未知', className: 'pill' }
      : negative
        ? { label: '已欠费', className: 'pill pill-danger' }
        : low
          ? { label: '余额偏低', className: 'pill pill-warning' }
          : stale
            ? { label: '待更新', className: 'pill pill-warning' }
            : threshold != null
              ? { label: '余额充足', className: 'pill pill-success' }
              : { label: '最近余额', className: 'pill' }

  const cardClasses = [
    overview ? 'balance-card' : 'card details-balance',
    negative ? 'is-negative' : '',
  ].filter(Boolean).join(' ')

  const formattedAmount = amountDec
    ? negative
      ? <>-<small>¥</small>{amountDec.abs().toFixed(2)}</>
      : <><small>¥</small>{amountDec.toFixed(2)}</>
    : '—'

  return <section className={cardClasses} aria-label="当前寝室余额">
    <div className={overview ? 'balance-body' : 'details-balance-body'}>
      <div className="balance-main">
        <div className="card-heading">
          <span className="balance-title">
            {overview && <Wallet size={18} aria-hidden="true" />}
            {overview ? '当前电费余额' : `${displayName ?? '当前寝室'} · 电费余额`}
          </span>
          {statusBadge && <span className={statusBadge.className}>{statusBadge.label}</span>}
        </div>
        {query.isPending && <>
          <div className="skeleton-block balance-skeleton" aria-hidden="true" />
          <span className="sr-only" role="status">正在读取最近成功余额…</span>
        </>}
        {query.error && <StatusBlock compact title={query.error.message} error action={{ label: '重新读取余额', onClick: () => { void query.refetch() } }} />}
        {balance && <>
          <strong className={`balance-amount tabular${negative ? ' is-negative' : ''}`}>{formattedAmount}</strong>
          {overview && <p className="balance-room">
            <span className="balance-room-name">{displayName}</span>
            <span className="balance-room-tag">{isDefault ? '默认寝室' : '独立查看'}</span>
          </p>}
          {!hasAmount && <p className="balance-notice balance-notice-muted">尚未获取有效余额，请点击刷新查询。</p>}
          {negative && <p className="balance-notice balance-notice-danger" role="status">
            当前电费已欠费，请尽快充值{stale ? '；余额已过期，请刷新确认' : ''}。
          </p>}
          {low && <p className="balance-notice balance-notice-warning" role="status">
            当前余额低于预警阈值 {threshold} 元{stale ? '，余额已过期，请刷新确认' : ''}。
          </p>}
          {!negative && !low && stale && <p className="balance-notice balance-notice-warning">余额已过期，请刷新确认</p>}
          {!refreshAction.hasError && balance.error_code && <p className="balance-notice balance-notice-danger" role="alert">
            最近刷新失败：{errorCodeLabel(balance.error_code)}{hasAmount ? '，已保留上次成功余额。' : '，请稍后刷新重试。'}
          </p>}
        </>}
      </div>
      <div className="balance-bottom">
        <span className="balance-updated tabular">最近更新 · {timestampLabel(balance?.fetched_at ?? null)}</span>
        <div className="actions">
          <QueryActionButton action={refreshAction} compact />
          {overview ? <>
            <PaymentEntry compact bindingId={bindingId} displayName={displayName ?? '默认寝室'} />
            <Link className="balance-detail-link" to={`/details?binding_id=${bindingId}`}>
              查看明细 <ArrowRight size={15} aria-hidden="true" />
            </Link>
          </> : displayName && <PaymentEntry bindingId={bindingId} displayName={displayName} />}
        </div>
      </div>
    </div>
    <QueryActionFeedback action={refreshAction} className="balance-feedback" />
  </section>
}
