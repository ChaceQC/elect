import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { addDays, isIsoDate, shanghaiDate } from '../../lib/dates.js'

/** @param {string} date */
const monthStart = date => `${date.slice(0, 7)}-01`

/** @param {string} month @param {number} offset */
function moveMonth(month, offset) {
  const date = new Date(`${month}T00:00:00Z`)
  date.setUTCMonth(date.getUTCMonth() + offset)
  return date.toISOString().slice(0, 10)
}

/** @param {string} date @param {number} offset */
function shiftDateByMonths(date, offset) {
  const year = Number(date.slice(0, 4))
  const monthIndex = Number(date.slice(5, 7)) - 1 + offset
  const day = Number(date.slice(8, 10))
  const firstOfTarget = new Date(Date.UTC(year, monthIndex, 1))
  const lastDayOfTarget = new Date(Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0)).getUTCDate()
  return new Date(Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth(), Math.min(day, lastDayOfTarget)))
    .toISOString()
    .slice(0, 10)
}

/** @param {{
 * field: 'start_date'|'end_date',
 * align?: 'start'|'end',
 * range: import('./DateRangePicker.jsx').Range,
 * onChoose: (date: string)=>void,
 * onClose: ()=>void,
 * }} props */
export function DateCalendar({ field, align = 'start', range, onChoose, onClose }) {
  const today = shanghaiDate()
  const validStart = isIsoDate(range.start_date) && range.start_date <= today ? range.start_date : null
  const minimum = field === 'end_date' && validStart ? validStart : null
  const endCap = validStart ? addDays(validStart, 365) : today
  const maximum = field === 'end_date' && validStart ? (endCap < today ? endCap : today) : today

  /** @param {string} date */
  const clamp = date => {
    let result = date
    if (minimum && result < minimum) result = minimum
    if (result > maximum) result = maximum
    return result
  }

  const candidate = isIsoDate(range[field]) ? range[field] : today
  const initial = clamp(candidate)
  const [month, setMonth] = useState(() => monthStart(initial))
  const [focused, setFocused] = useState(() => initial)
  const focusReason = useRef(/** @type {'mount'|'keyboard'|null} */ ('mount'))
  const root = useRef(/** @type {HTMLDivElement|null} */ (null))

  const offset = (new Date(`${month}T00:00:00Z`).getUTCDay() + 6) % 7
  const days = Array.from({ length: 42 }, (_, i) => addDays(month, i - offset))
  const hasCompleteRange = Boolean(range.start_date && range.end_date)
    && isIsoDate(range.start_date)
    && isIsoDate(range.end_date)
    && range.start_date <= range.end_date

  useEffect(() => {
    if (!focusReason.current) return
    focusReason.current = null
    const target = /** @type {HTMLButtonElement|null|undefined} */ (root.current?.querySelector(`[data-date="${focused}"]`))
    target?.focus()
  }, [focused, month])

  /** @param {string} nextMonth */
  function showMonth(nextMonth) {
    setMonth(nextMonth)
    setFocused(clamp(nextMonth))
  }

  /** @param {import('react').KeyboardEvent} event @param {string} date */
  function keyboard(event, date) {
    const steps = /** @type {Record<string,number>} */ ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 })
    /** @type {string|null} */
    let next = null
    if (event.key in steps) {
      const moved = addDays(date, steps[event.key])
      if (moved > maximum || (minimum && moved < minimum)) {
        event.preventDefault()
        return
      }
      next = moved
    } else if (event.key === 'PageUp') {
      next = clamp(shiftDateByMonths(date, -1))
    } else if (event.key === 'PageDown') {
      next = clamp(shiftDateByMonths(date, 1))
    } else {
      return
    }
    event.preventDefault()
    focusReason.current = 'keyboard'
    setFocused(next)
    if (!days.includes(next)) setMonth(monthStart(next))
  }

  const todayMonth = monthStart(today)
  const canJumpToday = todayMonth <= maximum && (!minimum || moveMonth(todayMonth, 1) > minimum)

  return <div
    className={`date-calendar date-calendar--${align}`}
    ref={root}
    role="group"
    aria-label={field === 'start_date' ? '选择开始日期' : '选择结束日期'}
  >
    <div className="calendar-toolbar">
      <button
        type="button"
        aria-label="上个月"
        className="calendar-arrow"
        disabled={Boolean(minimum && addDays(month, -1) < minimum)}
        onClick={() => showMonth(moveMonth(month, -1))}
      >
        <ChevronLeft size={18} aria-hidden="true" />
      </button>
      <strong aria-live="polite">{Number(month.slice(0, 4))} 年 {Number(month.slice(5, 7))} 月</strong>
      <button
        type="button"
        aria-label="下个月"
        className="calendar-arrow"
        disabled={moveMonth(month, 1) > maximum}
        onClick={() => showMonth(moveMonth(month, 1))}
      >
        <ChevronRight size={18} aria-hidden="true" />
      </button>
      <button type="button" aria-label="关闭日历" className="calendar-close" onClick={onClose}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>

    <div className="calendar-weekdays" aria-hidden="true">
      {['一', '二', '三', '四', '五', '六', '日'].map(day => <span key={day}>{day}</span>)}
    </div>

    <div className="calendar-days">
      {days.map(date => {
        const isStart = Boolean(range.start_date) && date === range.start_date
        const isEnd = Boolean(range.end_date) && date === range.end_date
        const inRange = hasCompleteRange && date > range.start_date && date < range.end_date
        const isOtherMonth = date.slice(0, 7) !== month.slice(0, 7)
        const isDisabled = date > maximum || Boolean(minimum && date < minimum)
        return <button
          type="button"
          key={date}
          data-date={date}
          aria-label={date}
          aria-pressed={isStart || isEnd}
          aria-current={date === today ? 'date' : undefined}
          disabled={isDisabled}
          tabIndex={date === focused ? 0 : -1}
          className={[
            'calendar-day',
            isStart ? 'range-start' : '',
            isEnd ? 'range-end' : '',
            inRange ? 'in-range' : '',
            isOtherMonth ? 'other-month' : '',
          ].filter(Boolean).join(' ')}
          onKeyDown={event => keyboard(event, date)}
          onClick={() => onChoose(date)}
        >
          <span>{Number(date.slice(8))}</span>
        </button>
      })}
    </div>

    <div className="calendar-footer">
      <span>{field === 'start_date' ? '选择开始日期' : '选择结束日期'}</span>
      <button type="button" disabled={!canJumpToday} onClick={() => showMonth(todayMonth)}>本月</button>
    </div>
  </div>
}
