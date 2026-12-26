import { AlertCircle, AlertTriangle, Info } from 'lucide-react'

/** @param {{title: string, children?: import('react').ReactNode, error?: boolean,
 * tone?: 'info'|'warning'|'error', compact?: boolean, live?: boolean, className?: string,
 * action?: {label: string, onClick: ()=>void, disabled?: boolean}}} props */
export function StatusBlock({ title, children, error = false, tone, compact = false, live = true, className = '', action }) {
  const resolvedTone = tone ?? (error ? 'error' : 'info')
  const Icon = resolvedTone === 'error' ? AlertCircle : resolvedTone === 'warning' ? AlertTriangle : Info
  const role = live ? (resolvedTone === 'error' ? 'alert' : 'status') : undefined
  const classes = [
    'status-block',
    resolvedTone !== 'info' ? `status-${resolvedTone}` : '',
    compact ? 'status-compact' : '',
    className,
  ].filter(Boolean).join(' ')
  return <section className={classes} role={role}>
    <div className="status-block-head">
      <Icon className="status-block-icon" size={compact ? 16 : 18} aria-hidden="true" />
      <div className="status-block-body">
        <p className="status-title">{title}</p>
        {children}
        {action && <div className="status-block-actions">
          <button type="button" className={resolvedTone === 'error' ? 'quiet' : undefined} disabled={action.disabled} onClick={action.onClick}>{action.label}</button>
        </div>}
      </div>
    </div>
  </section>
}
