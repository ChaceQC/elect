import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, Check, ChevronDown, ChevronUp, Plus, RefreshCw, Search } from 'lucide-react'
import { ApiError, apiClient } from '../../api/client.js'
import { Modal } from '../../components/Modal.jsx'
import { Pagination } from '../../components/Pagination.jsx'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { useToast } from '../../components/feedback/Toast.jsx'
import { PageHeading } from '../../components/layout/PageHeading.jsx'
import { useNow } from '../../hooks/useNow.js'
import { useRequestIntent } from '../../hooks/useRequestIntent.js'
import { isBalanceStale } from '../../lib/balance.js'
import { serverNow } from '../../lib/dates.js'
import { moneyLabel } from '../../lib/money.js'
import { useSession } from '../auth/SessionProvider.jsx'
import { PaymentEntry } from '../payments/PaymentEntry.jsx'
import { BindingConfirmView } from './BindingDialog.jsx'
import { BindingRecovery } from './BindingRecovery.jsx'
import { CandidateSearch } from './CandidateSearch.jsx'
import { RemoveBindingDialog } from './RemoveBindingDialog.jsx'
import { RoomOperationStatus } from './RoomOperationStatus.jsx'
import { bindingUnavailableReason, useBindings } from './useBindings.js'

export function RoomsPage() {
  const { user, profile } = useSession()
  const toast = useToast()
  const location = useLocation()
  const [q, setQ] = useState('')
  const [pickerOpen, setPickerOpen] = useState(() => new URLSearchParams(location.search).get('bind') === '1')
  const [page, setPage] = useState(1)
  const [operationId, setOperationId] = useState(/** @type {string|null} */ (null))
  const [dismissedOps, setDismissedOps] = useState(/** @type {string[]} */ ([]))
  const [opsExpanded, setOpsExpanded] = useState(false)
  const [error, setError] = useState('')
  const [defaultError, setDefaultError] = useState('')
  const [candidate, setCandidate] = useState(/** @type {import('./CandidateSearch.jsx').Candidate|null} */ (null))
  const [defaultBusy, setDefaultBusy] = useState(false)
  const [defaultTarget, setDefaultTarget] = useState(/** @type {{id: string, name: string, version: number}|null} */ (null))
  const [removal, setRemoval] = useState(/** @type {import('../../api/generated').components['schemas']['Binding']|null} */ (null))
  const changingDefault = useRef(false)
  const query = useBindings({ q, page })
  const now = serverNow(useNow())
  const bindingLimit = bindingUnavailableReason(query.data, profile)
  const cache = useQueryClient()

  useEffect(() => {
    if (!query.data) return
    const lastPage = Math.max(1, Math.ceil(query.data.total / 10))
    if (page > lastPage) {
      setPage(lastPage)
      void cache.invalidateQueries({ queryKey: ['bindings', user?.id] })
    }
  }, [query.data, page, cache, user?.id])

  const data = query.data
  const probeBindingId = data?.default_binding_id ?? data?.items[0]?.id ?? ''
  const paymentProbe = useQuery({
    queryKey: ['payment-capabilities', user?.id, probeBindingId],
    enabled: !!user && !!profile && !!probeBindingId,
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => /** @type {import('../../api/generated').components['schemas']['Capabilities']} */ (
      (await apiClient.request(`/payments/capabilities?binding_id=${probeBindingId}`, { signal })).data
    ),
  })
  const globalPaymentDisabled = !profile || (!!paymentProbe.data && !paymentProbe.data.enabled)
  const globalPaymentReason = !profile
    ? '学校资料暂不可用，充值功能当前无法使用。'
    : (paymentProbe.data?.unavailable_reason || '充值功能暂未开放。')

  const { controller, submit, busy } = useRequestIntent()
  const pending = data?.pending_operations.find(item => item.type === 'binding_sync')

  /** @param {string} id */
  function accepted(id) {
    setOperationId(id)
    setDismissedOps(prev => prev.filter(item => item !== id))
    void cache.invalidateQueries({ queryKey: ['bindings', user?.id] })
  }

  /** @param {string} id */
  function dismissOp(id) {
    setDismissedOps(prev => prev.includes(id) ? prev : [...prev, id])
    if (operationId === id) setOperationId(null)
  }

  /** @param {{id: string, name: string, version: number}} target */
  function openDefaultDialog(target) {
    setDefaultError('')
    setDefaultTarget(target)
  }

  function closeDefaultDialog() {
    if (defaultBusy) return
    setDefaultError('')
    setDefaultTarget(null)
  }

  function closePicker() {
    setPickerOpen(false)
    setCandidate(null)
  }

  async function setDefault() {
    if (changingDefault.current || !query.data || !defaultTarget) return
    changingDefault.current = true
    setDefaultBusy(true)
    setDefaultError('')
    try {
      const result = await apiClient.request('/room-preferences/default', {
        method: 'PUT',
        body: { binding_id: defaultTarget.id, expected_version: defaultTarget.version },
      })
      if (result.status === 202) {
        accepted(result.data.operation_id)
      } else {
        await query.refetch()
        toast({ message: '默认寝室已切换。', tone: 'success' })
      }
      setDefaultTarget(null)
      setDefaultError('')
    } catch (cause) {
      setDefaultError(
        cause instanceof ApiError && cause.status === 409
          ? '默认寝室状态已变化，已保留当前选择，请刷新后重试。'
          : '暂时无法确认切换结果，请稍后刷新查看最新状态。'
      )
      await query.refetch()
    } finally {
      changingDefault.current = false
      setDefaultBusy(false)
    }
  }

  async function sync() {
    if (!controller) return
    setError('')
    const retry = controller.restore().find(item => item.path === '/room-bindings/sync' && !item.id)
    try {
      const intent = await submit(retry ?? controller.create('/room-bindings/sync'))
      if (intent.id) accepted(intent.id)
      await cache.invalidateQueries({ queryKey: ['bindings', user?.id] })
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '暂时无法确认同步结果，请稍后重试。')
    }
  }

  const allOpIds = [...new Set([
    operationId,
    data?.default_switch_operation_id,
    data?.binding_removal_operation_id,
    ...(data?.pending_operations.map(item => item.id) ?? []),
  ].filter(/** @returns {id is string} */ id => !!id))]
  const visibleOpIds = allOpIds.filter(id => !dismissedOps.includes(id))
  const shownOpIds = opsExpanded ? visibleOpIds : visibleOpIds.slice(0, 1)

  return <>
    <PageHeading title="选择与绑定" />
    {error && <StatusBlock title={error} tone="error" compact />}
    {location.state?.roomUnavailable && <StatusBlock title="所查看的寝室已不可用，已返回寝室列表" tone="warning" compact />}
    {query.isPending && <StatusBlock title="正在加载寝室列表…" compact />}
    {query.error && (
      <StatusBlock title={query.error.message} tone="error" action={{ label: '重新加载', onClick: () => { void query.refetch() } }} />
    )}

    {visibleOpIds.length > 0 && (
      <section className="ops-tray" aria-label="寝室操作进度">
        {visibleOpIds.length > 1 && (
          <div className="ops-tray-bar">
            <span className="muted">当前有 {visibleOpIds.length} 项处理进度</span>
            <button type="button" className="text-button" onClick={() => setOpsExpanded(prev => !prev)}>
              {opsExpanded ? <>收起其余进度<ChevronUp size={15} aria-hidden="true" /></> : <>展开其余 {visibleOpIds.length - 1} 项<ChevronDown size={15} aria-hidden="true" /></>}
            </button>
          </div>
        )}
        <div className="ops-tray-list">
          {shownOpIds.map(id => <RoomOperationStatus key={id} id={id} onDismiss={dismissOp} />)}
        </div>
      </section>
    )}

    <BindingRecovery onAccepted={accepted} />

    <section className="card">
      <div className="card-heading">
        <h2>已绑定寝室 <span className="count">{data?.total ?? '—'}</span></h2>
        <button type="button" disabled={!!bindingLimit} onClick={() => { setCandidate(null); setPickerOpen(true) }}>
          <Plus size={16} aria-hidden="true" />新增绑定
        </button>
      </div>
      {bindingLimit && (
        <p className="inline-alert inline-alert-info" role="status">
          {query.isError ? '暂时无法确认是否开放新增和删除绑定，请重新加载。' : bindingLimit}
        </p>
      )}
      {data && data.items.length > 0 && globalPaymentDisabled && (
        <p className="inline-alert inline-alert-info" role="status">{globalPaymentReason}</p>
      )}
      {data && data.items.length > 0 && (
        <p className="field-hint">切换默认寝室会同步修改已开启监控的采集与提醒目标。</p>
      )}

      <div className="room-toolbar">
        <label className="search-box">
          <Search size={17} aria-hidden="true" />
          <span className="sr-only">搜索已绑定寝室</span>
          <input
            value={q}
            maxLength={128}
            onChange={event => { setQ(event.target.value); setPage(1) }}
            placeholder="搜索已绑定的楼栋、寝室号"
          />
        </label>
        <button
          type="button"
          className="quiet"
          onClick={() => { void sync() }}
          aria-busy={busy || !!pending}
          disabled={!profile || busy || !!pending || !!data?.binding_removal_operation_id}
        >
          <RefreshCw className={busy || pending ? 'refresh-spinning' : undefined} size={14} aria-hidden="true" />
          同步学校绑定
        </button>
      </div>

      {data && <>
        {['failed', 'stale'].includes(data.sync_status) && (
          <StatusBlock title={data.sync_status === 'stale' ? '学校绑定尚未完成确认' : '暂时未能同步学校绑定'} tone="error" compact>
            <p>请重试同步；当前无法确认学校端最新绑定情况。</p>
          </StatusBlock>
        )}
        {data.sync_status === 'empty' && data.total === 0 && (
          <StatusBlock title="当前还没有绑定寝室" compact>
            <p>点击右上角“新增绑定”查找并绑定你的寝室。</p>
          </StatusBlock>
        )}
        {data.sync_status === 'ready' && data.total === 0 && (
          <StatusBlock title="没有匹配的寝室" compact />
        )}

        {data.items.length > 0 && (
          <ul className="room-list">
            {data.items.map(binding => {
              const isDefault = data.default_binding_id === binding.id
              const balanceStale = binding.balance?.amount != null && isBalanceStale(binding.balance, now)
              const opsBusy = !!data.default_switch_operation_id || !!data.binding_removal_operation_id || defaultBusy
              return (
                <li key={binding.id} className="room-card room-row">
                  <span className="room-icon" aria-hidden="true"><Building2 size={22} /></span>
                  <div className="room-name">
                    <h3>{binding.display_name}</h3>
                    {binding.status !== 'active' && (
                      <p className="muted">{binding.status === 'rechecking' ? '绑定状态待复核' : '绑定已失效'}</p>
                    )}
                  </div>
                  <div className="room-balance">
                    <span className="muted">最近余额{balanceStale ? ' · 已过期' : ''}</span>
                    <strong className="tabular">{binding.balance?.amount == null ? '—' : moneyLabel(binding.balance.amount)}</strong>
                  </div>
                  <div className="room-default-slot">
                    {isDefault ? (
                      <span className="pill pill-success"><Check size={14} aria-hidden="true" />默认寝室</span>
                    ) : (
                      <button
                        type="button"
                        className="quiet"
                        disabled={binding.status !== 'active' || opsBusy}
                        onClick={() => openDefaultDialog({ id: binding.id, name: binding.display_name, version: data.preference_version })}
                      >
                        设为默认
                      </button>
                    )}
                  </div>
                  <div className="room-actions">
                    <Link className="button-link quiet" to={`/rooms/${binding.id}`}>查看寝室</Link>
                    <PaymentEntry bindingId={binding.id} displayName={binding.display_name} hideReason={globalPaymentDisabled} />
                    <button
                      type="button"
                      className="danger-quiet"
                      disabled={!!bindingLimit || binding.status !== 'active' || opsBusy}
                      onClick={() => setRemoval(binding)}
                    >
                      删除绑定
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        {data.items.length > 0 && !data.default_binding_id && (
          <p className="field-hint">
            {data.preference_state === 'blocked'
              ? '默认寝室已清空，请重新选择默认寝室；监控将在选定新目标后恢复。'
              : '首次同步会按学校返回顺序设置默认寝室，完成前请以操作进度为准。'}
          </p>
        )}
        {data.pending_operations_truncated && (
          <p className="field-hint">待完成操作较多，当前仅展示最近 20 条；默认切换进度单独保留。</p>
        )}
        <Pagination
          page={page}
          total={data.total}
          pageSize={10}
          busy={query.isFetching}
          summary={`共 ${data.total} 间寝室`}
          onPageChange={setPage}
        />
      </>}
    </section>

    <Modal open={pickerOpen} title={candidate ? '确认绑定寝室' : '新增绑定寝室'} onClose={closePicker}>
      {bindingLimit ? (
        <StatusBlock title={bindingLimit} tone="warning" compact />
      ) : candidate ? (
        <BindingConfirmView
          key={candidate.candidate_id}
          candidate={candidate}
          cancelLabel="返回重选"
          onCancel={() => setCandidate(null)}
          onAccepted={id => {
            accepted(id)
            setCandidate(null)
            setPickerOpen(false)
          }}
        />
      ) : (
        <CandidateSearch initiallyOpen onBind={setCandidate} />
      )}
    </Modal>

    {defaultTarget && (
      <Modal open title="确认切换默认寝室" onClose={closeDefaultDialog}>
        <p>将默认寝室切换到 <strong>{defaultTarget.name}</strong>。已开启的监控会随之切换，之后采集和提醒均以该寝室为目标。</p>
        {defaultError && <StatusBlock title={defaultError} tone="error" compact />}
        <div className="modal-actions">
          <button type="button" className="quiet" disabled={defaultBusy} onClick={closeDefaultDialog}>取消</button>
          <button type="button" disabled={defaultBusy} onClick={() => { void setDefault() }}>
            {defaultBusy ? '正在提交…' : '确认切换'}
          </button>
        </div>
      </Modal>
    )}

    {removal && (
      <RemoveBindingDialog
        key={removal.id}
        binding={removal}
        isDefault={removal.id === data?.default_binding_id}
        onClose={() => setRemoval(null)}
        onAccepted={accepted}
      />
    )}
  </>
}
