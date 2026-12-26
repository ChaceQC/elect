import { useEffect, useId, useRef, useState } from 'react'
import { Link, useInRouterContext } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Activity, Bell, Check, Home, Mail, RefreshCw } from 'lucide-react'
import { ApiError, apiClient } from '../../api/client.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { useToast } from '../../components/feedback/Toast.jsx'
import { PageHeading } from '../../components/layout/PageHeading.jsx'
import { timestampLabel } from '../../lib/dates.js'
import { errorCodeLabel } from '../../lib/errors.js'
import { useSession } from '../auth/SessionProvider.jsx'
import { useBindings } from '../rooms/useBindings.js'
import { FIELD_ORDER, draftFrom, parseDraft, validateDraft } from './draft.js'
import { NotificationStatus } from './NotificationStatus.jsx'
import { RunControls } from './RunControls.jsx'

/** @typedef {import('./draft.js').Monitor} Monitor */
/** @typedef {import('./draft.js').Draft} Draft */
/** @typedef {import('./draft.js').DraftErrors} DraftErrors */
/** @typedef {import('./draft.js').ValidatedField} ValidatedField */
/** @typedef {{draft: Draft, baseline: Draft, version: number, bindingId: string|null, review: boolean}} Editor */

const INTERVAL_PRESETS = [60, 120, 360, 720, 1440]

const MONITOR_STATES = {
  active: '已启用',
  disabled: '已关闭',
  requires_reauth: '需要重新认证',
  blocked_room: '需要设置默认寝室',
  retargeting: '默认寝室切换中',
}

const HEALTH_STATES = {
  healthy: '正常',
  degraded: '部分异常',
  unavailable: '暂不可用',
}

/** @param {Monitor} saved @returns {Editor} */
const editorFrom = saved => ({
  draft: draftFrom(saved),
  baseline: draftFrom(saved),
  version: saved.version,
  bindingId: saved.binding_id,
  review: false,
})

/** @param {Monitor['state']} state */
function statePillClass(state) {
  if (state === 'active') return 'pill pill-success'
  if (state === 'disabled') return 'pill'
  if (state === 'retargeting') return 'pill pill-warning'
  return 'pill pill-danger'
}

/** @param {Monitor} current @param {Editor} editor @param {import('../../api/generated').components['schemas']['Binding'][]|undefined} roomList */
function buildConflictDiffs(current, editor, roomList) {
  const saved = draftFrom(current)
  const draft = editor.draft
  const findRoom = (/** @type {string|null} */ id) =>
    !id ? '未设置' : (roomList?.find(item => item.id === id)?.display_name ?? '已变更寝室')
  /** @type {{label: string, currentValue: string, draftValue: string}[]} */
  const diffs = []
  if (editor.bindingId !== current.binding_id) {
    diffs.push({ label: '监控寝室', currentValue: findRoom(current.binding_id), draftValue: findRoom(editor.bindingId) })
  }
  if (saved.enabled !== draft.enabled || saved.enabled !== editor.baseline.enabled) {
    diffs.push({ label: '启用监控', currentValue: saved.enabled ? '已开启' : '已关闭', draftValue: draft.enabled ? '已开启' : '已关闭' })
  }
  if (saved.email !== draft.email || saved.email !== editor.baseline.email) {
    diffs.push({ label: '提醒邮箱', currentValue: saved.email || '未设置', draftValue: draft.email.trim() || '未设置' })
  }
  if (saved.threshold !== draft.threshold || saved.threshold !== editor.baseline.threshold) {
    diffs.push({ label: '低余额阈值', currentValue: `${saved.threshold} 元`, draftValue: `${draft.threshold || '未填写'} 元` })
  }
  if (saved.interval_minutes !== draft.interval_minutes || saved.interval_minutes !== editor.baseline.interval_minutes) {
    diffs.push({ label: '采集间隔', currentValue: `${saved.interval_minutes} 分钟`, draftValue: `${draft.interval_minutes || '未填写'} 分钟` })
  }
  if (saved.repeat_limit !== draft.repeat_limit || saved.repeat_limit !== editor.baseline.repeat_limit) {
    diffs.push({ label: '提醒总次数', currentValue: `${saved.repeat_limit} 次`, draftValue: `${draft.repeat_limit} 次` })
  }
  return diffs
}

