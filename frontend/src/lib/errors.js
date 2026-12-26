/** @type {Record<string, string>} */
const ERROR_CODE_LABELS = {
  SCHOOL_TIMEOUT: '学校系统响应超时',
  SCHOOL_UNAVAILABLE: '学校服务暂时不可用',
  SCHOOL_LOGIN_REJECTED: '学校账号或密码有误',
  SCHOOL_REAUTH_REQUIRED: '学校认证已失效，请重新认证',
  CAPTCHA_INVALID: '验证码不正确',
  CAPTCHA_EXPIRED: '验证码已过期',
  RATE_LIMITED: '请求太频繁，请稍后再试',
  OPERATION_IN_PROGRESS: '有其他操作正在进行，请稍候',
  VERSION_CONFLICT: '设置已被其他地方修改，请先核对',
  FEATURE_DISABLED: '该功能暂未开放',
  NOT_FOUND: '未找到对应记录',
  SNAPSHOT_EXPIRED: '列表已过期，请刷新第一页',
  NETWORK_ERROR: '网络连接失败',
  REQUEST_TIMEOUT: '请求超时',
  SERVICE_UNAVAILABLE: '服务暂时不可用',
  PROXY_ERROR: '网络通道异常，请稍后重试',
  SMTP_AUTH_FAILED: '邮件服务认证失败',
  SMTP_RESULT_UNKNOWN: '邮件发送结果不确定',
  SMTP_DELIVERY_FAILED: '邮件发送失败',
  EMAIL_FAILED: '邮件发送失败',
  QR_UNAVAILABLE: '暂未获取到付款码',
  QR_FAILED: '付款码生成失败',
  PAYMENT_UNAVAILABLE: '充值功能暂未开放',
  REAL_PAYMENT_NOT_ACCEPTED: '当前环境未开放真实充值',
  INVALID_ARGUMENT: '输入参数不正确',
  APP_SESSION_EXPIRED: '登录已过期，请重新登录',
}

/** @param {string|null|undefined} code @param {string} [fallback] */
export function errorCodeLabel(code, fallback = '服务暂时异常') {
  if (!code) return fallback
  return ERROR_CODE_LABELS[code] ?? fallback
}

/** @param {string|null|undefined} id */
export function shortId(id) {
  if (!id) return '—'
  return id.length > 12 ? `${id.slice(0, 8)}…` : id
}

/** @param {string} text */
export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* 回退到临时输入框复制 */ }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}
