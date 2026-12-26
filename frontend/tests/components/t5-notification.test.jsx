import { afterEach, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { NotificationStatus } from '../../src/features/monitoring/NotificationStatus.jsx'
import { monitor } from '../fixtures/t3.js'

afterEach(cleanup)

it('SMTP接受和未知结果保留真实边界，未知占次数且不会自动重发', () => {
  const notification = { ...monitor().notification, state: /** @type {const} */ ('delivery_unknown'), delivery_unknown_count: 1 }
  render(<NotificationStatus notification={notification} />)
  expect(screen.getByText('部分邮件发送结果不确定')).toBeInTheDocument()
  expect(screen.getByText(/已计入提醒次数，系统不会自动重发/)).toBeInTheDocument()
  cleanup()
  render(<NotificationStatus notification={{ ...notification, state: 'sent', delivery_unknown_count: 0 }} />)
  expect(screen.getByText('已发送')).toBeInTheDocument()
  expect(screen.getByText(/邮件已发送，如未收到请检查垃圾邮件箱/)).toBeInTheDocument()
})

it('明确失败经错误码翻译且持久重试时间可见', () => {
  render(<NotificationStatus notification={{ ...monitor().notification, state: 'email_failed', last_error_code: 'SMTP_550', next_retry_at: '2026-10-01T12:00:00+08:00' }} />)
  expect(screen.getByText('邮件发送失败')).toBeInTheDocument()
  expect(screen.getByText('失败原因')).toBeInTheDocument()
  expect(screen.getByText('邮件发送异常')).toBeInTheDocument()
  expect(screen.queryByText(/SMTP_550/)).not.toBeInTheDocument()
  expect(screen.getByText('下次重试')).toBeInTheDocument()
  expect(screen.getByText('2026-10-01 12:00:00')).toBeInTheDocument()
})