export function MonitorPage() {
  const { user, profile } = useSession()
  const inRouter = useInRouterContext()
  const toast = useToast()
  const cache = useQueryClient()
  const bindings = useBindings({ pageSize: 100 })
  const draftKey = ['monitor-draft', user?.id]
  const query = useQuery({
    queryKey: ['monitor', user?.id],
    enabled: !!user,
    queryFn: async ({ signal }) => /** @type {Monitor} */ ((await apiClient.request('/monitor', { signal })).data),
    refetchInterval: 15_000,
  })
  const [editor, setEditor] = useState(/** @type {Editor|null} */ (cache.getQueryData(draftKey) ?? null))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState(/** @type {DraftErrors} */ ({}))
  const [notice, setNotice] = useState('')
  const [detailsOpen, setDetailsOpen] = useState(false)
  const writing = useRef(false)

  const idPrefix = useId()
  const errorIds = {
    email: `${idPrefix}-email-error`,
    threshold: `${idPrefix}-threshold-error`,
    interval_minutes: `${idPrefix}-interval-error`,
    repeat_limit: `${idPrefix}-repeat-error`,
  }
  const hintIds = {
    email: `${idPrefix}-email-hint`,
    threshold: `${idPrefix}-threshold-hint`,
    interval_minutes: `${idPrefix}-interval-hint`,
    repeat_limit: `${idPrefix}-repeat-hint`,
    switch: `${idPrefix}-switch-hint`,
  }

  const emailRef = useRef(/** @type {HTMLInputElement|null} */ (null))
  const thresholdRef = useRef(/** @type {HTMLInputElement|null} */ (null))
  const intervalRef = useRef(/** @type {HTMLInputElement|null} */ (null))
  const repeatRef = useRef(/** @type {HTMLSelectElement|null} */ (null))
  const fieldRefs = {
    email: emailRef,
    threshold: thresholdRef,
    interval_minutes: intervalRef,
    repeat_limit: repeatRef,
  }

  const dirty = !!editor && JSON.stringify(editor.draft) !== JSON.stringify(editor.baseline)

  useEffect(() => {
    if (!query.data || writing.current) return
    const saved = query.data
    setEditor(old => !old || JSON.stringify(old.draft) === JSON.stringify(old.baseline) && !old.review ? editorFrom(saved) : old)
  }, [query.data])

  useEffect(() => {
    if (editor) cache.setQueryData(['monitor-draft', user?.id], editor)
  }, [editor, cache, user?.id])

  useEffect(() => {
    if (!dirty) return
    /** @param {BeforeUnloadEvent} event */
    const guard = event => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [dirty])

  const current = query.data
  const review = !!editor && (!!editor.review || !!current && (editor.version !== current.version || editor.bindingId !== current.binding_id))
  const closeOnly = !!current && !!editor && current.config.enabled && !editor.draft.enabled

  /** @param {Partial<Draft>} values */
  function edit(values) {
    if (writing.current) return
    setEditor(old => old ? { ...old, draft: { ...old.draft, ...values } } : old)
    setNotice('')
    if (error) setError('')
    setFieldErrors(prev => {
      let changed = false
      const next = { ...prev }
      for (const field of FIELD_ORDER) {
        if (field in values && next[field]) {
          delete next[field]
          changed = true
        }
      }
      if ('enabled' in values && !values.enabled && next.email) {
        delete next.email
        changed = true
      }
      return changed ? next : prev
    })
  }

  function discardDraft() {
    if (!current || busy) return
    setEditor(editorFrom(current))
    setFieldErrors({})
    setError('')
    setNotice('')
  }

  function continueFromCurrent() {
    if (!current || !editor || busy) return
    setEditor({
      ...editor,
      baseline: draftFrom(current),
      version: current.version,
      bindingId: current.binding_id,
      review: false,
    })
    setError('')
  }

  async function save() {
    if (writing.current || !current || !editor || !dirty) return
    if (!profile && editor.draft.enabled) {
      setError('学校资料暂不可用，当前仅可关闭监控。')
      return
    }
    let body
    if (closeOnly) {
      body = { enabled: false, expected_version: current.version }
      setFieldErrors({})
    } else {
      const errors = validateDraft(editor.draft)
      const firstInvalid = FIELD_ORDER.find(field => !!errors[field])
      if (firstInvalid) {
        setFieldErrors(errors)
        setError('')
        const target = fieldRefs[firstInvalid].current
        target?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
        target?.focus()
        return
      }
      if (review) {
        setError('请先核对下方冲突差异，再决定保存或放弃修改。')
        return
      }
      body = { ...parseDraft(editor.draft), expected_version: editor.version }
    }

    writing.current = true
    setBusy(true)
    setError('')
    setFieldErrors({})
    setNotice('')
    try {
      await cache.cancelQueries({ queryKey: ['monitor', user?.id] })
      const result = await apiClient.request('/monitor', { method: 'PATCH', body })
      const saved = /** @type {Monitor} */ (result.data)
      cache.setQueryData(['monitor', user?.id], saved)
      setEditor(closeOnly ? { ...editorFrom(saved), draft: { ...editor.draft, enabled: false } } : editorFrom(saved))
      const message = closeOnly
        ? (saved.cancel_pending ? '正在关闭监控，后台任务正在停止。其他修改请另行保存。' : '监控已关闭。其他修改请另行保存。')
        : '监控设置已保存。'
      if (closeOnly) setNotice(message)
      else toast({ message, tone: 'success' })
    } catch (cause) {
      const code = cause instanceof ApiError ? cause.code : ''
      const needsReview = ['VERSION_CONFLICT', 'NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(code)
      setError(
        code === 'VERSION_CONFLICT' ? '设置已被其他地方更新，你的修改已保留，请先核对差异。'
          : code === 'SCHOOL_REAUTH_REQUIRED' ? '请在“我的账户”中重新完成学校认证，然后再保存设置。'
          : code === 'OPERATION_IN_PROGRESS' ? '寝室或学校认证正在更新，请稍后再保存，你的修改已保留。'
          : ['NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(code)
            ? '暂时无法确认是否保存成功，请核对当前生效设置后再决定。'
            : cause instanceof Error ? cause.message : '保存未能完成，请稍后重试。'
      )
      if (needsReview) setEditor(old => old ? { ...old, review: true } : old)
      await query.refetch()
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  const room = bindings.data?.items.find(item => item.id === current?.binding_id)
  const roomName = room?.display_name ?? (current?.binding_id
    ? (bindings.isPending ? '正在加载寝室信息…' : '寝室信息暂不可用')
    : '尚未设置默认寝室')
  const conflictDiffs = review && current && editor ? buildConflictDiffs(current, editor, bindings.data?.items) : []
  const changeRoomLink = inRouter
    ? <Link to="/rooms" className="text-button">去更换</Link>
    : <a href="/rooms" className="text-button">去更换</a>

  return <>
    <PageHeading title="监控与预警" />
    {query.isPending && <StatusBlock title="正在加载监控设置…" compact />}
    {query.error && (
      <StatusBlock title={query.error.message} tone="error" action={{ label: '重新加载', onClick: () => { void query.refetch() } }} />
    )}
    {error && <StatusBlock title={error} tone="error" compact />}
    {notice && <p className="save-notice" role="status">{notice}</p>}

    {current && (
      <section className="monitor-room">
        <span className="room-icon" aria-hidden="true"><Home size={22} /></span>
        <div className="monitor-room-info">
          <p className="muted">当前监控的默认寝室</p>
          <h3>{roomName}</h3>
        </div>
        <div className="monitor-room-meta">
          <span className="pill">跟随默认寝室</span>
          {changeRoomLink}
        </div>
      </section>
    )}

    {editor && (
      <form className="monitor-form" noValidate onSubmit={event => { event.preventDefault(); void save() }}>
        {dirty && (
          <div className="draft-notice" role="status">
            <span>你有未保存的修改。</span>
            <button type="button" className="quiet" disabled={busy} onClick={discardDraft}>放弃修改</button>
          </div>
        )}

        {review && current && (
          <StatusBlock
            title={editor.bindingId !== current.binding_id ? '默认寝室已变化，请先核对新目标' : '当前生效设置已更新，请核对以下差异'}
            tone="warning"
          >
            {conflictDiffs.length > 0 ? (
              <ul className="conflict-diff">
                {conflictDiffs.map(row => (
                  <li key={row.label}>
                    <strong>{row.label}</strong>
                    <span>当前生效：{row.currentValue}</span>
                    <span>你的修改：{row.draftValue}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>当前生效配置版本已更新为 v{current.version}，请确认是否继续保存。</p>
            )}
            <div className="actions">
              <button type="button" className="quiet" disabled={busy} onClick={discardDraft}>放弃我的修改</button>
              <button type="button" className="quiet" disabled={busy} onClick={continueFromCurrent}>以当前为基础继续编辑</button>
            </div>
          </StatusBlock>
        )}

        <div className="monitor-grid">
          <section className="card">
            <div className="card-heading"><h2><Mail size={18} aria-hidden="true" />邮箱与预警</h2></div>
            {current && !current.notification.delivery_enabled && (
              <p role="status" className="inline-alert inline-alert-info">当前环境未启用邮件发送：仍可正常保存设置并定时采集余额，但暂不会发出提醒邮件。</p>
            )}
            <div className="monitor-field">
              <label>
                提醒邮箱
                <input
                  ref={emailRef}
                  disabled={busy}
                  type="email"
                  placeholder="请输入接收提醒的邮箱"
                  value={editor.draft.email}
                  aria-invalid={!!fieldErrors.email}
                  aria-describedby={fieldErrors.email ? errorIds.email : hintIds.email}
                  onChange={event => edit({ email: event.target.value })}
                />
              </label>
              {fieldErrors.email && <p id={errorIds.email} className="form-error" role="alert">{fieldErrors.email}</p>}
              <p id={hintIds.email} className="field-hint">开启监控时必填。</p>
            </div>

            <div className="monitor-field">
              <label>
                低余额阈值（元）
                <input
                  ref={thresholdRef}
                  disabled={busy}
                  inputMode="decimal"
                  value={editor.draft.threshold}
                  aria-invalid={!!fieldErrors.threshold}
                  aria-describedby={fieldErrors.threshold ? errorIds.threshold : hintIds.threshold}
                  onChange={event => edit({ threshold: event.target.value })}
                />
              </label>
              {fieldErrors.threshold && <p id={errorIds.threshold} className="form-error" role="alert">{fieldErrors.threshold}</p>}
              <p id={hintIds.threshold} className="field-hint">0.01–10000 元，最多两位小数。</p>
            </div>
          </section>

          <section className="card">
            <div className="card-heading">
              <h2><Bell size={18} aria-hidden="true" />监控设置</h2>
              <label className="switch">
                <input
                  disabled={busy}
                  aria-label="启用监控"
                  aria-describedby={hintIds.switch}
                  type="checkbox"
                  checked={editor.draft.enabled}
                  onChange={event => edit({ enabled: event.target.checked })}
                />
                <span />
              </label>
            </div>
            <p id={hintIds.switch} className="field-hint">
              开启或关闭开关后需点击保存生效。当前状态：{current?.cancel_pending ? '正在停止后台任务' : current ? MONITOR_STATES[current.state] : '加载中'}。
            </p>

            <div className="monitor-field">
              <label>
                采集间隔（整数分钟）
                <input
                  ref={intervalRef}
                  disabled={busy}
                  inputMode="numeric"
                  value={editor.draft.interval_minutes}
                  aria-invalid={!!fieldErrors.interval_minutes}
                  aria-describedby={fieldErrors.interval_minutes ? errorIds.interval_minutes : hintIds.interval_minutes}
                  onChange={event => edit({ interval_minutes: event.target.value })}
                />
              </label>
              {fieldErrors.interval_minutes && (
                <p id={errorIds.interval_minutes} className="form-error" role="alert">{fieldErrors.interval_minutes}</p>
              )}
              <div className="interval-presets" role="group" aria-label="常用采集间隔">
                {INTERVAL_PRESETS.map(minutes => {
                  const selected = editor.draft.interval_minutes === String(minutes)
                  return (
                    <button
                      key={minutes}
                      type="button"
                      disabled={busy}
                      aria-pressed={selected}
                      className={`quiet interval-chip${selected ? ' selected' : ''}`}
                      onClick={() => edit({ interval_minutes: String(minutes) })}
                    >
                      {minutes} 分钟
                    </button>
                  )
                })}
              </div>
              <p id={hintIds.interval_minutes} className="field-hint">60–1440 分钟；每日 23:00–次日 06:00 暂停定时采集。</p>
            </div>

            <div className="monitor-field">
              <label>
                提醒总次数（包含第一次）
                <select
                  ref={repeatRef}
                  disabled={busy}
                  value={editor.draft.repeat_limit}
                  aria-invalid={!!fieldErrors.repeat_limit}
                  aria-describedby={fieldErrors.repeat_limit ? errorIds.repeat_limit : hintIds.repeat_limit}
                  onChange={event => edit({ repeat_limit: event.target.value })}
                >
                  {[1, 2, 3, 4, 5].map(count => <option key={count} value={String(count)}>{count} 次</option>)}
                </select>
              </label>
              {fieldErrors.repeat_limit && (
                <p id={errorIds.repeat_limit} className="form-error" role="alert">{fieldErrors.repeat_limit}</p>
              )}
              <p id={hintIds.repeat_limit} className="field-hint">余额持续低于阈值时最多提醒的次数（1–5 次）。</p>
            </div>
          </section>
        </div>

        <div className="save-row">
          <button
            type="submit"
            disabled={busy || !dirty || (!profile && editor.draft.enabled) || (review && !closeOnly)}
          >
            <Check size={17} aria-hidden="true" />
            {busy ? '正在保存…' : '保存设置'}
          </button>
          {dirty && (
            <button type="button" className="quiet" disabled={busy} onClick={discardDraft}>放弃修改</button>
          )}
        </div>
      </form>
    )}

    {current && (
      <div className="monitor-runtime">
        <section className="card monitor-summary" aria-labelledby="runtime-overview-title">
          <div className="card-heading">
            <h2 id="runtime-overview-title"><Activity size={18} aria-hidden="true" />运行与提醒概览</h2>
            <span className={statePillClass(current.state)}>
              {current.cancel_pending ? '正在停止' : MONITOR_STATES[current.state]}
            </span>
          </div>

          <dl className="monitor-kv">
            <div>
              <dt>运行状态</dt>
              <dd>{current.cancel_pending ? '正在停止后台任务' : MONITOR_STATES[current.state]}</dd>
            </div>
            <div>
              <dt>采集状态</dt>
              <dd>{HEALTH_STATES[current.health]}</dd>
            </div>
            <div>
              <dt>上次成功采集</dt>
              <dd className="tabular">{timestampLabel(current.last_success_at)}</dd>
            </div>
            <div>
              <dt>下次计划采集</dt>
              <dd className="tabular">{timestampLabel(current.next_run_at)}</dd>
            </div>
            <div>
              <dt>进行中任务</dt>
              <dd className="tabular">{current.in_flight_count} 项</dd>
            </div>
          </dl>

          {current.state === 'requires_reauth' && (
            <p className="inline-alert inline-alert-error" role="alert">学校认证已失效，请前往“我的账户”重新认证后恢复定时采集。</p>
          )}
          {current.state === 'blocked_room' && (
            <p className="inline-alert" role="alert">当前没有可用的默认寝室，请先前往“选择与绑定”设置默认寝室。</p>
          )}
          {current.state === 'retargeting' && (
            <p className="inline-alert inline-alert-info" role="status">默认寝室正在切换中，完成后将自动按新寝室继续监控。</p>
          )}
          {current.cancel_pending && (
            <p className="inline-alert inline-alert-info" role="status">正在停止后台任务，已经开始发送的邮件仍可能继续完成。</p>
          )}
          {(current.failed_cycles ?? 0) > 3 && (
            <p className="inline-alert inline-alert-error" role="alert">
              已连续 {current.failed_cycles} 次定时采集失败，请先排查采集异常；采集故障不会消耗低余额提醒次数。
            </p>
          )}
          {current.last_error_code && (
            <p className="inline-alert inline-alert-error" role="alert">
              最近采集异常：{errorCodeLabel(current.last_error_code)}
            </p>
          )}

          <div className="monitor-divider">
            <NotificationStatus notification={current.notification} />
          </div>

          <div className="actions">
            <button type="button" className="quiet" disabled={busy || query.isFetching} onClick={() => { void query.refetch() }}>
              <RefreshCw className={query.isFetching ? 'refresh-spinning' : undefined} size={14} aria-hidden="true" />
              刷新状态
            </button>
          </div>
          <p className="muted monitor-footnote">退出应用不会关闭监控；关闭监控会保留历史记录。</p>
        </section>

        <RunControls monitor={current} />
      </div>
    )}

    {current && (
      <details className="monitor-details" open={detailsOpen}>
        <summary
          onClick={event => {
            event.preventDefault()
            setDetailsOpen(open => !open)
          }}
        >
          完整已保存配置快照
          <span>v{current.version}</span>
        </summary>
        <section className="card monitor-snapshot" aria-labelledby="saved-snapshot-title">
          <div className="card-heading">
            <h2 id="saved-snapshot-title">已保存配置</h2>
            <span className="pill">版本 v{current.version}</span>
          </div>
          <dl className="monitor-kv">
            <div><dt>监控开关</dt><dd>{current.config.enabled ? '已开启' : '已关闭'}</dd></div>
            <div><dt>目标寝室</dt><dd>{roomName}</dd></div>
            <div><dt>提醒邮箱</dt><dd>{current.config.email ?? '未设置'}</dd></div>
            <div><dt>低余额阈值</dt><dd className="tabular">{current.config.threshold} 元</dd></div>
            <div><dt>采集间隔</dt><dd className="tabular">{current.config.interval_minutes} 分钟</dd></div>
            <div><dt>提醒总次数</dt><dd className="tabular">{current.config.repeat_limit} 次（含首次）</dd></div>
            <div><dt>邮件通知服务</dt><dd>{current.notification.delivery_enabled ? '已启用' : '暂未开放'}</dd></div>
          </dl>
        </section>
      </details>
    )}
  </>
}
