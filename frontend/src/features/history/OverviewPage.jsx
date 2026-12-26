import { useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { AlertTriangle, Bell, ChevronRight, Home, Wallet, Zap } from 'lucide-react'
import { apiClient } from '../../api/client.js'
import { PageHeading } from '../../components/layout/PageHeading.jsx'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { moneyLabel } from '../../lib/money.js'
import { useSession } from '../auth/SessionProvider.jsx'
import { useBindings } from '../rooms/useBindings.js'
import { BalancePanel } from './BalancePanel.jsx'
import { ConsumptionTrend } from './LazyTrend.jsx'
import { QueryActionButton, QueryActionFeedback, useQueryAction } from './QueryAction.jsx'
import { RoomSelector, RoomViewNote } from './RoomSelector.jsx'
import { FirstBindingGuide } from '../rooms/FirstBindingGuide.jsx'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** @param {{
 * bindingId: string | null,
 * dailyConsumption: import('../../api/generated').components['schemas']['Consumption'] | null,
 * historyFailed: boolean,
 * }} props */
function OverviewTrendCard({ bindingId, dailyConsumption, historyFailed }) {
  const canSync = Boolean(bindingId && dailyConsumption)
  const syncPath = bindingId ? `/room-bindings/${bindingId}/history-sync` : ''
  /** @type {import('../../api/intents.js').SafeBody} */
  const syncBody = dailyConsumption
    ? { start_date: dailyConsumption.start_date, end_date: dailyConsumption.end_date }
    : {}
  const syncOperationId = dailyConsumption?.sync_operation && ['accepted', 'running'].includes(dailyConsumption.sync_operation.state)
    ? dailyConsumption.sync_operation.id
    : undefined
  const historySync = useQueryAction({
    path: syncPath,
    body: syncBody,
    label: '同步最近14天学校历史',
    operationId: syncOperationId,
    autoRefresh: canSync,
    resetKey: `${bindingId ?? ''}:${dailyConsumption?.start_date ?? ''}:${dailyConsumption?.end_date ?? ''}`,
  })

  return <section className="card overview-trend">
    <div className="card-heading">
      <h2>历史每日消费</h2>
      <div className="actions">
        <span className="pill">最近 14 天</span>
        {canSync && <QueryActionButton action={historySync} compact />}
      </div>
    </div>
    {canSync && <QueryActionFeedback action={historySync} className="trend-feedback" />}
    {historyFailed ? (
      <div className="inline-alert inline-alert-error" role="alert">
        <AlertTriangle size={15} aria-hidden="true" />
        <span>学校历史暂时不可用，余额和监控信息仍可独立查看。</span>
      </div>
    ) : <>
      {dailyConsumption?.buckets.some(b => b.amount !== null)
        ? <ConsumptionTrend buckets={dailyConsumption.buckets} granularity="day" />
        : <div className="empty">暂无已知消费记录。</div>}
      {dailyConsumption?.monitoring_status === 'unavailable' && <div className="inline-alert" role="alert">
        <AlertTriangle size={15} aria-hidden="true" />
        <span>监控估算暂时不可用，正在展示已有学校历史。</span>
      </div>}
    </>}
  </section>
}

export function OverviewPage() {
  const { user } = useSession()
  const bindings = useBindings({ pageSize: 100 })
  const [search, setSearch] = useSearchParams()
  const rawViewing = search.get('binding_id') ?? ''
  const viewingSyntaxInvalid = Boolean(rawViewing) && !UUID_RE.test(rawViewing)
  const viewing = viewingSyntaxInvalid ? '' : rawViewing

  const query = useQuery({
    queryKey: ['overview', user?.id, viewing],
    enabled: !!user && !viewingSyntaxInvalid,
    queryFn: async ({ signal }) => /** @type {import('../../api/generated').components['schemas']['Overview']} */ (
      (await apiClient.request(`/overview${viewing ? `?binding_id=${viewing}` : ''}`, { signal })).data
    ),
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  })
  const control = useQuery({
    queryKey: ['monitor', user?.id],
    enabled: !!user,
    queryFn: async ({ signal }) => /** @type {import('../../api/generated').components['schemas']['Monitor']} */ (
      (await apiClient.request('/monitor', { signal })).data
    ),
  })

  if (!rawViewing && bindings.data && bindings.data.total === 0 && ['empty', 'ready'].includes(bindings.data.sync_status)) {
    return <FirstBindingGuide />
  }

  const overview = query.data
  const bindingId = overview?.viewing_binding_id ?? null
  const defaultBindingId = bindings.data?.default_binding_id ?? overview?.profile?.default_binding?.id ?? null
  const room = bindings.data?.items.find(item => item.id === bindingId)
  const isDefault = !viewing || Boolean(bindingId && defaultBindingId && bindingId === defaultBindingId)
  const defaultRoomName = overview?.profile?.default_binding?.display_name
  const displayName = room?.display_name ?? (isDefault ? defaultRoomName : undefined) ?? (viewing ? '所选寝室' : defaultRoomName ?? '默认寝室')
  const isIndependentView = Boolean(bindingId && defaultBindingId && bindingId !== defaultBindingId)
  const threshold = bindingId && bindingId === control.data?.binding_id ? control.data?.config.threshold : undefined

  /** @param {string} nextId */
  function selectRoom(nextId) {
    const next = new URLSearchParams(search)
    if (!nextId || nextId === defaultBindingId) next.delete('binding_id')
    else next.set('binding_id', nextId)
    setSearch(next)
  }

  const yesterdayAmount = overview?.summary?.yesterday_amount ?? null
  const last14Amount = overview?.summary?.last_14_days_amount ?? null

  return <>
    <PageHeading title="总览">
      <RoomSelector
        items={bindings.data?.items ?? []}
        defaultBindingId={defaultBindingId}
        value={bindingId ?? viewing ?? defaultBindingId ?? ''}
        onChange={selectRoom}
      />
    </PageHeading>
    <RoomViewNote bindingId={bindingId} defaultBindingId={defaultBindingId} />

    {viewingSyntaxInvalid && <StatusBlock
      tone="warning"
      title="链接中的寝室参数无效"
      action={{
        label: '返回默认寝室总览',
        onClick: () => {
          const next = new URLSearchParams(search)
          next.delete('binding_id')
          setSearch(next, { replace: true })
        },
      }}
    >
      <p>当前地址携带的寝室编号格式有误，请返回默认寝室或重新选择寝室。</p>
    </StatusBlock>}

    {!viewingSyntaxInvalid && query.isPending && <>
      <span className="sr-only" role="status">正在读取总览…</span>
      <div className="overview-top" aria-hidden="true">
        <div className="skeleton-block overview-skeleton-hero" />
        <div className="skeleton-block overview-skeleton-hero" />
      </div>
      <div className="stat-grid" aria-hidden="true">
        <div className="skeleton-block overview-skeleton-stat" />
        <div className="skeleton-block overview-skeleton-stat" />
        <div className="skeleton-block overview-skeleton-stat" />
      </div>
      <div className="skeleton-block overview-skeleton-trend" aria-hidden="true" />
    </>}

    {!viewingSyntaxInvalid && query.error && <StatusBlock
      title={query.error.message}
      error
      action={{ label: '重新读取总览', onClick: () => { void query.refetch() } }}
    />}

    {!viewingSyntaxInvalid && overview && <>
      <div className="overview-top">
        {bindingId ? (
          <BalancePanel
            key={bindingId}
            bindingId={bindingId}
            displayName={displayName}
            variant="overview"
            isDefault={isDefault}
            threshold={threshold}
          />
        ) : (
          <StatusBlock title="暂无有效默认寝室">
            <Link className="button-link" to="/rooms">管理我的寝室</Link>
          </StatusBlock>
        )}
        <section className="card user-card">
          <div className="card-heading">
            <h2>用户信息</h2>
            <Home className="tiny-icon" size={19} aria-hidden="true" />
          </div>
          {overview.profile ? (
            <dl>
              <div><dt>学号</dt><dd className="tabular">{overview.profile.student_id}</dd></div>
              <div><dt>默认寝室</dt><dd>{overview.profile.default_binding?.display_name ?? '未设置'}</dd></div>
              <div><dt>预警邮箱</dt><dd>{overview.profile.alert_email ?? <Link to="/monitor">尚未设置，去添加</Link>}</dd></div>
            </dl>
          ) : (
            <p className="muted">个人信息暂时不可用。</p>
          )}
          {overview.component_status.profile === 'partial' && <div className="inline-alert" role="alert">
            <AlertTriangle size={15} aria-hidden="true" />
            <span>部分个人信息暂时不可用。</span>
          </div>}
        </section>
      </div>

      <div className="stat-grid">
        <section className="card stat">
          <div className="stat-label"><span>昨日消费</span><Zap size={18} aria-hidden="true" /></div>
          <div className="stat-value tabular">
            {yesterdayAmount == null
              ? '—'
              : <>{moneyLabel(yesterdayAmount).replace('¥', '')}<small>元</small></>}
          </div>
          {yesterdayAmount == null
            ? <p className="muted">昨日消费尚未取得</p>
            : overview.summary?.yesterday_estimated_amount != null && <p className="muted">含余额变化估算</p>}
        </section>

        <section className="card stat">
          <div className="stat-label"><span>近 14 天消费</span><Wallet size={18} aria-hidden="true" /></div>
          <div className="stat-value tabular">
            {last14Amount == null
              ? '—'
              : <>{moneyLabel(last14Amount).replace('¥', '')}<small>元</small></>}
          </div>
          {overview.summary && <p className="muted">
            已知{overview.summary.known_days}/{overview.summary.expected_days}天
            {!overview.summary.complete && (overview.summary.known_days === 0 ? ' · 暂无金额数据' : ' · 部分数据，合计可能不完整')}
            {overview.daily_consumption?.summary.estimated_amount != null ? '，含余额变化估算' : ''}
          </p>}
        </section>

        <section className="card stat">
          <div className="stat-label">
            <Link to="/monitor" className="stat-link">
              <span>监控状态</span>
              <ChevronRight size={15} aria-hidden="true" />
            </Link>
            <Bell size={18} aria-hidden="true" />
          </div>
          <div className="stat-value">{overview.monitor ? (overview.monitor.enabled ? '已开启' : '未开启') : '—'}</div>
          {overview.monitor?.enabled && overview.monitor.health !== 'healthy' && (
            <p className="muted">
              {overview.monitor.health === 'degraded' ? '采集部分异常' : '采集暂不可用'} · <Link className="stat-inline-link" to="/monitor">查看状态</Link>
            </p>
          )}
          {isIndependentView && <p className="muted">仅监控默认寝室</p>}
        </section>
      </div>

      <OverviewTrendCard
        key={bindingId ?? 'none'}
        bindingId={bindingId}
        dailyConsumption={overview.daily_consumption}
        historyFailed={overview.component_status.history === 'failed'}
      />
    </>}
  </>
}
