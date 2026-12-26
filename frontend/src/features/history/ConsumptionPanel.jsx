import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'
import { apiClient } from '../../api/client.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { moneyLabel } from '../../lib/money.js'
import { useSession } from '../auth/SessionProvider.jsx'
import { ConsumptionTrend } from './LazyTrend.jsx'
import { QueryActionButton, QueryActionFeedback, useQueryAction } from './QueryAction.jsx'

/** @param {{bindingId: string, range: import('./DateRangePicker.jsx').Range, granularity: 'day'|'week'|'month', onGranularity: (value: string)=>void}} props */
export function ConsumptionPanel({ bindingId, range, granularity, onGranularity }) {
  const { user } = useSession()
  const query = useQuery({
    queryKey: ['consumption', user?.id, bindingId, range, granularity],
    enabled: !!user,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => /** @type {import('../../api/generated').components['schemas']['Consumption']} */ (
      (await apiClient.request(`/room-bindings/${bindingId}/consumption?${new URLSearchParams({ ...range, granularity })}`, { signal })).data
    ),
    refetchInterval: data => data.state.data?.sync_status === 'loading' ? 2000 : 60_000,
    refetchIntervalInBackground: false,
  })
  const history = query.data
  const syncOperationId = history?.sync_operation && ['accepted', 'running'].includes(history.sync_operation.state)
    ? history.sync_operation.id
    : undefined
  const historySync = useQueryAction({
    path: `/room-bindings/${bindingId}/history-sync`,
    body: range,
    label: '同步所选范围的学校历史',
    operationId: syncOperationId,
    autoRefresh: Boolean(history),
    resetKey: `${bindingId}:${range.start_date}:${range.end_date}`,
  })

  return <section className="card">
    <div className="card-heading">
      <div>
        <h2>历史消费趋势</h2>
        {history && <p className="history-summary tabular">
          已知合计 {moneyLabel(history.summary.amount)} · {history.summary.known_days}/{history.summary.expected_days} 天
          {!history.summary.complete && (history.summary.known_days === 0 ? '（暂无金额数据）' : '（数据不完整）')}
          {history.summary.estimated_amount != null && '，含余额变化估算'}
        </p>}
      </div>
      <div className="actions">
        <QueryActionButton action={historySync} compact />
        <div className="segments" role="group" aria-label="图表粒度">
          {[['month', '月'], ['week', '周'], ['day', '天']].map(([value, label]) => (
            <button
              type="button"
              key={value}
              className={granularity === value ? 'selected' : ''}
              aria-pressed={granularity === value}
              onClick={() => onGranularity(value)}
            >{label}</button>
          ))}
        </div>
      </div>
    </div>

    <QueryActionFeedback action={historySync} className="trend-feedback" />

    {query.isPending && !history && <>
      <div className="skeleton-block consumption-chart" aria-hidden="true" />
      <span className="sr-only" role="status">正在读取消费趋势…</span>
    </>}

    {query.error && <StatusBlock
      title={query.error.message}
      error
      action={{ label: '重新读取历史', onClick: () => { void query.refetch() } }}
    />}

    {history && <div className={query.isPlaceholderData ? 'trend-updating' : undefined} aria-busy={query.isPlaceholderData || undefined}>
      {history.sync_status === 'stale' && <div className="inline-alert" role="alert">
        <AlertTriangle size={15} aria-hidden="true" />
        <span>最近同步失败，正在展示已有历史。</span>
      </div>}
      {history.sync_status === 'failed' && <div className="inline-alert inline-alert-error" role="alert">
        <AlertTriangle size={15} aria-hidden="true" />
        <span>学校历史同步失败，请稍后重试；已有采集估算仍可展示。</span>
      </div>}
      {history.monitoring_status === 'unavailable' && <div className="inline-alert" role="alert">
        <AlertTriangle size={15} aria-hidden="true" />
        <span>监控估算暂时不可用，正在展示已有学校历史。</span>
      </div>}
      {history.buckets.some(b => b.amount !== null)
        ? <ConsumptionTrend buckets={history.buckets} granularity={history.granularity ?? granularity} />
        : <div className="empty">所选范围暂无已知消费记录。</div>}
    </div>}
  </section>
}
