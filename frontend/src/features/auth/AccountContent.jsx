import { useCallback, useEffect, useState } from 'react'
import { ApiError, apiClient } from '../../api/client.js'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { useToast } from '../../components/feedback/Toast.jsx'
import { useSession } from './SessionProvider.jsx'
import { LoginForm } from './LoginForm.jsx'
import { CredentialProgress } from './CredentialProgress.jsx'

/** @type {Record<string, {label: string, toneClass: string}>} */
const CREDENTIAL_BADGES = {
  active: { label: '正常', toneClass: 'pill pill-success' },
  requires_reauth: { label: '需要重新认证', toneClass: 'pill pill-warning' },
  revoking: { label: '认证更新中', toneClass: 'pill pill-warning' },
  revoked: { label: '已取消认证', toneClass: 'pill pill-danger' },
  missing: { label: '未连接', toneClass: 'pill pill-danger' },
}

/** @param {{onClose: ()=>void, initialRepairing?: boolean,
 * onModalTitleChange?: (title: string)=>void,
 * registerBackHandler?: (handler: (()=>boolean)|null)=>void}} props */
export function AccountContent({ onClose, initialRepairing = false, onModalTitleChange, registerBackHandler }) {
  const { user, profile, profileStatus, profileRefreshing, refreshUser, endSession } = useSession()
  const toast = useToast()
  const [repairing, setRepairing] = useState(initialRepairing)
  const [agreementViewing, setAgreementViewing] = useState(false)
  const [confirmingLogout, setConfirmingLogout] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setRepairing(initialRepairing)
    setAgreementViewing(false)
    setConfirmingLogout(false)
    setError('')
  }, [initialRepairing])

  const handleAgreementOpenChange = useCallback(/** @param {boolean} open */ open => {
    setAgreementViewing(open)
    onModalTitleChange?.(open ? '应用使用协议' : '我的账户')
  }, [onModalTitleChange])

  async function handleReloadProfile() {
    if (profileRefreshing) return
    const ok = await refreshUser()
    if (ok) toast({ message: '学校资料已刷新', tone: 'success' })
    else toast({ message: '暂时无法加载学校资料，请稍后重试', tone: 'error' })
  }

  async function logout() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await apiClient.request('/auth/logout', { method: 'POST' })
      await endSession()
    } catch (cause) {
      setConfirmingLogout(false)
      setError(cause instanceof ApiError && cause.message ? cause.message : '退出登录未完成，请稍后重试。')
    } finally {
      setBusy(false)
    }
  }

  const canRepair = Boolean(profile && profile.credential_status !== 'revoking')
  const showingRepair = repairing && canRepair

  const credentialMeta = profile
    ? (CREDENTIAL_BADGES[profile.credential_status] ?? { label: '状态未知', toneClass: 'pill pill-warning' })
    : profileStatus === 'loading'
      ? { label: '加载中…', toneClass: 'pill' }
      : { label: '暂不可用', toneClass: 'pill pill-warning' }

  const consentMeta = user?.consent.credential_use_allowed
    ? { label: '已开启', toneClass: 'pill pill-success' }
    : { label: '未开启', toneClass: 'pill pill-warning' }

  if (showingRepair) {
    return <>
      {!agreementViewing && <div className="account-repair-head">
        <h3>重新学校认证</h3>
        <button
          type="button"
          className="quiet"
          onClick={() => {
            setRepairing(false)
            onModalTitleChange?.('我的账户')
          }}>
          取消返回
        </button>
      </div>}
      {!agreementViewing && profileStatus === 'unavailable' && <StatusBlock
        tone="warning"
        compact
        title="学校资料暂未同步"
        action={{
          label: profileRefreshing ? '正在重新加载…' : '重新加载学校资料',
          disabled: profileRefreshing,
          onClick: () => { void handleReloadProfile() },
        }}>
        <p>你可以继续完成下方重新认证，已填写的内容不会丢失。</p>
      </StatusBlock>}
      <LoginForm
        reauthenticate
        inlineAgreement
        onAgreementOpenChange={handleAgreementOpenChange}
        registerAgreementBack={registerBackHandler}
        onSuccess={() => {
          onModalTitleChange?.('我的账户')
          toast({ message: '学校认证已更新', tone: 'success' })
          onClose()
        }}
      />
    </>
  }

  return <>
    {profileStatus === 'loading' && !profile && <StatusBlock compact title="正在加载学校资料…">
      <p>正在获取学校账号与认证状态，请稍候。</p>
    </StatusBlock>}

    {profileStatus === 'unavailable' && <StatusBlock
      tone="warning"
      compact
      title="学校资料暂不可用"
      action={{
        label: profileRefreshing ? '正在重新加载…' : '重新加载学校资料',
        disabled: profileRefreshing,
        onClick: () => { void handleReloadProfile() },
      }}>
      <p>{profile ? '暂时无法获取最新学校资料，下方显示最近一次加载的信息。' : '暂时无法获取学校资料，请稍后重新加载。'}</p>
    </StatusBlock>}

    <dl className="account-list">
      <div className="account-row">
        <dt>学校</dt>
        <dd>{profile?.school ?? (profileStatus === 'loading' ? '加载中…' : '暂不可用')}</dd>
      </div>
      <div className="account-row">
        <dt>学号</dt>
        <dd className="tabular">{profile?.student_id ?? (profileStatus === 'loading' ? '加载中…' : '暂不可用')}</dd>
      </div>
      <div className="account-row">
        <dt>学校账号状态</dt>
        <dd><span className={credentialMeta.toneClass}>{credentialMeta.label}</span></dd>
      </div>
      <div className="account-row">
        <dt>自动查询授权</dt>
        <dd><span className={consentMeta.toneClass}>{consentMeta.label}</span></dd>
      </div>
    </dl>

    <CredentialProgress />

    <div className="account-primary-actions">
      <button
        type="button"
        disabled={!canRepair}
        onClick={() => {
          setConfirmingLogout(false)
          setError('')
          setRepairing(true)
        }}>
        重新学校认证
      </button>
    </div>

    <div className="account-danger-zone">
      <p className="muted">退出登录不会关闭已开启的自动监控。</p>
      {error && <StatusBlock tone="error" compact title={error} />}
      {confirmingLogout ? <div className="account-logout-confirm">
        <p>确定要退出当前账号吗？</p>
        <div className="actions">
          <button type="button" className="danger" disabled={busy} onClick={() => { void logout() }}>
            {busy ? '正在退出…' : '确认退出'}
          </button>
          <button type="button" className="quiet" disabled={busy} onClick={() => setConfirmingLogout(false)}>
            取消
          </button>
        </div>
      </div> : <button
        type="button"
        className="danger-quiet"
        onClick={() => {
          setError('')
          setConfirmingLogout(true)
        }}>
        退出登录
      </button>}
    </div>
  </>
}
