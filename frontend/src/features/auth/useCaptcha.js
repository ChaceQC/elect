import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, apiClient } from '../../api/client.js'
import { serverNow } from '../../lib/dates.js'

/** @typedef {import('../../api/generated').components['schemas']['Captcha']} Captcha */
export function useCaptcha() {
  const [data, setData] = useState(/** @type {Captcha|null} */ (null))
  const [error, setError] = useState(/** @type {ApiError|null} */ (null))
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [retryUntil, setRetryUntil] = useState(0)
  const sequence = useRef(0)
  const pending = useRef(/** @type {AbortController|null} */ (null))
  const previous = useRef(/** @type {string|null} */ (null))

  const refresh = useCallback(async () => {
    const generation = ++sequence.current
    pending.current?.abort()
    pending.current = new AbortController()
    setData(null); setError(null); setBusy(true)
    try {
      const response = await apiClient.request('/auth/captcha', {
        method: 'POST',
        body: { previous_challenge_id: previous.current },
        signal: pending.current.signal,
      })
      if (generation !== sequence.current) return
      const challenge = /** @type {Captcha} */ (response.data)
      if (!challenge?.challenge_id || !/^data:image\/(png|jpeg);base64,/.test(challenge.image_data_url) ||
        !Number.isFinite(Date.parse(challenge.expires_at))) throw new ApiError('INVALID_RESPONSE', '验证码响应异常', 200)
      previous.current = challenge.challenge_id
      setRetryUntil(0)
      setData(challenge)
      setNow(Date.now())
    } catch (cause) {
      if (generation === sequence.current && !(cause instanceof DOMException && cause.name === 'AbortError')) {
        const failure = cause instanceof ApiError ? cause : new ApiError('NETWORK_ERROR', '无法获取验证码', 0)
        setError(failure)
        if (failure.status === 429 && failure.retryAfterSeconds && failure.retryAfterSeconds > 0) {
          const current = Date.now()
          setNow(current)
          setRetryUntil(current + failure.retryAfterSeconds * 1000)
        }
      }
    } finally {
      if (generation === sequence.current) setBusy(false)
    }
  }, [])

  useEffect(() => {
    const requests = pending, counter = sequence
    return () => { ++counter.current; requests.current?.abort() }
  }, [])

  const expiresAtMs = data ? Date.parse(data.expires_at) : 0
  const expired = !!data && expiresAtMs <= serverNow(now)
  const cooldownSeconds = retryUntil > now ? Math.ceil((retryUntil - now) / 1000) : 0
  const needsTick = (!!data && !expired) || cooldownSeconds > 0

  useEffect(() => {
    if (!needsTick) return undefined
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [needsTick])

  return {
    data,
    error,
    busy,
    refresh,
    expired,
    cooldownSeconds,
    retryAfterSeconds: cooldownSeconds || (error?.status === 429 ? error.retryAfterSeconds : null),
  }
}
