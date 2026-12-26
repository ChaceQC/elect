import { useCallback, useEffect, useMemo, useState } from 'react'
import { OperationController } from '../api/intents.js'
import { ApiError } from '../api/client.js'
import { useSession } from '../features/auth/SessionProvider.jsx'

export function useRequestIntent() {
  const { user } = useSession()
  const userId = user?.id ?? null
  const controller = useMemo(() => (userId ? new OperationController(userId) : null), [userId])
  const [busy, setBusy] = useState(false)
  const [retryAt, setRetryAt] = useState(0)
  const [remainingSeconds, setRemainingSeconds] = useState(0)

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

  useEffect(() => {
    setRetryAt(0)
    setRemainingSeconds(0)
  }, [controller])

  const submit = useCallback(
    /** @param {import('../api/intents.js').Intent} intent */
    async intent => {
      if (!controller) throw new Error('请先登录')
      setBusy(true)
      try {
        return await controller.submit(intent)
      } catch (error) {
        if (error instanceof ApiError && error.status === 429) {
          const seconds = Math.max(1, error.retryAfterSeconds ?? 60)
          setRetryAt(Date.now() + seconds * 1000)
          setRemainingSeconds(seconds)
          const base = error.message?.trim() ?? ''
          const isGeneric = !base || /请至少等待|频繁|限流|稍后/.test(base)
          error.message = isGeneric
            ? `操作过于频繁，请 ${seconds} 秒后再试。`
            : `${base}；操作过于频繁，请 ${seconds} 秒后再试。`
        }
        throw error
      } finally {
        setBusy(false)
      }
    },
    [controller],
  )

  return { controller, submit, busy, coolingDown: remainingSeconds > 0, remainingSeconds }
}
