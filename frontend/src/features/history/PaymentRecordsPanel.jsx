import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Check, Copy, ReceiptText, RefreshCw } from 'lucide-react'
import { ApiError, apiClient } from '../../api/client.js'
import { Pagination } from '../../components/Pagination.jsx'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { useToast } from '../../components/feedback/Toast.jsx'
import { timestampLabel } from '../../lib/dates.js'
import { copyText, shortId } from '../../lib/errors.js'
import { moneyLabel } from '../../lib/money.js'
import { useSession } from '../auth/SessionProvider.jsx'

/** @type {Record<string, string>} */
const PAYMENT_METHOD_LABELS = {
  '1': '微信支付',
  wechat: '微信支付',
  wx: '微信支付',
  alipay: '支付宝',
  card: '校园卡',
  cash: '现金',
}

/** @param {string|null|undefined} method */
function paymentMethodLabel(method) {
  if (!method) return '—'
  const normalized = method.trim()
  return PAYMENT_METHOD_LABELS[normalized] ?? PAYMENT_METHOD_LABELS[normalized.toLowerCase()] ?? `其他渠道（${normalized}）`
}

/** @param {{bindingId: string, range: import('./DateRangePicker.jsx').Range}} props */
export function PaymentRecordsPanel({ bindingId, range }) {
  const { user, profile } = useSession()
  const toast = useToast()
  const [page, setPage] = useState(1)
  const [retryAt, setRetryAt] = useState(0)
  const [remainingSeconds, setRemainingSeconds] = useState(0)
  const [slowLoading, setSlowLoading] = useState(false)
  const [copiedId, setCopiedId] = useState(/** @type {string|null} */ (null))

  const available = profile?.credential_status === 'active' && profile.consent.credential_use_allowed

  useEffect(() => {
    if (!retryAt) {
      setRemainingSeconds(0)
      return
    }
    const tick = () => {
      const left = Math.ceil((retryAt - Date.now()) / 1000)
      if (left <= 0) {
        setRetryAt(0)
        setRemainingSeconds(0)
      } else {
        setRemainingSeconds(left)
      }
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [retryAt])

  const query = useQuery({
    queryKey: ['payment-records', user?.id, bindingId, range],
    enabled: !!user && available,
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) => {
      try {
        return /** @type {import('../../api/generated').components['schemas']['PaymentRecords']} */ (
          (await apiClient.request(
            `/room-bindings/${bindingId}/payment-records?${new URLSearchParams(range)}`,
            { signal, timeoutMs: 55_000 },
          )).data
        )
      } catch (error) {
        if (error instanceof ApiError) {
          const wait = error.retryAfterSeconds ?? (error.status === 429 ? 60 : 0)
          if (wait > 0) {
            setRetryAt(Date.now() + wait * 1000)
            setRemainingSeconds(wait)
          }
        }
        throw error
      }
    },
  })

  const records = query.data
  const initialLoading = query.isFetching && !records

  useEffect(() => {
    if (!initialLoading) {
      setSlowLoading(false)
      return
    }
    const timer = setTimeout(() => setSlowLoading(true), 3000)
    return () => clearTimeout(timer)
  }, [initialLoading])

  useEffect(() => {
    if (!copiedId) return
    const timer = setTimeout(() => setCopiedId(null), 2000)
    return () => clearTimeout(timer)
  }, [copiedId])

  const coolingDown = remainingSeconds > 0
  const currentPage = Math.min(page, Math.max(1, Math.ceil((records?.items.length ?? 0) / 10)))

  async function refresh() {
    if (coolingDown || query.isFetching || !available) return
    const result = await query.refetch()
    if (!result.error) setPage(1)
  }

  /** @param {string} id */
  async function handleCopy(id) {
    const ok = await copyText(id)
    if (ok) {
      setCopiedId(id)
      toast({ message: '已复制完整订单号', tone: 'success' })
    } else {
      toast({ message: '复制失败，请手动选中复制', tone: 'error' })
    }
  }

  const refreshLabel = coolingDown ? `读取最新缴费记录（请 ${remainingSeconds} 秒后再试）` : '读取最新缴费记录'

  return <section className="card">
    <div className="card-heading">
      <div>
        <h2>缴费明细列表</h2>
        {records && <p className="history-summary tabular">
          总缴费 {moneyLabel(records.total_amount)}
          {!records.complete && ` · 已读取合计 ${moneyLabel(records.known_amount)}`}
        </p>}
      </div>
      <div className="actions">
        {records && <span className="pill tabular">{records.total} 条</span>}
        <button
          type="button"
          className="icon-button"
          aria-label={refreshLabel}
          title={coolingDown ? `请 ${remainingSeconds} 秒后再试` : '读取最新缴费记录'}
          aria-busy={query.isFetching}
          disabled={query.isFetching || !available || coolingDown}
          onClick={() => { void refresh() }}
        >
          <RefreshCw size={16} className={query.isFetching ? 'refresh-spinning' : undefined} aria-hidden="true" />
        </button>
      </div>
    </div>

    {!available && <p className="muted" role="status">学校认证可用后可查询缴费记录。</p>}

    {initialLoading && <>
      <p className="muted" role="status">
        {slowLoading ? '学校缴费系统响应较慢，正在分页拉取所选范围记录，请耐心稍候…' : '正在读取学校缴费记录…'}
      </p>
      <div className="table-skeleton" aria-hidden="true">
        <div className="skeleton-block table-skeleton-row" />
        <div className="skeleton-block table-skeleton-row" />
        <div className="skeleton-block table-skeleton-row" />
      </div>
    </>}

    {query.error && <StatusBlock
      title={query.error.message}
      tone={coolingDown ? 'warning' : 'error'}
      action={{
        label: coolingDown ? `请 ${remainingSeconds} 秒后再试` : '重新读取缴费记录',
        disabled: query.isFetching || coolingDown || !available,
        onClick: () => { void refresh() },
      }}
    >
      {coolingDown && <p>请求正在冷却中，请等待 {remainingSeconds} 秒后再试。</p>}
    </StatusBlock>}

    {records && <>
      {!records.complete && <div className="inline-alert" role="alert">
        <AlertTriangle size={15} aria-hidden="true" />
        <span>学校记录尚未读取完整，总缴费暂不可用。请缩小日期范围或重新读取。</span>
      </div>}
      {query.error && <p className="muted" role="status">正在展示上次成功读取的记录。</p>}
      {!records.items.length && records.complete && <div className="empty">
        <ReceiptText size={29} aria-hidden="true" />
        <p>所选范围内暂无学校已缴费记录。</p>
      </div>}

      {!!records.items.length && <div className="table-scroll" tabIndex={0} role="region" aria-label="缴费明细数据表">
        <table className="samples-table">
          <caption className="sr-only">所选日期范围的学校已缴费记录</caption>
          <thead>
            <tr>
              <th>缴费时间</th>
              <th className="col-num">实缴金额</th>
              <th>支付方式</th>
              <th>学校订单号</th>
            </tr>
          </thead>
          <tbody>
            {records.items.slice((currentPage - 1) * 10, currentPage * 10).map(item => <tr key={item.id}>
              <td data-label="缴费时间" className="tabular">
                <span>{timestampLabel(item.paid_at)}</span>
                {!item.paid_at && <small className="cell-sub">创建于 {timestampLabel(item.created_at)}</small>}
              </td>
              <td data-label="实缴金额" className="col-num tabular">{moneyLabel(item.amount)}</td>
              <td data-label="支付方式">{paymentMethodLabel(item.method)}</td>
              <td data-label="学校订单号" className="order-id-cell">
                <span className="order-id-wrap">
                  <code className="order-id tabular" title={item.id}>{shortId(item.id)}</code>
                  <button
                    type="button"
                    className="quiet copy-button"
                    aria-label={`复制订单号 ${item.id}`}
                    onClick={() => { void handleCopy(item.id) }}
                  >
                    {copiedId === item.id
                      ? <><Check size={13} aria-hidden="true" />已复制</>
                      : <><Copy size={13} aria-hidden="true" />复制</>}
                  </button>
                </span>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div>}

      <Pagination
        page={currentPage}
        total={records.items.length}
        pageSize={10}
        busy={query.isFetching}
        onPageChange={setPage}
      />
    </>}
  </section>
}
