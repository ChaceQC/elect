import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Play } from 'lucide-react'
import { apiClient } from '../../api/client.js'
import { refreshQueryPrefixes } from '../../app/queryClient.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { PollingNotice } from '../../components/feedback/PollingNotice.jsx'
import { useOperation } from '../../hooks/useOperation.js'
import { useRequestIntent } from '../../hooks/useRequestIntent.js'
import { timestampLabel } from '../../lib/dates.js'
import { errorCodeLabel } from '../../lib/errors.js'
import { useSession } from '../auth/SessionProvider.jsx'

/** @typedef {import('../../api/generated').components['schemas']['Run']} Run */

const RUN_STATE_LABELS = {
  pending: '等待采集',
  running: '正在采集',
  retry_wait: '等待重试',
  cancel_requested: '正在取消',
  succeeded: '采集已完成',
  failed: '采集失败',
  cancelled: '已取消',
}

/** @param {Run['state']} state */
function runPillClass(state) {
  if (state === 'succeeded') return 'pill pill-success'
  if (state === 'failed') return 'pill pill-danger'
  if (state === 'retry_wait' || state === 'cancel_requested') return 'pill pill-warning'
  return 'pill'
}

/** @param {{monitor: import('./draft.js').Monitor}} props */
export function RunControls({ monitor }) {
  const { user, profile } = useSession()
  const cache = useQueryClient()
  const { controller, submit, busy, coolingDown } = useRequestIntent()
  const [intent, setIntent] = useState(/** @type {import('../../api/intents.js').Intent|null} */ (null))
  const [error, setError] = useState('')
  const [cancelling, setCancelling] = useState(false)

  useEffect(() => {
    const saved = controller?.restore().find(item => item.kind === 'run')
    const current = monitor.current_run?.id ?? monitor.last_run?.id
    const recovered = current ? controller?.recoverSummaries('run', [current]).find(item => item.id === current) : saved
    setIntent(recovered ?? null)
  }, [controller, monitor.current_run?.id, monitor.last_run?.id])

  const operation = useOperation('run', intent?.id ?? null, () => {
    if (intent) controller?.forget(intent.key)
    refreshQueryPrefixes(cache, user?.id, ['monitor', 'balance', 'samples', 'overview', 'bindings'])
  })

  const run = /** @type {Run|undefined} */ (operation.data) ?? monitor.current_run ?? monitor.last_run
  const active = !!run && ['pending', 'running', 'retry_wait', 'cancel_requested'].includes(run.state)
  const waitingAccepted = !!intent?.id && operation.isPending
  const canCancel = !!run && ['pending', 'running', 'retry_wait'].includes(run.state)
  const startDisabled = !profile || busy || coolingDown || active || waitingAccepted || !monitor.config.enabled || monitor.state !== 'active'

  let disabledReason = ''
  if (startDisabled) {
    if (!profile) disabledReason = '学校资料暂不可用，当前无法发起立即采集。'
    else if (!monitor.config.enabled) disabledReason = '开启并保存监控后可立即采集。'
    else if (monitor.state === 'requires_reauth') disabledReason = '请先在“我的账户”中重新完成学校认证。'
    else if (monitor.state === 'blocked_room') disabledReason = '请先设置有效的默认寝室后再采集。'
    else if (monitor.state === 'retargeting') disabledReason = '默认寝室正在切换中，请稍候再试。'
    else if (monitor.state !== 'active') disabledReason = '当前监控状态暂不支持立即采集。'
    else if (active || waitingAccepted) disabledReason = '当前正在采集中，请等待本次完成。'
    else if (coolingDown) disabledReason = '请求过于频繁，请稍候再试。'
    else if (busy) disabledReason = '正在提交采集请求…'
  }

  async function start() {
    if (!profile || !controller || busy || coolingDown) return
    const next = intent && !intent.id ? intent : controller.create('/monitor/runs', {}, 'run')
    setIntent(next)
    setError('')
    try {
      setIntent(await submit(next))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '提交结果尚未确认，可再次点击按钮确认上次请求。')
    }
  }

  async function cancel() {
    if (!run || cancelling) return
    setCancelling(true)
    setError('')
    try {
      await apiClient.request(`/monitor/runs/${run.id}/cancel`, {
        method: 'POST',
        body: { expected_version: run.version },
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '取消结果暂未确认，请稍候查看最新状态。')
    } finally {
      await operation.refresh()
      void cache.invalidateQueries({ queryKey: ['monitor', user?.id] })
      setCancelling(false)
    }
  }

  return <section className="card monitor-run-card" aria-labelledby="run-controls-title">
    <div className="card-heading">
      <h2 id="run-controls-title"><Play size={18} aria-hidden="true" />立即采集</h2>
      {run && <span className={runPillClass(run.state)}>{RUN_STATE_LABELS[run.state]}</span>}
    </div>
    <div className="actions">
      <button type="button" disabled={startDisabled} onClick={() => { void start() }}>
        {busy ? '正在提交…' : intent && !intent.id ? '继续确认上次采集' : '立即采集'}
      </button>
      {canCancel && (
        <button type="button" className="quiet" disabled={cancelling} onClick={() => { void cancel() }}>
          {cancelling ? '正在取消…' : '取消本次采集'}
        </button>
      )}
    </div>
    {disabledReason && <p className="field-hint">{disabledReason}</p>}
    <p className="muted">取消本次采集不会关闭后续定时计划，已完成的采集记录会保留。</p>
    {run && (
      <dl className="monitor-kv">
        <div>
          <dt>本次状态</dt>
          <dd role="status">{RUN_STATE_LABELS[run.state]}</dd>
        </div>
        <div>
          <dt>计划时间</dt>
          <dd className="tabular">{timestampLabel(run.scheduled_for)}</dd>
        </div>
        <div>
          <dt>尝试次数</dt>
          <dd className="tabular">{run.attempts.length} 次</dd>
        </div>
        {run.next_attempt_at && (
          <div>
            <dt>下次重试</dt>
            <dd className="tabular">{timestampLabel(run.next_attempt_at)}</dd>
          </div>
        )}
      </dl>
    )}
    {run && run.binding_id !== monitor.binding_id && (
      <p className="inline-alert inline-alert-info">本次采集对应切换前的寝室，后续计划将使用新的默认寝室。</p>
    )}
    {run?.error_code && (
      <p className="inline-alert inline-alert-error" role="alert">采集失败原因：{errorCodeLabel(run.error_code)}</p>
    )}
    <PollingNotice paused={operation.pollingPaused} busy={operation.isFetching} onResume={() => { void operation.refresh() }} />
    {(error || operation.error) && (
      <StatusBlock title={error || operation.error?.message || '获取采集进度失败'} tone="error" compact />
    )}
  </section>
}
