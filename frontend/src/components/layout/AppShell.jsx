import { useCallback, useRef, useState } from 'react'
import { Link, NavLink, Outlet, matchPath, useLocation } from 'react-router-dom'
import { LayoutDashboard, Wallet, Building2, Bell, User, ChevronRight } from 'lucide-react'
import { useSession } from '../../features/auth/SessionProvider.jsx'
import { Modal } from '../Modal.jsx'
import { StatusBlock } from '../feedback/StatusBlock.jsx'
import { useToast } from '../feedback/Toast.jsx'
import { AccountContent } from '../../features/auth/AccountContent.jsx'
import { RoomsBootstrap } from '../../features/rooms/RoomsBootstrap.jsx'
import { useBindings } from '../../features/rooms/useBindings.js'
import { Brand } from './Brand.jsx'
import { QueryRefreshProvider } from '../../features/history/QueryRefreshProvider.jsx'

const pages = [
  { path: '/overview', label: '总览', icon: LayoutDashboard },
  { path: '/details', label: '电费明细', icon: Wallet },
  { path: '/rooms', label: '选择与绑定', icon: Building2 },
  { path: '/monitor', label: '监控与预警', icon: Bell },
]

/** @param {string|undefined} status */
function credentialBannerConfig(status) {
  switch (status) {
    case 'requires_reauth':
      return {
        tone: /** @type {const} */ ('warning'),
        title: '学校认证已失效，需要重新认证',
        detail: '你仍可查看已有记录，重新认证后即可恢复实时查询、充值和自动监控。',
        actionLabel: '重新认证',
        repair: true,
      }
    case 'revoked':
      return {
        tone: /** @type {const} */ ('error'),
        title: '学校认证已取消',
        detail: '你仍可查看已有记录，重新认证后即可恢复学校同步与自动监控。',
        actionLabel: '重新认证',
        repair: true,
      }
    case 'missing':
      return {
        tone: /** @type {const} */ ('warning'),
        title: '尚未连接学校认证',
        detail: '完成学校认证后即可同步寝室、查询电费并开启自动监控。',
        actionLabel: '重新认证',
        repair: true,
      }
    case 'revoking':
      return {
        tone: /** @type {const} */ ('warning'),
        title: '学校认证正在更新中',
        detail: '正在处理之前的认证变更，完成后即可重新认证。',
        actionLabel: '查看进度',
        repair: false,
      }
    default:
      return null
  }
}

export function AppShell() {
  const { profile, profileStatus, profileRefreshing, refreshUser } = useSession()
  const toast = useToast()
  const { pathname } = useLocation()
  const bindings = useBindings({ pageSize: 100 })
  const room = bindings.data?.items.find(item => item.id === bindings.data.default_binding_id)

  const isRoomDetail = Boolean(matchPath('/rooms/:bindingId', pathname))
  const activePage = pages.find(page => matchPath(page.path, pathname))
  const currentTitle = isRoomDetail ? '寝室详情' : (activePage?.label ?? '总览')

  const [accountOpen, setAccountOpen] = useState(false)
  const [accountRepairing, setAccountRepairing] = useState(false)
  const [accountModalTitle, setAccountModalTitle] = useState('我的账户')
  const backHandlerRef = useRef(/** @type {(() => boolean) | null} */ (null))

  const registerBackHandler = useCallback(/** @param {(() => boolean) | null} handler */ handler => {
    backHandlerRef.current = handler
  }, [])

  function openAccount(repair = false) {
    setAccountRepairing(repair)
    setAccountModalTitle('我的账户')
    setAccountOpen(true)
  }

  function closeAccount() {
    if (backHandlerRef.current?.()) return
    setAccountOpen(false)
    setAccountRepairing(false)
    setAccountModalTitle('我的账户')
  }

  async function handleReloadProfile() {
    if (profileRefreshing) return
    const ok = await refreshUser()
    if (ok) toast({ message: '学校资料已刷新', tone: 'success' })
    else toast({ message: '暂时无法加载学校资料，请稍后重试', tone: 'error' })
  }

  const profileLabel = profile?.student_id
    ?? (profileStatus === 'loading' ? '加载中…' : '学校资料暂不可用')

  const roomLabel = bindings.isPending
    ? '正在读取默认寝室…'
    : bindings.isError
      ? '默认寝室加载失败'
      : room?.display_name
        ?? (bindings.data?.default_binding_id ? '默认寝室信息暂不可用' : '尚未设置默认寝室')

  const credentialBanner = credentialBannerConfig(profile?.credential_status)

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="sidebar-brand"><Brand /></div>
      <nav aria-label="主导航">
        {pages.map(({ path, label, icon }) => {
          const Icon = icon
          return <NavLink key={path} to={path}>
            <Icon size={19} aria-hidden="true" />
            <span>{label}</span>
            <span className="nav-active-dot" />
          </NavLink>
        })}
      </nav>
      <div className="sidebar-bottom">
        <button type="button" className="sidebar-profile" aria-label="我的账户" onClick={() => openAccount(false)}>
          <span className="avatar" aria-hidden="true">同</span>
          <span className="profile-identity">
            <strong title={profile?.student_id}>{profileLabel}</strong>
            {profile && <small>在校学生</small>}
          </span>
          <ChevronRight className="profile-icon" size={18} aria-hidden="true" />
          <User className="mobile-account" size={16} aria-hidden="true" />
          <span className="mobile-account">我的账户</span>
        </button>
      </div>
    </aside>

    <div className="workspace">
      <header className="topbar">
        <nav className="breadcrumb" aria-label="当前位置">
          <span>我的用电空间</span>
          <ChevronRight size={14} aria-hidden="true" />
          {isRoomDetail ? <>
            <Link to="/rooms" className="breadcrumb-link">选择与绑定</Link>
            <ChevronRight size={14} aria-hidden="true" />
            <strong>寝室详情</strong>
          </> : <strong>{currentTitle}</strong>}
        </nav>
        <span className={`top-room${bindings.isPending ? ' is-loading' : bindings.isError ? ' is-error' : ''}`} title={room?.display_name ?? roomLabel}>
          <Building2 size={15} aria-hidden="true" />
          <span className="top-room-name">{roomLabel}</span>
        </span>
      </header>

      <main id="main-content" className="page-content">
        <RoomsBootstrap />
        {profileStatus === 'unavailable' && <StatusBlock
          tone="warning"
          compact
          className="shell-banner"
          title="学校资料暂不可用"
          action={{
            label: profileRefreshing ? '正在重新加载…' : '重新加载学校资料',
            disabled: profileRefreshing,
            onClick: () => { void handleReloadProfile() },
          }}>
          <p>仍可查看已有记录和关闭监控，学校相关操作暂不可用。</p>
        </StatusBlock>}
        {credentialBanner && <StatusBlock
          tone={credentialBanner.tone}
          compact
          className="shell-banner"
          title={credentialBanner.title}
          action={{
            label: credentialBanner.actionLabel,
            onClick: () => openAccount(credentialBanner.repair),
          }}>
          <p>{credentialBanner.detail}</p>
        </StatusBlock>}
        <QueryRefreshProvider><Outlet /></QueryRefreshProvider>
      </main>
    </div>

    <Modal open={accountOpen} title={accountModalTitle} onClose={closeAccount}>
      <AccountContent
        initialRepairing={accountRepairing}
        onModalTitleChange={setAccountModalTitle}
        registerBackHandler={registerBackHandler}
        onClose={() => {
          backHandlerRef.current = null
          setAccountOpen(false)
          setAccountRepairing(false)
          setAccountModalTitle('我的账户')
        }}
      />
    </Modal>
  </div>
}
