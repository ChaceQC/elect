import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import Decimal from 'decimal.js'
import { Clock3, Info, RefreshCw } from 'lucide-react'
import { apiClient } from '../../api/client.js'
import { Pagination } from '../../components/Pagination.jsx'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { timestampLabel } from '../../lib/dates.js'
import { moneyLabel, signedMoneyLabel } from '../../lib/money.js'
import { randomId } from '../../lib/uuid.js'
import { useSession } from '../auth/SessionProvider.jsx'

/** @param {string|null} value */
function deltaClass(value) {
  if (value === null) return ''
  const amount = new Decimal(value)
  if (amount.isPositive() && !amount.isZero()) return 'delta-positive'
  if (amount.isNegative()) return 'delta-negative'
  return 'delta-neutral'
}

/** @param {string|null} reading @param {string|null} delta */
function meterLabel(reading, delta) {
  if (reading == null && delta == null) return '—'
  return `${reading ?? '—'} / ${delta ?? '—'}`
}

/** @param {{bindingId: string, range: import('./DateRangePicker.jsx').Range, page: number, onPageChange: (page: number, options?: {replace?: boolean})=>void}} props */
export function SamplesPanel({ bindingId, range, page, onPageChange }) {
  const { user } = useSession()
  const cache = useQueryClient()
  const [snapshot, setSnapshot] = useState(/** @type {string|null} */ (null))
  const [revision, setRevision] = useState(() => randomId())

  const query = useQuery({
    queryKey: ['samples', user?.id, bindingId, range, revision, page, page > 1 ? snapshot : null],
    enabled: !!user,
    queryFn: async ({ signal }) => {
      // 首页重新读取最新集合；后续页按 token 隔离缓存，避免新旧快照混页。
      let token = page > 1 ? snapshot : null
      const path = `/room-bindings/${bindingId}/monitor-samples`
      if (!token && page > 1) {
        const first = await apiClient.request(`${path}?${new URLSearchParams({ ...range, page: '1', page_size: '10' })}`, { signal })
        token = first.data.snapshot_token
      }
      return /** @type {import('../../api/generated').components['schemas']['Samples']} */ (
        (await apiClient.request(
          `${path}?${new URLSearchParams({ ...range, page: String(page), page_size: '10', ...(token ? { snapshot_token: token } : {}) })}`,
          { signal },
        )).data
      )
    },
    staleTime: 60_000,
    refetchInterval: page === 1 ? 60_000 : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: page === 1,
  })

  const samples = query.data
  const activeSnapshot = snapshot ?? samples?.snapshot_token ?? null
  useEffect(() => {
    if (samples) setSnapshot(samples.snapshot_token)
  }, [samples])

  useEffect(() => {
    if (!samples) return
    const maxPage = Math.max(1, Math.ceil(samples.total / samples.page_size))
    if (page > maxPage) onPageChange(maxPage, { replace: true })
  }, [samples, page, onPageChange])

  function reset() {
    onPageChange(1)
    setSnapshot(null)
    setRevision(randomId())
    for (const key of ['consumption', 'overview']) {
      void cache.invalidateQueries({ queryKey: [key, user?.id] })
    }
  }

  return <section className="card">
    <div className="card-heading">
      <h2>监控采集明细</h2>
      <div className="actions">
        {samples && <span className="pill tabular">{samples.total} 条</span>}
        <button
          type="button"
          className="icon-button"
          aria-label="读取最新采集记录"
          title="读取最新采集记录"
          aria-busy={query.isFetching}
          disabled={query.isFetching}
          onClick={reset}
        >
          <RefreshCw className={query.isFetching ? 'refresh-spinning' : undefined} size={16} aria-hidden="true" />
        </button>
      </div>
    </div>

    {query.isPending && !samples && <>
      <span className="sr-only" role="status">正在读取监控采集记录…</span>
      <div className="table-skeleton" aria-hidden="true">
        <div className="skeleton-block table-skeleton-row" />
        <div className="skeleton-block table-skeleton-row" />
        <div className="skeleton-block table-skeleton-row" />
      </div>
    </>}

    {query.error && <StatusBlock
      title={query.error.message}
      error
      action={{ label: '从第一页重新读取', onClick: reset }}
    />}

    {samples && <>
      {!samples.items.length && <div className="empty">
        <Clock3 size={29} aria-hidden="true" />
        <p>{samples.has_monitor_history ? '所选范围内暂无成功采集，历史记录会保留。' : '开启监控后开始积累采集记录。'}</p>
      </div>}

      {!!samples.items.length && <>
        <p className="table-note">
          <Info size={14} aria-hidden="true" />
          <span>余额变化为本次减上次余额（含充值等变动）；止码差值为本次止码减上次成功采集止码。</span>
        </p>
        <div className="table-scroll" tabIndex={0} role="region" aria-label="监控采集数据表">
          <table className="samples-table">
            <caption className="sr-only">所选日期范围的成功采集</caption>
            <thead>
              <tr>
                <th>采集时间</th>
                <th className="col-num">寝室余额</th>
                <th className="col-num">余额变化</th>
                <th className="col-num">电表止码 / 差值</th>
              </tr>
            </thead>
            <tbody>
              {samples.items.map(sample => <tr key={sample.id}>
                <td data-label="采集时间" className="tabular">
                  <span>{timestampLabel(sample.captured_at)}</span>
                  {sample.gap_detected && <small className="cell-sub">采集存在间隔</small>}
                </td>
                <td data-label="寝室余额" className="col-num tabular">{moneyLabel(sample.balance)}</td>
                <td data-label="余额变化" className={`col-num tabular ${deltaClass(sample.balance_delta)}`.trim()}>
                  {signedMoneyLabel(sample.balance_delta)}
                </td>
                <td data-label="电表止码 / 差值" className="col-num tabular">
                  {meterLabel(sample.meter_reading, sample.meter_capture_delta)}
                </td>
              </tr>)}
            </tbody>
          </table>
        </div>
      </>}

      <Pagination
        page={page}
        total={samples.total}
        pageSize={samples.page_size}
        busy={query.isFetching}
        canNext={Boolean(activeSnapshot)}
        onPageChange={nextPage => onPageChange(nextPage)}
      />
    </>}
  </section>
}
