import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'

/** @typedef {'info'|'success'|'error'} ToastTone */
/** @typedef {{id: number, message: string, tone: ToastTone}} ToastItem */
/** @typedef {(input: string | {message: string, tone?: ToastTone}) => void} ToastFn */

const ToastContext = createContext(/** @type {ToastFn|null} */ (null))

/** @param {{children: import('react').ReactNode}} props */
export function ToastProvider({ children }) {
  const [items, setItems] = useState(/** @type {ToastItem[]} */ ([]))
  const nextId = useRef(1)
  const paused = useRef(false)
  const host = useRef(/** @type {HTMLDivElement|null} */ (null))
  const timers = useRef(/** @type {Map<number, ReturnType<typeof setTimeout>>} */ (new Map()))

  const dismiss = useCallback(/** @param {number} id */ id => {
    const timer = timers.current.get(id)
    if (timer) { clearTimeout(timer); timers.current.delete(id) }
    setItems(prev => prev.filter(item => item.id !== id))
  }, [])

  const schedule = useCallback(/** @param {number} id */ id => {
    const existing = timers.current.get(id)
    if (existing) clearTimeout(existing)
    timers.current.set(id, setTimeout(() => {
      if (paused.current) { schedule(id); return }
      dismiss(id)
    }, 4000))
  }, [dismiss])

  const push = useCallback(/** @type {ToastFn} */ input => {
    const message = typeof input === 'string' ? input : input.message
    const tone = typeof input === 'string' ? 'info' : (input.tone ?? 'info')
    if (!message) return
    const id = nextId.current++
    setItems(prev => [...prev.slice(-2), { id, message, tone }])
    schedule(id)
  }, [schedule])

  useEffect(() => {
    const activeTimers = timers.current
    return () => { for (const timer of activeTimers.values()) clearTimeout(timer); activeTimers.clear() }
  }, [])

  useEffect(() => {
    const el = host.current
    if (!el || typeof el.showPopover !== 'function') return
    try {
      if (items.length > 0 && !el.matches(':popover-open')) el.showPopover()
      else if (items.length === 0 && el.matches(':popover-open')) el.hidePopover()
    } catch { /* 浏览器或测试环境不支持 popover 时使用普通固定定位 */ }
  }, [items.length])

  return <ToastContext.Provider value={push}>{children}
    <div ref={host} popover="manual" className={`toast-stack${items.length ? ' is-visible' : ''}`}
      onMouseEnter={() => { paused.current = true }}
      onMouseLeave={() => { paused.current = false }}
      onFocus={() => { paused.current = true }}
      onBlur={() => { paused.current = false }}>
      {items.map(item => <div key={item.id} className={`toast toast-${item.tone}`} role={item.tone === 'error' ? 'alert' : 'status'}>
        <span>{item.message}</span>
        <button type="button" className="icon-button toast-close" aria-label="关闭提示" onClick={() => dismiss(item.id)}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>)}
    </div>
  </ToastContext.Provider>
}

export function useToast() {
  const toast = useContext(ToastContext)
  if (!toast) throw new Error('缺少提示上下文')
  return toast
}
