import { useContext, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { ApiError } from '../../api/client.js'
import { refreshQueryPrefixes } from '../../app/queryClient.js'
import { useOperation } from '../../hooks/useOperation.js'
import { useRequestIntent } from '../../hooks/useRequestIntent.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { PollingNotice } from '../../components/feedback/PollingNotice.jsx'
import { useSession } from '../auth/SessionProvider.jsx'
import { QueryRefreshContext } from './QueryRefreshProvider.jsx'

/** @typedef {{
 * path: string,
 * body?: import('../../api/intents.js').SafeBody,
 * label: string,
 * operationId?: string,
 * autoRefresh?: boolean,
 * resetKey?: string,
 * }} QueryActionOptions */

/** @typedef {{
 * label: string,
 * profileAvailable: boolean,
 * refreshing: boolean,
 * busy: boolean,
 * coolingDown: boolean,
 * remainingSeconds: number,
 * disabled: boolean,
 * unknownAcceptance: boolean,
 * displayError: string,
 * hasError: boolean,
 * operationState: string | null,
 * pollingPaused: boolean,
 * pollingBusy: boolean,
 * hasFeedback: boolean,
 * start: () => Promise<void>,
 * onResumePolling: () => void,
 * }} QueryActionState */

/** @param {QueryActionOptions} options @returns {QueryActionState} */
export function useQueryAction({ path, body = {}, label, operationId, autoRefresh = false, resetKey }) {
  const { user, profile } = useSession()
  const cache = useQueryClient()
  const { controller, submit, busy, coolingDown, remainingSeconds } = useRequestIntent()
  const [intent, setIntent] = useState(/** @type {import('../../api/intents.js').Intent|null} */ (null))
  const [error, setError] = useState('')
  const [rateLimitedError, setRateLimitedError] = useState(false)
  const attempted = useContext(QueryRefreshContext)

  useEffect(() => {
    const recovered = (path ? controller?.restore().find(item => item.path === path) : null)
      ?? (operationId ? controller?.recoverSummaries('operation', [operationId]).find(item => item.id === operationId) : null)
    setIntent(recovered ?? null)
    setError('')
    setRateLimitedError(false)
  }, [controller, path, operationId])

  useEffect(() => {
    setError('')
    setRateLimitedError(false)
  }, [resetKey])

  useEffect(() => {
    if (!coolingDown && rateLimitedError) {
      setError('')
      setRateLimitedError(false)
    }
  }, [coolingDown, rateLimitedError])

  useEffect(() => {
    if (!path || !autoRefresh || !attempted || attempted.has(path) || !controller || busy ||
      profile?.credential_status !== 'active' || !profile.consent.credential_use_allowed) return
    attempted.add(path)
    try {
      const recovered = controller.restore().find(item => item.path === path)
        ?? (operationId ? controller.recoverSummaries('operation', [operationId]).find(item => item.id === operationId) : null)
      const next = recovered ?? controller.create(path, body)
      setIntent(next)
      setError('')
      setRateLimitedError(false)
      // 已受理的请求只恢复轮询；受理未知或限流请求沿用原键及原日期范围。
      if (next.id) return
      void submit(next).then(setIntent).catch(cause => {
        setRateLimitedError(cause instanceof ApiError && cause.status === 429)
        setError(cause instanceof Error ? cause.message : '本次刷新结果未确认，请点击刷新按钮复核。')
      })
    } catch (cause) {
      setRateLimitedError(false)
      setError(cause instanceof Error ? cause.message : '当前请求参数无效，无法发起刷新。')
    }
  }, [autoRefresh, attempted, controller, busy, profile, path, body, operationId, submit])

  const operation = useOperation('operation', intent?.id ?? null, value => {
    if (intent) controller?.forget(intent.key)
    refreshQueryPrefixes(cache, user?.id, ['balance', 'consumption', 'overview', 'bindings', 'samples'])
    if (value.state === 'failed') {
      setRateLimitedError(false)
      setError('本次查询未完成，已保留最近成功数据。')
    }
  })

  const running = Boolean(intent && (!intent.id || !['succeeded', 'failed', 'cancelled'].includes(operation.data?.state ?? '')))
  const refreshing = busy || (Boolean(intent?.id) && running && !operation.pollingPaused)
  const unknownAcceptance = !busy && running && !intent?.id
  const disabled = !profile || busy || coolingDown || (Boolean(intent?.id) && running)
  const operationState = operation.data?.state ?? null
  const rawError = error || operation.error?.message || ''
  const displayError = coolingDown
    ? (rawError && !/请\s*\d+\s*秒后再试/.test(rawError)
      ? `${rawError}（请 ${remainingSeconds} 秒后再试）`
      : rawError
        ? rawError.replace(/请\s*\d+\s*秒后再试/, `请 ${remainingSeconds} 秒后再试`)
        : `操作过于频繁，请 ${remainingSeconds} 秒后再试。`)
    : rawError
  const hasError = Boolean(displayError)
  const hasFeedback = Boolean(
    displayError
    || operationState === 'unknown'
    || operationState === 'cancelled'
    || operation.pollingPaused
    || unknownAcceptance,
  )

  async function start() {
    if (!profile || !controller || busy || coolingDown) return
    /** @type {import('../../api/intents.js').Intent} */
    let next
    try {
      next = running && intent ? intent : controller.create(path, body)
    } catch (cause) {
      setRateLimitedError(false)
      setError(cause instanceof Error ? cause.message : '当前请求参数无效，无法发起刷新。')
      return
    }
    setIntent(next)
    setError('')
    setRateLimitedError(false)
    try {
      setIntent(await submit(next))
    } catch (cause) {
      setRateLimitedError(cause instanceof ApiError && cause.status === 429)
      setError(cause instanceof Error ? cause.message : '本次刷新结果未确认，请点击刷新按钮复核。')
    }
  }

  return {
    label,
    profileAvailable: Boolean(profile),
    refreshing,
    busy,
    coolingDown,
    remainingSeconds,
    disabled,
    unknownAcceptance,
    displayError,
    hasError,
    operationState,
    pollingPaused: operation.pollingPaused,
    pollingBusy: operation.isFetching,
    hasFeedback,
    start,
    onResumePolling: () => { void operation.refresh() },
  }
}

/** @param {{action: QueryActionState, compact?: boolean}} props */
export function QueryActionButton({ action, compact = false }) {
  const buttonText = action.unknownAcceptance ? '复核上次请求' : action.label
  const title = !action.profileAvailable
    ? '学校资料暂不可用'
    : action.coolingDown
      ? `${action.label}（请 ${action.remainingSeconds} 秒后再试）`
      : action.unknownAcceptance
        ? '上次刷新结果未确认，点击复核'
        : compact
          ? action.label
          : undefined
  const ariaLabel = action.coolingDown
    ? `${action.label}，请 ${action.remainingSeconds} 秒后再试`
    : action.unknownAcceptance
      ? `${action.label}，上次刷新结果未确认，点击复核`
      : undefined
  const classes = [
    'quiet',
    'query-action-btn',
    compact ? 'is-compact' : '',
    action.unknownAcceptance ? 'is-attention' : '',
  ].filter(Boolean).join(' ')
  return <>
    <button
      type="button"
      className={classes}
      title={title}
      aria-label={ariaLabel}
      aria-busy={action.refreshing}
      disabled={action.disabled}
      onClick={() => { void action.start() }}
    >
      <RefreshCw className={action.refreshing ? 'refresh-spinning' : undefined} size={14} aria-hidden="true" />
      <span className={compact ? 'sr-only' : undefined}>{buttonText}</span>
    </button>
    {action.refreshing && <span className="sr-only" role="status">正在刷新</span>}
  </>
}

/** @param {{action: QueryActionState, className?: string}} props */
export function QueryActionFeedback({ action, className = '' }) {
  if (!action.hasFeedback) return null
  return <div className={['query-action-feedback', className].filter(Boolean).join(' ')}>
    {action.operationState === 'unknown' && <div className="inline-alert" role="status">查询结果尚未确认，请稍后再试。</div>}
    {action.operationState === 'cancelled' && <div className="inline-alert inline-alert-info" role="status">查询已取消。</div>}
    {action.unknownAcceptance && !action.displayError && <div className="inline-alert" role="status">上次刷新请求尚未确认，请点击刷新按钮复核结果。</div>}
    {action.displayError && <StatusBlock compact tone={action.coolingDown ? 'warning' : 'error'} title={action.displayError} />}
    <PollingNotice paused={action.pollingPaused} busy={action.pollingBusy} onResume={action.onResumePolling} />
  </div>
}

/** @param {QueryActionOptions & {compact?: boolean, hideInlineFeedback?: boolean, onFeedbackChange?: (action: QueryActionState)=>void}} props */
export function QueryAction({ compact = false, hideInlineFeedback = false, onFeedbackChange, ...options }) {
  const action = useQueryAction(options)
  const {
    hasFeedback, hasError, displayError, operationState,
    pollingPaused, pollingBusy, unknownAcceptance, coolingDown, remainingSeconds,
  } = action
  const actionRef = useRef(action)
  actionRef.current = action
  useEffect(() => {
    onFeedbackChange?.(actionRef.current)
  }, [
    onFeedbackChange, hasFeedback, hasError, displayError, operationState,
    pollingPaused, pollingBusy, unknownAcceptance, coolingDown, remainingSeconds,
  ])
  return <div className="query-action">
    <QueryActionButton action={action} compact={compact} />
    {!hideInlineFeedback && <QueryActionFeedback action={action} />}
  </div>
}
