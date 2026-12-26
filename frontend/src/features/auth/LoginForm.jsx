import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Eye, EyeOff } from 'lucide-react'
import { ApiError, apiClient } from '../../api/client.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { useToast } from '../../components/feedback/Toast.jsx'
import { copyText, errorCodeLabel, shortId } from '../../lib/errors.js'
import { useSession } from './SessionProvider.jsx'
import { useCaptcha } from './useCaptcha.js'
import { AgreementBody, AgreementDialog } from './AgreementDialog.jsx'
import { hasReadAgreement, rememberReadAgreement } from './agreementStorage.js'

/** @typedef {import('../../api/generated').components['schemas']['Agreement']} Agreement */
/** @typedef {{student?: string, password?: string, answer?: string, agreement?: string}} FieldErrors */

const BUSINESS_ERROR_CODES = new Set([
  'SCHOOL_LOGIN_REJECTED',
  'CAPTCHA_INVALID',
  'CAPTCHA_EXPIRED',
  'INVALID_ARGUMENT',
  'REAUTH_ACCOUNT_MISMATCH',
  'RATE_LIMITED',
])

/** @param {{reauthenticate?: boolean, inlineAgreement?: boolean, onSuccess?: ()=>void,
 * onAgreementOpenChange?: (open: boolean)=>void,
 * registerAgreementBack?: (handler: (()=>boolean)|null)=>void}} props */
