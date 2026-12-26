import { Navigate, useLocation } from 'react-router-dom'
import { Home, Zap } from 'lucide-react'
import { useSession } from './SessionProvider.jsx'
import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { useToast } from '../../components/feedback/Toast.jsx'
import { LoginForm } from './LoginForm.jsx'
import { Brand } from '../../components/layout/Brand.jsx'
import { copyText, shortId } from '../../lib/errors.js'

const ALLOWED_PREFIXES = ['/overview', '/details', '/rooms', '/monitor']
const ROOM_DETAIL_PATTERN = /^\/rooms\/[^/?#]+(?:[?#].*)?$/

/** @param {unknown} from */
function resolveDestination(from) {
  if (typeof from !== 'string' || !from.startsWith('/') || from.startsWith('//')) return '/overview'
  if (ALLOWED_PREFIXES.some(path => from === path || from.startsWith(`${path}?`) || from.startsWith(`${path}#`))) return from
  if (ROOM_DETAIL_PATTERN.test(from)) return from
  return '/overview'
}

export function LoginPage() {
  const session = useSession()
  const location = useLocation()
  const toast = useToast()

  if (session.status === 'authenticated') {
    const destination = resolveDestination(location.state?.from)
    return <Navigate to={destination} replace />
  }

  const featureDisabled = session.error?.code === 'FEATURE_DISABLED'
  const requestId = session.error?.requestId

  async function handleCopyRequestId() {
    if (!requestId) return
    const ok = await copyText(requestId)
    toast({ message: ok ? '已复制请求编号' : '复制失败，请手动记录', tone: ok ? 'success' : 'error' })
  }

  return <main id="main-content" className="login-layout">
    <section className="login-story">
      <Brand />
      <div className="story-copy">
        <p className="story-headline">每一度电，<br />心中有数<span>。</span></p>
        <div className="energy-art" aria-hidden="true">
          <div className="orbit one" />
          <div className="orbit two" />
          <div className="art-home">
            <Home size={82} strokeWidth={1} />
            <span className="art-bolt"><Zap fill="currentColor" size={25} /></span>
          </div>
          <span className="art-value">ELECT</span>
        </div>
      </div>
    </section>
    <section className="login-panel">
      <div className="login-card">
        <span className="pill">学生服务中心</span>
        <h1>欢迎回来</h1>
        {session.status === 'initializing' ? <StatusBlock title="正在恢复会话…" /> :
          session.status === 'signed_out' ? <LoginForm /> :
            <StatusBlock
              tone={session.status === 'unavailable' && !featureDisabled ? 'error' : 'info'}
              title={featureDisabled ? '登录服务尚未开放' :
                session.status === 'unavailable' ? '暂时无法连接登录服务' : '学校账号登录即将开放'}
              action={{ label: '重新检查', onClick: () => { void session.initialize() } }}>
              {featureDisabled || session.status !== 'unavailable' ?
                <p>服务开放后可使用学校验证码登录。</p> :
                <p>暂时无法连接服务器，请检查网络或稍后重试。</p>}
              {!featureDisabled && requestId && <div className="error-meta">
                <small>请求编号：{shortId(requestId)}</small>
                <button type="button" className="quiet copy-button" onClick={() => { void handleCopyRequestId() }}>复制完整单号</button>
              </div>}
            </StatusBlock>}
      </div>
    </section>
  </main>
}
