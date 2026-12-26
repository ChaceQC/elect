import { useEffect } from 'react'
import { Navigate, Route, Routes, matchPath, useLocation } from 'react-router-dom'
import { AuthGuard } from './router.jsx'
import { AppShell } from '../components/layout/AppShell.jsx'
import { LoginPage } from '../features/auth/LoginPage.jsx'
import { RoomsPage } from '../features/rooms/RoomsPage.jsx'
import { MonitorPage } from '../features/monitoring/MonitorPage.jsx'
import { RoomView } from '../features/rooms/RoomView.jsx'
import { OverviewPage } from '../features/history/OverviewPage.jsx'
import { HistoryPage } from '../features/history/HistoryPage.jsx'

const ROUTE_TITLES = [
  { pattern: '/login', title: '登录 · 寝室电力' },
  { pattern: '/overview', title: '总览 · 寝室电力' },
  { pattern: '/details', title: '电费明细 · 寝室电力' },
  { pattern: '/rooms', title: '选择与绑定 · 寝室电力' },
  { pattern: '/rooms/:bindingId', title: '寝室详情 · 寝室电力' },
  { pattern: '/monitor', title: '监控与预警 · 寝室电力' },
]

/** @param {string} pathname */
function resolveDocumentTitle(pathname) {
  const matched = ROUTE_TITLES.find(item => matchPath(item.pattern, pathname))
  return matched ? matched.title : '寝室电力'
}

export default function App() {
  const { pathname } = useLocation()

  useEffect(() => {
    document.title = resolveDocumentTitle(pathname)
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function' && !navigator.userAgent.includes('jsdom')) {
      window.scrollTo(0, 0)
    }
  }, [pathname])

  return <>
    <a className="skip-link" href="#main-content">跳到正文</a>
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<AuthGuard />}>
        <Route element={<AppShell />}>
          <Route index element={<Navigate to="/overview" replace />} />
          <Route path="/overview" element={<OverviewPage />} />
          <Route path="/details" element={<HistoryPage />} />
          <Route path="/rooms" element={<RoomsPage />} />
          <Route path="/rooms/:bindingId" element={<RoomView />} />
          <Route path="/monitor" element={<MonitorPage />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  </>
}
