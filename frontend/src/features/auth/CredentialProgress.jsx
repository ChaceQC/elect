import { useCallback, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { PollingNotice } from '../../components/feedback/PollingNotice.jsx'
import { useOperation } from '../../hooks/useOperation.js'
import { useSession } from './SessionProvider.jsx'

/** @param {string|undefined} state */
function stateCopy(state) {
  switch (state) {
    case 'succeeded':
      return {
        tone: /** @type {const} */ ('info'),
        title: '学校认证更新已完成',
        detail: '状态已更新，现在可以重新进行学校认证。',
      }
    case 'failed':
      return {
        tone: /** @type {const} */ ('error'),
        title: '学校认证更新未完成',
        detail: '之前的认证更新未能完成，请稍后刷新资料或重新认证。',
      }
    case 'cancelled':
      return {
        tone: /** @type {const} */ ('warning'),
        title: '学校认证更新已取消',
        detail: '之前的认证更新已取消，请刷新资料确认当前状态。',
      }
    case 'unknown':
      return {
        tone: /** @type {const} */ ('warning'),
        title: '学校认证更新结果待确认',
        detail: '暂时无法确认这次更新的结果，请稍后刷新资料查看。',
      }
    default:
      return {
        tone: /** @type {const} */ ('info'),
        title: '学校认证正在更新…',
        detail: '正在停止旧的后台任务并更新认证状态，完成后即可重新认证。',
      }
  }
}

// 保留升级前已受理操作的进度，页面不再创建新的撤回请求。
export function CredentialProgress() {
  const { user, profile, refreshUser } = useSession()
  const cache = useQueryClient()
  const [error, setError] = useState('')
  const terminal = useCallback(async () => {
    setError('')
    const ok = await refreshUser()
    if (!ok) {
      setError('学校资料暂未同步，请稍后手动重新加载。')
      return
    }
    await cache.invalidateQueries({ queryKey: ['monitor', user?.id] })
  }, [refreshUser, cache, user?.id])

  const operation = useOperation('operation', profile?.credential_revoke_operation?.id ?? null, terminal)
  if (profile?.credential_status !== 'revoking' && !error) return null

  const copy = stateCopy(operation.data?.state)
  return <StatusBlock tone={copy.tone} compact title={copy.title}>
    <p>{copy.detail}</p>
    {(error || operation.error) && <p role="alert" className="form-error">{error || operation.error?.message}</p>}
    <PollingNotice paused={operation.pollingPaused} busy={operation.isFetching} onResume={() => { void operation.refresh() }} />
  </StatusBlock>
}
