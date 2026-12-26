import { useEffect, useId, useRef, useState } from 'react'
import { ArrowRight, CalendarDays } from 'lucide-react'
import { addDays, isIsoDate, rangeValidationIssue, shanghaiDate } from '../../lib/dates.js'
import { DateCalendar } from './DateCalendar.jsx'

/** @typedef {{start_date: string, end_date: string}} Range */
/** @param {{range: Range, onApply: (range: Range)=>void}} props */
export function DateRangePicker({ range, onApply }) {
  const [draft, setDraft] = useState(range)
  const [active, setActive] = useState(/** @type {'start_date'|'end_date'|null} */ (null))
  const root = useRef(/** @type {HTMLFormElement|null} */ (null))
  const startTrigger = useRef(/** @type {HTMLButtonElement|null} */ (null))
  const endTrigger = useRef(/** @type {HTMLButtonElement|null} */ (null))
  const lastTrigger = useRef(/** @type {HTMLButtonElement|null} */ (null))
  const errorId = useId()

  const today = shanghaiDate()
  const issue = rangeValidationIssue(draft.start_date, draft.end_date)
  const valid = issue === null
  const changed = draft.start_date !== range.start_date || draft.end_date !== range.end_date
  const startInvalid = issue !== null && (issue.field === 'start' || issue.field === 'both')
  const endInvalid = issue !== null && (issue.field === 'end' || issue.field === 'both')

  useEffect(() => {
    /** @param {PointerEvent} event */
    const outside = event => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setActive(null)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [])

  function close() {
    setActive(null)
    lastTrigger.current?.focus()
  }

  /** @param {'start_date'|'end_date'} field @param {boolean} [toggle] */
  function openCalendar(field, toggle = false) {
    lastTrigger.current = field === 'start_date' ? startTrigger.current : endTrigger.current
    setActive(prev => (toggle && prev === field ? null : field))
  }

  /** @param {'start_date'|'end_date'} field @param {string} label @param {boolean} invalid @param {import('react').RefObject<HTMLButtonElement|null>} triggerRef */
  function renderField(field, label, invalid, triggerRef) {
    const isOpen = active === field
    const fieldClasses = [
      'date-field',
      isOpen ? 'is-open' : '',
      invalid ? 'is-invalid' : '',
    ].filter(Boolean).join(' ')
    return <div className="date-field-wrap" key={field}>
      <div className={fieldClasses} onClick={() => openCalendar(field, false)}>
        <button
          ref={triggerRef}
          type="button"
          className="date-trigger"
          aria-label={`打开${label}日历`}
          aria-expanded={isOpen}
          onClick={event => {
            event.stopPropagation()
            openCalendar(field, true)
          }}
        >
          <CalendarDays size={18} aria-hidden="true" />
        </button>
        <label onClick={event => event.stopPropagation()}>
          <span>{label}</span>
          <input
            type="text"
            inputMode="numeric"
            placeholder="YYYY-MM-DD"
            maxLength={10}
            autoComplete="off"
            value={draft[field]}
            aria-invalid={invalid}
            aria-describedby={invalid ? errorId : undefined}
            onClick={() => openCalendar(field, false)}
            onChange={event => setDraft(prev => ({ ...prev, [field]: event.target.value }))}
          />
        </label>
      </div>
    </div>
  }

  return <form
    ref={root}
    className="card history-range"
    onKeyDown={event => {
      if (event.key === 'Escape' && active) {
        event.preventDefault()
        close()
      }
    }}
    onSubmit={event => {
      event.preventDefault()
      if (valid && changed) {
        setActive(null)
        onApply(draft)
      }
    }}
  >
    <div className="card-heading">
      <h2><CalendarDays size={18} aria-hidden="true" />时间范围</h2>
      <div className="segments" role="group" aria-label="快捷日期范围">
        {[7, 30, 90].map(days => {
          const presetStart = addDays(today, 1 - days)
          const selected = draft.start_date === presetStart && draft.end_date === today
          return <button
            className={selected ? 'selected' : ''}
            aria-pressed={selected}
            type="button"
            key={days}
            onClick={() => {
              const next = { start_date: presetStart, end_date: today }
              setActive(null)
              setDraft(next)
              onApply(next)
            }}
          >最近{days}天</button>
        })}
      </div>
    </div>

    <div className="range-form">
      <div className="date-picker">
        <div className="date-fields">
          {renderField('start_date', '开始日期', startInvalid, startTrigger)}
          <ArrowRight className="date-field-arrow" size={16} aria-hidden="true" />
          {renderField('end_date', '结束日期', endInvalid, endTrigger)}
        </div>
        {active && <DateCalendar
          key={active}
          field={active}
          align={active === 'end_date' ? 'end' : 'start'}
          range={draft}
          onClose={close}
          onChoose={date => {
            if (active === 'start_date') {
              const currentEnd = isIsoDate(draft.end_date) ? draft.end_date : date
              const cap = addDays(date, 365)
              const maxEnd = cap < today ? cap : today
              const nextEnd = currentEnd < date ? date : currentEnd > maxEnd ? maxEnd : currentEnd
              setDraft({ start_date: date, end_date: nextEnd })
              setActive('end_date')
            } else {
              setDraft(prev => ({ ...prev, end_date: date }))
              close()
            }
          }}
        />}
      </div>
      <button type="submit" className="primary" disabled={!changed || !valid}>应用日期范围</button>
    </div>

    <p className="field-hint tabular" aria-live="polite">
      当前展示：{range.start_date} 至 {range.end_date}{changed ? ' · 修改尚未应用' : ''}
    </p>
    {issue && <p id={errorId} className="form-error" role="alert">{issue.message}</p>}
  </form>
}
