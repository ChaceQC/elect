import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Navigate, useParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import { ApiError, apiClient } from '../../api/client.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { PageHeading } from '../../components/layout/PageHeading.jsx'
import { useNow } from '../../hooks/useNow.js'
import { isBalanceStale } from '../../lib/balance.js'
import { serverNow, timestampLabel } from '../../lib/dates.js'
import { useSession } from '../auth/SessionProvider.jsx'
import { BalancePanel } from '../history/BalancePanel.jsx'

export function RoomView() {
  const { user } = useSession()
  const { bindingId } = useParams()
  const cache = useQueryClient()
  const now = serverNow(useNow())

  const query = useQuery({
    queryKey: ['binding-view', user?.id, bindingId],
    enabled: !!user && !!bindingId,
    retry: false,
    queryFn: async ({ signal }) => /** @type {import('../../api/generated').components['schemas']['Binding']} */ (
      (await apiClient.request(`/room-bindings/${bindingId}`, { signal })).data
    ),
  })

  const monitorQuery = useQuery({
    queryKey: ['monitor', user?.id],
    enabled: !!user && !!query.data,
    retry: false,
    staleTime: 30_000,
    queryFn: async ({ signal }) => /** @type {import('../../api/generated').components['schemas']['Monitor']} */ (
      (await apiClient.request('/monitor', { signal })).data
    ),
  })

  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 404) {
      cache.removeQueries({ queryKey: ['binding-view', user?.id, bindingId] })
    }
  }, [query.error, cache, user?.id, bindingId])

  if (query.error instanceof ApiError && query.error.status === 404) {
    return <Navigate to="/rooms" replace state={{ roomUnavailable: true }} />
  }

  const binding = query.data
  const threshold = binding && monitorQuery.data?.binding_id === binding.id
    ? monitorQuery.data.config.threshold
    : undefined
  const stale = binding?.balance?.amount != null && isBalanceStale(binding.balance, now)
  const statusBadge = binding?.status === 'rechecking'
    ? { label: '待复核', cls: 'pill pill-warning' }
    : binding?.status === 'inactive'
      ? { label: '已失效', cls: 'pill pill-danger' }
      : { label: '已绑定', cls: 'pill pill-success' }

  return <>
    <PageHeading title={binding?.display_name ?? '寝室详情'}>
      <Link className="button-link quiet" to="/rooms">
        <ArrowLeft size={16} aria-hidden="true" />返回我的寝室
      </Link>
    </PageHeading>
    <p className="page-description">查看此寝室不会修改默认寝室或监控目标。</p>

    {query.isPending && <StatusBlock title="正在加载寝室信息…" compact />}
    {query.error && (
      <StatusBlock title={query.error.message} tone="error" action={{ label: '重新加载', onClick: () => { void query.refetch() } }} />
    )}

    {binding && <>
      <BalancePanel
        key={binding.id}
        bindingId={binding.id}
        displayName={binding.display_name}
        threshold={threshold}
      />
      <section className="card room-detail-card" aria-labelledby="room-binding-info-title">
        <div className="card-heading">
          <h2 id="room-binding-info-title">绑定信息</h2>
          <span className={statusBadge.cls}>{statusBadge.label}</span>
        </div>
        <dl className="room-info-list">
          <div>
            <dt>寝室名称</dt>
            <dd>{binding.display_name}</dd>
          </div>
          <div>
            <dt>绑定状态</dt>
            <dd>{binding.status === 'rechecking' ? '绑定关系待复核' : binding.status === 'inactive' ? '绑定已失效' : '学校已确认绑定'}</dd>
          </div>
          <div>
            <dt>余额新鲜度</dt>
            <dd>{binding.balance?.amount == null ? '尚未获取余额' : stale ? '余额已过期，建议刷新确认' : '最近余额有效'}</dd>
          </div>
          <div>
            <dt>最近查询时间</dt>
            <dd className="tabular">{timestampLabel(binding.balance?.fetched_at ?? null)}</dd>
          </div>
        </dl>
        <div className="actions">
          <Link className="button-link" to={`/details?binding_id=${binding.id}`}>
            查看消费与采集明细<ArrowRight size={16} aria-hidden="true" />
          </Link>
        </div>
      </section>
    </>}
  </>
}
