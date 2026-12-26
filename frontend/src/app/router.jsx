import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useSession } from '../features/auth/SessionProvider.jsx'
import { StatusBlock } from '../components/feedback/StatusBlock.jsx'

export function AuthGuard() {
  const session = useSession()
  const location = useLocation()
  if (session.status === 'initializing') {
    return <main id="main-content" className="foundation"><StatusBlock title="正在恢复会话…" /></main>
  }
  if (session.status !== 'authenticated') {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  }
  return <Outlet />
}
