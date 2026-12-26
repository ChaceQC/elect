let serverOffset = 0
/** @param {number} [now] */
export const serverNow = (now = Date.now()) => now + serverOffset
/** @param {string|undefined} timestamp */
export function calibrateTime(timestamp) {
  if (timestamp && Number.isFinite(Date.parse(timestamp))) serverOffset = Date.parse(timestamp) - Date.now()
}
/** @param {Date} [now] */
export function shanghaiDate(now = new Date(Date.now() + serverOffset)) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-')
}
/** @param {string} date @param {number} days */
export function addDays(date, days) {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}
/** @param {string} date */
export function isIsoDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const parsed = new Date(`${date}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}
/** @param {string} start @param {string} end */
export function selectableRange(start, end) { return validDateRange(start, end) && end <= shanghaiDate() }

/** @param {string} start @param {string} end @returns {{field: 'start'|'end'|'both', message: string}|null} */
export function rangeValidationIssue(start, end) {
  if (!start) return { field: 'start', message: '请填写开始日期（YYYY-MM-DD）。' }
  if (!end) return { field: 'end', message: '请填写结束日期（YYYY-MM-DD）。' }
  if (!isIsoDate(start)) return { field: 'start', message: '开始日期格式有误，请用 YYYY-MM-DD。' }
  if (!isIsoDate(end)) return { field: 'end', message: '结束日期格式有误，请用 YYYY-MM-DD。' }
  const today = shanghaiDate()
  if (start > today) return { field: 'start', message: '开始日期不能晚于今天。' }
  if (end > today) return { field: 'end', message: '结束日期不能晚于今天。' }
  if (start > end) return { field: 'both', message: '开始日期不能晚于结束日期。' }
  const days = (new Date(`${end}T00:00:00Z`).getTime() - new Date(`${start}T00:00:00Z`).getTime()) / 86_400_000 + 1
  if (days > 366) return { field: 'both', message: '日期跨度最多 366 天，请缩小范围。' }
  return null
}

const tsFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

/** @param {string|null|undefined} value */
export function timestampLabel(value) {
  if (!value) return '暂无'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '暂无'
  const parts = Object.fromEntries(tsFormatter.formatToParts(date).map(part => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`
}

/** @param {string|null|undefined} value */
export function shortTimeLabel(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const parts = Object.fromEntries(tsFormatter.formatToParts(date).map(part => [part.type, part.value]))
  const day = `${parts.year}-${parts.month}-${parts.day}`
  return day === shanghaiDate() ? `${parts.hour}:${parts.minute}` : `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
}

/** @param {string} start @param {string} end */
export function validDateRange(start, end) {
  if (!isIsoDate(start) || !isIsoDate(end)) return false
  const dates = [start, end].map(value => new Date(`${value}T00:00:00Z`))
  const days = (dates[1].getTime() - dates[0].getTime()) / 86_400_000 + 1
  return days >= 1 && days <= 366
}