export function LoginForm({
  reauthenticate = false,
  inlineAgreement = false,
  onSuccess,
  onAgreementOpenChange,
  registerAgreementBack,
}) {
  const session = useSession()
  const captcha = useCaptcha()
  const toast = useToast()

  const [student, setStudent] = useState(reauthenticate ? session.profile?.student_id ?? '' : '')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [answer, setAnswer] = useState('')
  const [readVersion, setReadVersion] = useState('')
  const [accepted, setAccepted] = useState(false)
  const [agreementOpen, setAgreementOpen] = useState(false)
  const [showReadHint, setShowReadHint] = useState(false)
  const [fieldErrors, setFieldErrors] = useState(/** @type {FieldErrors} */ ({}))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(/** @type {ApiError|null} */ (null))
  const [loginRetryUntil, setLoginRetryUntil] = useState(0)
  const [now, setNow] = useState(() => Date.now())

  const studentId = useId()
  const studentErrorId = useId()
  const studentLockHintId = useId()
  const passwordId = useId()
  const passwordErrorId = useId()
  const captchaId = useId()
  const captchaErrorId = useId()
  const agreementHintId = useId()
  const agreementErrorId = useId()

  const studentRef = useRef(/** @type {HTMLInputElement|null} */ (null))
  const passwordRef = useRef(/** @type {HTMLInputElement|null} */ (null))
  const answerRef = useRef(/** @type {HTMLInputElement|null} */ (null))
  const captchaRefreshRef = useRef(/** @type {HTMLButtonElement|null} */ (null))
  const policyRetryRef = useRef(/** @type {HTMLButtonElement|null} */ (null))
  const readAgreementRef = useRef(/** @type {HTMLButtonElement|null} */ (null))
  const consentRef = useRef(/** @type {HTMLInputElement|null} */ (null))

  const submitting = useRef(false)
  const pending = useRef(/** @type {AbortController|null} */ (null))
  const focusConsentAfterAgreement = useRef(false)

  useEffect(() => {
    const request = pending
    return () => request.current?.abort()
  }, [])

  const policy = useQuery({
    queryKey: ['agreement'],
    queryFn: async ({ signal }) =>
      /** @type {Agreement} */ ((await apiClient.request('/auth/agreement', { signal })).data),
  })
  const currentVersion = policy.data ? `${policy.data.version}:${policy.data.content_hash}` : ''
  const { refresh } = captcha

  // 协议与验证码并行加载，不等待协议返回再获取验证码。
  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    setAccepted(false)
    setShowReadHint(false)
    setReadVersion(hasReadAgreement(currentVersion) ? currentVersion : '')
  }, [currentVersion])

  useEffect(() => {
    setAnswer('')
  }, [captcha.data?.challenge_id])

  const loginCooldownSeconds = loginRetryUntil > now ? Math.ceil((loginRetryUntil - now) / 1000) : 0
  const loginCooling = loginCooldownSeconds > 0
  useEffect(() => {
    if (!loginCooling) return undefined
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [loginCooling])

  const setAgreementVisible = useCallback(/** @param {boolean} next */ next => {
    setAgreementOpen(next)
    onAgreementOpenChange?.(next)
    if (!next && focusConsentAfterAgreement.current) {
      focusConsentAfterAgreement.current = false
      requestAnimationFrame(() => consentRef.current?.focus())
    }
  }, [onAgreementOpenChange])

  useEffect(() => {
    if (!registerAgreementBack) return undefined
    registerAgreementBack(() => {
      if (!agreementOpen) return false
      setAgreementVisible(false)
      return true
    })
    return () => registerAgreementBack(null)
  }, [registerAgreementBack, agreementOpen, setAgreementVisible])

  const canAccept = !!currentVersion && readVersion === currentVersion
  const studentHasSpace = student.length > 0 && /\s/.test(student)
  const studentErrorText = studentHasSpace ? '学号不能包含空格' : fieldErrors.student ?? ''

  function clearFieldError(/** @type {keyof FieldErrors} */ key) {
    setError(null)
    setFieldErrors(prev => (prev[key] ? { ...prev, [key]: undefined } : prev))
  }

  function handleRefreshCaptcha() {
    if (busy || captcha.busy || captcha.cooldownSeconds > 0) return
    setAnswer('')
    setError(null)
    setFieldErrors(prev => (prev.answer ? { ...prev, answer: undefined } : prev))
    void refresh()
  }

  function handleReadComplete() {
    setReadVersion(currentVersion)
    setShowReadHint(false)
    setFieldErrors(prev => (prev.agreement ? { ...prev, agreement: undefined } : prev))
    focusConsentAfterAgreement.current = true
  }

  /** @param {import('react').FormEvent} event */
  async function submit(event) {
    event.preventDefault()
    if (submitting.current || busy || loginCooldownSeconds > 0 || policy.isLoading) return

    /** @type {FieldErrors} */
    const nextErrors = {}
    /** @type {HTMLElement|null} */
    let firstTarget = null
    const trimmedStudent = student.trim()

    if (!trimmedStudent) {
      nextErrors.student = '请输入学号'
      firstTarget ??= studentRef.current
    } else if (/\s/.test(student)) {
      nextErrors.student = '学号不能包含空格'
      firstTarget ??= studentRef.current
    } else if (trimmedStudent.length > 128) {
      nextErrors.student = '学号长度不能超过 128 位'
      firstTarget ??= studentRef.current
    }

    if (!password) {
      nextErrors.password = '请输入密码'
      firstTarget ??= passwordRef.current
    } else if (password.length > 1024) {
      nextErrors.password = '密码长度超出限制'
      firstTarget ??= passwordRef.current
    }

    if (!captcha.data || captcha.expired) {
      nextErrors.answer = captcha.expired ? '验证码已过期，请先换一张' : '请先获取验证码'
      firstTarget ??= captchaRefreshRef.current ?? answerRef.current
    } else if (!answer.trim()) {
      nextErrors.answer = '请输入图片算式的结果'
      firstTarget ??= answerRef.current
    }

    if (!policy.data) {
      nextErrors.agreement = '请先重试加载使用协议'
      firstTarget ??= policyRetryRef.current
    } else if (!canAccept) {
      setShowReadHint(true)
      firstTarget ??= readAgreementRef.current ?? consentRef.current
    } else if (!accepted) {
      nextErrors.agreement = '请勾选同意应用使用协议'
      firstTarget ??= consentRef.current
    }

    if (Object.keys(nextErrors).length > 0 || !policy.data || !canAccept || !accepted || !captcha.data || captcha.expired) {
      setFieldErrors(nextErrors)
      firstTarget?.focus()
      return
    }

    submitting.current = true
    setBusy(true)
    setError(null)
    setFieldErrors({})
    pending.current = new AbortController()
    try {
      const result = await apiClient.request('/auth/login', {
        method: 'POST',
        signal: pending.current.signal,
        body: {
          student_id: trimmedStudent,
          password,
          challenge_id: captcha.data.challenge_id,
          captcha_answer: answer.trim(),
          agreement_version: policy.data.version,
          agreement_accepted: true,
          credential_use_allowed: true,
        },
      })
      const login = /** @type {import('../../api/generated').components['schemas']['LoginResult']} */ (result.data)
      if (!login?.user?.id || !login.user.csrf_token) {
        throw new ApiError('INVALID_RESPONSE', '登录结果无法识别，请检查当前会话', 200)
      }
      setPassword('')
      setAnswer('')
      await session.acceptUser(login.user)
      rememberReadAgreement(currentVersion)
      onSuccess?.()
    } catch (cause) {
      const failure = cause instanceof ApiError ? cause : new ApiError('NETWORK_ERROR', '登录未完成，请稍后重试', 0)
      setError(failure)
      if ((failure.status === 429 || failure.code === 'RATE_LIMITED') && failure.retryAfterSeconds && failure.retryAfterSeconds > 0) {
        const current = Date.now()
        setNow(current)
        setLoginRetryUntil(current + failure.retryAfterSeconds * 1000)
      }
      if (['SCHOOL_LOGIN_REJECTED', 'CAPTCHA_INVALID', 'CAPTCHA_EXPIRED'].includes(failure.code)) void refresh()
      if (failure.code === 'INVALID_ARGUMENT') {
        setAccepted(false)
        void policy.refetch()
      }
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  const showErrorRequestId = Boolean(
    error?.requestId &&
    !BUSINESS_ERROR_CODES.has(error.code) &&
    (error.status >= 500 || error.status === 0),
  )

  async function handleCopyRequestId() {
    if (!error?.requestId) return
    const ok = await copyText(error.requestId)
    toast({ message: ok ? '已复制请求编号' : '复制失败，请手动记录', tone: ok ? 'success' : 'error' })
  }

  const studentDescribedBy = [
    reauthenticate ? studentLockHintId : '',
    studentErrorText ? studentErrorId : '',
  ].filter(Boolean).join(' ') || undefined

  const agreementDescribedBy = [
    showReadHint && !!currentVersion && !canAccept ? agreementHintId : '',
    fieldErrors.agreement ? agreementErrorId : '',
  ].filter(Boolean).join(' ') || undefined

  const submitLabel = busy
    ? (reauthenticate ? '认证中…' : '登录中…')
    : loginCooldownSeconds > 0
      ? `请等待 ${loginCooldownSeconds}s`
      : reauthenticate ? '重新认证' : '登录'

  const errorDetail = error
    ? (loginCooldownSeconds > 0
      ? `操作过于频繁，请等待 ${loginCooldownSeconds} 秒后再试。`
      : (error.status === 429 || error.code === 'RATE_LIMITED')
        ? '冷却已结束，现在可以重新提交。'
        : BUSINESS_ERROR_CODES.has(error.code)
          ? '请核对学号、密码或重新输入验证码后再试。'
          : '请检查网络连接或稍后再试。')
    : ''

  const showingInlineAgreement = inlineAgreement && agreementOpen && !!policy.data

  return <>
    {showingInlineAgreement && policy.data && <div className="inline-agreement-view">
      <AgreementBody
        active={showingInlineAgreement}
        agreement={policy.data}
        showCancel
        cancelLabel="返回重认证"
        onClose={() => setAgreementVisible(false)}
        onRead={handleReadComplete}
      />
    </div>}

    <form
      noValidate
      hidden={showingInlineAgreement}
      onSubmit={submit}
      className="login-form"
      aria-label={reauthenticate ? '学校重新认证' : '学校账号登录'}>
      <div className="login-field">
        <label htmlFor={studentId}>学号</label>
        <input
          ref={studentRef}
          id={studentId}
          placeholder="请输入学号"
          autoComplete="username"
          value={student}
          onChange={event => {
            setStudent(event.target.value)
            clearFieldError('student')
          }}
          maxLength={128}
          readOnly={reauthenticate}
          aria-invalid={studentErrorText ? 'true' : undefined}
          aria-describedby={studentDescribedBy}
          required
        />
        {reauthenticate && <p id={studentLockHintId} className="login-field-hint">当前账号已锁定，无需重新输入学号。</p>}
        {studentErrorText && <p id={studentErrorId} className="form-error">{studentErrorText}</p>}
      </div>

      <div className="login-field">
        <label htmlFor={passwordId}>密码</label>
        <div className="password-input-wrap">
          <input
            ref={passwordRef}
            id={passwordId}
            aria-label="学校密码"
            placeholder="请输入统一认证密码"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            value={password}
            onChange={event => {
              setPassword(event.target.value)
              clearFieldError('password')
            }}
            maxLength={1024}
            aria-invalid={fieldErrors.password ? 'true' : undefined}
            aria-describedby={fieldErrors.password ? passwordErrorId : undefined}
            required
          />
          <button
            type="button"
            className="password-toggle"
            aria-label={showPassword ? '隐藏密码' : '显示密码'}
            aria-pressed={showPassword}
            onClick={() => setShowPassword(value => !value)}>
            {showPassword ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
          </button>
        </div>
        {fieldErrors.password && <p id={passwordErrorId} className="form-error">{fieldErrors.password}</p>}
      </div>

      <div className="captcha-group">
        <div className="captcha-field">
          <div className="login-field">
            <label htmlFor={captchaId}>验证码</label>
            <input
              ref={answerRef}
              id={captchaId}
              aria-label="验证码答案"
              value={answer}
              onChange={event => {
                setAnswer(event.target.value)
                clearFieldError('answer')
              }}
              autoComplete="off"
              maxLength={32}
              placeholder="输入图片算式的结果"
              aria-invalid={fieldErrors.answer ? 'true' : undefined}
              aria-describedby={fieldErrors.answer ? captchaErrorId : undefined}
              required
            />
          </div>
          <div className="captcha-image">
            <button
              type="button"
              className="captcha-preview"
              disabled={busy || captcha.busy || captcha.cooldownSeconds > 0}
              aria-label={captcha.data ? '点击刷新验证码' : '获取验证码'}
              title={captcha.data ? '点击刷新验证码' : '获取验证码'}
              onClick={handleRefreshCaptcha}>
              {captcha.data ? <img src={captcha.data.image_data_url} alt="学校算式验证码" /> :
                <span>{captcha.busy ? '获取中…' : captcha.error ? '加载失败' : '点击获取'}</span>}
            </button>
            <button
              ref={captchaRefreshRef}
              type="button"
              className="captcha-refresh"
              disabled={busy || captcha.busy || captcha.cooldownSeconds > 0}
              onClick={handleRefreshCaptcha}>
              {captcha.cooldownSeconds > 0 ? `${captcha.cooldownSeconds}s` : '换一张'}
            </button>
          </div>
        </div>
        {captcha.error && <div className="captcha-inline-error">
          <span>{captcha.cooldownSeconds > 0
            ? `验证码请求过于频繁，请 ${captcha.cooldownSeconds} 秒后重试`
            : (captcha.error.message || errorCodeLabel(captcha.error.code, '验证码加载失败'))}</span>
          <button
            type="button"
            className="text-button inline-retry-btn"
            disabled={busy || captcha.busy || captcha.cooldownSeconds > 0}
            onClick={handleRefreshCaptcha}>
            {captcha.cooldownSeconds > 0 ? `${captcha.cooldownSeconds}s` : '重试'}
          </button>
        </div>}
        {!captcha.error && captcha.expired && <div className="captcha-inline-error">
          <span>验证码已过期，请点击图片或换一张。</span>
          <button
            type="button"
            className="text-button inline-retry-btn"
            disabled={busy || captcha.busy || captcha.cooldownSeconds > 0}
            onClick={handleRefreshCaptcha}>
            换一张
          </button>
        </div>}
        {fieldErrors.answer && <p id={captchaErrorId} className="form-error">{fieldErrors.answer}</p>}
      </div>

      <div className="agreement-check">
        <label className="checkbox-row">
          <input
            ref={consentRef}
            type="checkbox"
            checked={accepted && canAccept}
            aria-disabled={!canAccept}
            aria-describedby={agreementDescribedBy}
            onChange={event => {
              setError(null)
              if (!currentVersion) return
              if (!canAccept) {
                setShowReadHint(true)
                return
              }
              setAccepted(event.target.checked)
              setFieldErrors(prev => (prev.agreement ? { ...prev, agreement: undefined } : prev))
            }}
          />
          我同意应用使用协议
        </label>
        <button
          ref={readAgreementRef}
          type="button"
          className="text-button"
          disabled={!policy.data}
          onClick={() => setAgreementVisible(true)}>
          阅读应用协议
        </button>
        {policy.isLoading && <p className="agreement-inline-status">正在加载使用协议…</p>}
        {policy.isError && <div className="agreement-inline-status is-error">
          <span>无法加载使用协议，请重试。</span>
          <button
            ref={policyRetryRef}
            type="button"
            className="text-button inline-retry-btn"
            disabled={policy.isFetching}
            onClick={() => { void policy.refetch() }}>
            {policy.isFetching ? '重试中…' : '重试'}
          </button>
        </div>}
        {showReadHint && !!currentVersion && !canAccept && <p id={agreementHintId} role="alert" className="agreement-read-hint">请先阅读协议</p>}
        {fieldErrors.agreement && <p id={agreementErrorId} className="agreement-read-hint">{fieldErrors.agreement}</p>}
      </div>

      {error && <StatusBlock tone="error" compact title={error.message || errorCodeLabel(error.code, '登录未完成')}>
        <p>{errorDetail}</p>
        {showErrorRequestId && error.requestId && <div className="error-meta">
          <small>请求编号：{shortId(error.requestId)}</small>
          <button type="button" className="quiet copy-button" onClick={() => { void handleCopyRequestId() }}>复制完整单号</button>
        </div>}
      </StatusBlock>}

      <button className="primary-action" type="submit" disabled={busy || loginCooldownSeconds > 0 || policy.isLoading}>
        {submitLabel}
      </button>

      {!inlineAgreement && policy.data && <AgreementDialog
        open={agreementOpen}
        agreement={policy.data}
        onClose={() => setAgreementVisible(false)}
        onRead={handleReadComplete}
      />}
    </form>
  </>
}
