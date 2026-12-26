import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { apiClient } from '../../api/client.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { PageHeading } from '../../components/layout/PageHeading.jsx'
import { addDays, selectableRange, shanghaiDate } from '../../lib/dates.js'
import { useSession } from '../auth/SessionProvider.jsx'
import { useBindings } from '../rooms/useBindings.js'
import { BalancePanel } from './BalancePanel.jsx'
import { ConsumptionPanel } from './ConsumptionPanel.jsx'
import { DateRangePicker } from './DateRangePicker.jsx'
import { SamplesPanel } from './SamplesPanel.jsx'
import { PaymentRecordsPanel } from './PaymentRecordsPanel.jsx'
import { RoomSelector, RoomViewNote } from './RoomSelector.jsx'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function HistoryPage() {
  const { user } = useSession()
  const bindings = useBindings({ pageSize: 100 })
  const control = useQuery({
    queryKey: ['monitor', user?.id],
    enabled: !!user,
    queryFn: async ({ signal }) => /** @type {import('../../api/generated').components['schemas']['Monitor']} */ (
      (await apiClient.request('/monitor', { signal })).data
    ),
  })
  const [search, setSearch] = useSearchParams()
  const [defaultRange] = useState(() => {
    const today = shanghaiDate()
    return { start_date: addDays(today, -29), end_date: today }
  })

  const rawBindingId = search.get('binding_id') ?? ''
  const hasBindingParam = rawBindingId !== ''
  const syntaxInvalid = hasBindingParam && !UUID_RE.test(rawBindingId)
  const bindingsLoaded = Boolean(bindings.data)
  const items = bindings.data?.items ?? []
  const defaultBindingId = bindings.data?.default_binding_id ?? null
  const notFoundInBindings = hasBindingParam && !syntaxInvalid && bindingsLoaded && !items.some(item => item.id === rawBindingId)
  const invalidBinding = syntaxInvalid || notFoundInBindings
  const bindingId = !invalidBinding && bindingsLoaded ? (hasBindingParam ? rawBindingId : defaultBindingId) : null
  const currentRoom = bindingId ? items.find(item => item.id === bindingId) ?? null : null

  const start = search.get('start_date') ?? ''
  const end = search.get('end_date') ?? ''
  const validRange = selectableRange(start, end)
  const range = useMemo(
    () => (validRange ? { start_date: start, end_date: end } : defaultRange),
    [validRange, start, end, defaultRange],
  )
  const selected = search.get('granularity') ?? 'day'
  const granularity = /** @type {'day'|'week'|'month'} */ (['day', 'week', 'month'].includes(selected) ? selected : 'day')
  const requestedPage = Number(search.get('page') ?? '1')
  const page = Number.isSafeInteger(requestedPage) && requestedPage >= 1 ? requestedPage : 1

  useEffect(() => {
    const next = new URLSearchParams(search)
    if ((next.has('start_date') || next.has('end_date')) && !validRange) {
      next.delete('start_date')
      next.delete('end_date')
      next.delete('page')
    }
    if (selected !== granularity) next.delete('granularity')
    if (requestedPage !== page) next.delete('page')
    if (next.toString() !== search.toString()) setSearch(next, { replace: true })
  }, [search, setSearch, validRange, selected, granularity, requestedPage, page])

  const update = useCallback(
    /** @param {Record<string,string|null>} fields @param {{replace?: boolean}} [options] */
    (fields, options = {}) => {
      setSearch(prev => {
        const next = new URLSearchParams(prev)
        for (const [key, value] of Object.entries(fields)) {
          if (value === null) next.delete(key)
          else next.set(key, value)
        }
        return next
      }, { replace: Boolean(options.replace) })
    },
    [setSearch],
  )

  const handlePageChange = useCallback(
    /** @param {number} value @param {{replace?: boolean}} [options] */
    (value, options) => update({ page: value === 1 ? null : String(value) }, options),
    [update],
  )

  const threshold = bindingId && bindingId === control.data?.binding_id ? control.data?.config.threshold : undefined

  return <>
    <PageHeading title="电费明细">
      <RoomSelector
        items={items}
        defaultBindingId={defaultBindingId}
        value={invalidBinding ? rawBindingId : (bindingId ?? defaultBindingId ?? '')}
        onChange={nextId => update({ binding_id: !nextId || nextId === defaultBindingId ? null : nextId, page: null })}
      />
    </PageHeading>
    <RoomViewNote bindingId={bindingId} defaultBindingId={defaultBindingId} />

    {invalidBinding && <StatusBlock
      tone="warning"
      title={syntaxInvalid ? '链接中的寝室参数无效' : '未找到指定的寝室'}
      action={defaultBindingId || items.length > 0 ? {
        label: '查看默认寝室',
        onClick: () => update({ binding_id: null, page: null }, { replace: true }),
      } : undefined}
    >
      <p>{syntaxInvalid
        ? '当前地址携带的寝室编号格式有误，无法加载明细数据。'
        : '该寝室可能已解绑或不在你的绑定列表中，请切回默认寝室或重新绑定。'}</p>
      <div className="actions">
        <Link className="button-link quiet" to="/rooms">管理我的寝室</Link>
      </div>
    </StatusBlock>}

    {!invalidBinding && bindings.isPending && <>
      <span className="sr-only" role="status">正在读取寝室…</span>
      <div className="skeleton-block history-skeleton-balance" aria-hidden="true" />
      <div className="skeleton-block history-skeleton-card" aria-hidden="true" />
    </>}

    {!invalidBinding && bindings.error && <StatusBlock
      title={bindings.error.message}
      error
      action={{ label: '重新读取寝室', onClick: () => { void bindings.refetch() } }}
    />}

    {!invalidBinding && !bindingId && bindings.data && <StatusBlock title="请先选择或绑定寝室">
      <Link className="button-link" to="/rooms">管理我的寝室</Link>
    </StatusBlock>}

    {bindingId && <>
      <BalancePanel
        key={bindingId}
        bindingId={bindingId}
        displayName={currentRoom?.display_name ?? '所选寝室'}
        isDefault={bindingId === defaultBindingId}
        threshold={threshold}
      />
      <DateRangePicker
        key={`${range.start_date}:${range.end_date}`}
        range={range}
        onApply={value => update({ ...value, page: null })}
      />
      <ConsumptionPanel
        bindingId={bindingId}
        range={range}
        granularity={granularity}
        onGranularity={value => update({ granularity: value })}
      />
      <SamplesPanel
        key={`${bindingId}:${range.start_date}:${range.end_date}`}
        bindingId={bindingId}
        range={range}
        page={page}
        onPageChange={handlePageChange}
      />
      <PaymentRecordsPanel
        key={`payments:${bindingId}:${range.start_date}:${range.end_date}`}
        bindingId={bindingId}
        range={range}
      />
    </>}
  </>
}
