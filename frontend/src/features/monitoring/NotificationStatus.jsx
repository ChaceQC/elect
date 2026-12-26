import { StatusBlock } from '../../components/feedback/StatusBlock.jsx'
import { timestampLabel } from '../../lib/dates.js'
import { errorCodeLabel } from '../../lib/errors.js'

const NOTIFICATION_STATES = {
  idle: '暂无发送记录',
  pending: '等待发送',
  sending: '正在发送',
  sent: '已发送',
  email_failed: '发送失败',
  delivery_unknown: '发送结果不确定',
  cancelled: '已取消',
}

/** @param {{notification: import('../../api/generated').components['schemas']['NotificationSummary']}} props */
export function NotificationStatus({ notification }) {
  const stateLabel = NOTIFICATION_STATES[notification.state] ?? '状态未知'
  return <section className="notification-status" aria-label="邮件提醒状态">
    <dl className="monitor-kv">
      <div>
        <dt>邮件提醒</dt>
        <dd>
          {stateLabel}
          {notification.in_flight_count > 0 && `（正在发送 ${notification.in_flight_count} 封）`}
        </dd>
      </div>
      <div>
        <dt>最近发送</dt>
        <dd className="tabular">{timestampLabel(notification.last_sent_at)}</dd>
      </div>
      {notification.next_retry_at && <div>
        <dt>下次重试</dt>
        <dd className="tabular">{timestampLabel(notification.next_retry_at)}</dd>
      </div>}
      {notification.last_error_code && <div>
        <dt>失败原因</dt>
        <dd>{errorCodeLabel(notification.last_error_code, '邮件发送异常')}</dd>
      </div>}
    </dl>
    {!notification.delivery_enabled && <p className="muted">当前环境暂未开启邮件发送，仅记录监控结果。</p>}
    {notification.state === 'sent' && <p className="muted">邮件已发送，如未收到请检查垃圾邮件箱。</p>}
    {notification.state === 'email_failed' && <StatusBlock title="邮件发送失败" tone="error" compact>
      <p>请检查提醒邮箱是否填写正确；如多次失败，请联系管理员排查。</p>
    </StatusBlock>}
    {notification.delivery_unknown_count > 0 && <StatusBlock title="部分邮件发送结果不确定" tone="warning" compact>
      <p>有 {notification.delivery_unknown_count} 封邮件可能已发出，已计入提醒次数，系统不会自动重发。请检查收件箱和垃圾邮件箱。</p>
    </StatusBlock>}
  </section>
}
