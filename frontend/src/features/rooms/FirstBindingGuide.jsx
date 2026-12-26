import { Building2, Plus } from 'lucide-react'
import { Link } from 'react-router-dom'
import { bindingUnavailableReason, useBindings } from './useBindings.js'
import { useSession } from '../auth/SessionProvider.jsx'

export function FirstBindingGuide() {
  const { profile } = useSession()
  const query = useBindings({ pageSize: 100 })
  const reason = bindingUnavailableReason(query.data, profile)
  return <section className="first-bind">
    <span className="large-icon" aria-hidden="true"><Building2 size={38} /></span>
    <h1>先找到你的寝室</h1>
    {reason ? <>
      <p className="muted" role="status">{reason}</p>
      <Link className="button-link quiet" to="/rooms">查看已绑定寝室</Link>
    </> : (
      <Link className="button-link" to="/rooms?bind=1">
        <Plus size={17} aria-hidden="true" />绑定我的寝室
      </Link>
    )}
  </section>
}
