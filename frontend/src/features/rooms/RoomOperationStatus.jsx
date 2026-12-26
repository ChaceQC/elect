import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useOperation } from '../../hooks/useOperation.js'
import { refreshQueryPrefixes } from '../../app/queryClient.js'
import { useRequestIntent } from '../../hooks/useRequestIntent.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { PollingNotice } from '../../components/feedback/PollingNotice.jsx'
import { errorCodeLabel } from '../../lib/errors.js'
import { useSession } from '../auth/SessionProvider.jsx'

/** @typedef {import('../../api/generated').components['schemas']['Operation']} Operation */

const TYPE_LABELS = /** @type {Record<string, string>} */ ({
  bind_room: '绑定寝室',
  unbind_room: '删除绑定',
  switch_default: '切换默认寝室',
  binding_sync: '同步学校绑定',
})

const STATE_SUFFIX = {
  accepted: '进行中',
  running: '进行中',
  reconciling: '正在核对结果',
  unknown: '结果尚未确认',
  succeeded: '已完成',
  failed: '未成功',
  cancelled: '已取消',
}

/** @param {Operation} data */
function describeOperation(data) {
  const typeName = TYPE_LABELS[data.type] ?? '操作'
  const title = `${typeName}${STATE_SUFFIX[data.state] ?? ''}`

  if (data.state === 'unknown') {
    return {
      title,
      detail: '后台正在自动核对学校结果，请勿重复提交；等待不会判定为失败。',
      tone: /** @type {'warning'} */ ('warning'),
    }
  }

  let detail = ''
  if (data.type === 'bind_room') {
    if (data.binding_status === 'confirmed') {
      if (data.default_status === 'confirmed') detail = '学校已确认绑定，并已设为默认寝室。'
      else if (data.default_status === 'unchanged') detail = '学校已确认绑定，原有默认寝室保持不变。'
      else if (data.default_status === 'failed') detail = '学校已确认绑定，但设为默认寝室失败，已绑定关系保留。'
      else detail = '学校已确认绑定该寝室。'
    } else if (data.binding_status === 'failed') {
      detail = '学校未能完成本次绑定请求。'
    } else if (data.binding_status === 'pending') {
      detail = '正在等待学校确认绑定结果…'
    }
  } else if (data.type === 'unbind_room') {
    if (data.binding_status === 'removed') {
      detail = data.default_status === 'confirmed'
        ? '学校已解除绑定，原默认寝室已清空，请重新选择默认寝室。'
        : '学校已解除该寝室绑定。'
    } else if (data.binding_status === 'failed') {
      detail = '学校未能完成本次解绑请求。'
    } else if (data.binding_status === 'pending') {
      detail = '正在等待学校确认解除绑定…'
    }
  } else if (data.type === 'switch_default') {
    if (data.default_status === 'confirmed') detail = '默认寝室已切换完成，监控目标已同步更新。'
    else if (data.default_status === 'switching') detail = '正在切换默认寝室…'
    else if (data.default_status === 'failed') detail = '默认寝室切换失败，仍保留原默认寝室。'
  } else if (data.type === 'binding_sync') {
    if (data.state === 'succeeded') detail = '已同步学校最新寝室列表。'
    else if (['accepted', 'running', 'reconciling'].includes(data.state)) detail = '正在从学校同步最新寝室列表…'
  }

  const tone = /** @type {'info'|'warning'|'error'} */ (
    data.state === 'failed' ? 'error' : data.default_status === 'failed' ? 'warning' : 'info'
  )
  return { title, detail, tone }
}

/** @param {{id: string, onDismiss?: (id: string)=>void}} props */
export function RoomOperationStatus({ id, onDismiss }) {
  const { user } = useSession()
  const cache = useQueryClient()
  const { controller } = useRequestIntent()
  const terminal = useCallback(() => {
    refreshQueryPrefixes(cache, user?.id, ['bindings', 'monitor', 'binding-view', 'overview'])
    for (const intent of controller?.restore() ?? []) {
      if (intent.id === id) controller?.forget(intent.key)
    }
  }, [cache, user?.id, controller, id])

  const query = useOperation('operation', id, terminal)
  const data = /** @type {Operation|undefined} */ (query.data)
  const isDone = !!data && ['succeeded', 'failed', 'cancelled'].includes(data.state)
  const described = data
    ? describeOperation(data)
    : { title: '正在加载操作进度…', detail: '', tone: /** @type {'info'} */ ('info') }
  const tone = query.error ? 'error' : described.tone
  const showDismiss = isDone && !!onDismiss

  return <div className={`op-status-wrap${showDismiss ? ' op-has-dismiss' : ''}`}>
    <StatusBlock title={described.title} tone={tone} compact>
      {described.detail && <p>{described.detail}</p>}
      {data?.error_code && <p className="muted">原因：{errorCodeLabel(data.error_code)}</p>}
      {query.error && <p>{query.error.message}</p>}
      <PollingNotice paused={query.pollingPaused} busy={query.isFetching} onResume={() => { void query.refresh() }} />
    </StatusBlock>
    {showDismiss && (
      <button
        type="button"
        className="icon-button op-dismiss"
        aria-label="关闭此条操作进度"
        onClick={() => onDismiss(id)}
      >
        <X size={16} aria-hidden="true" />
      </button>
    )}
  </div>
}
