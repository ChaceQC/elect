import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

/** @type {HTMLDialogElement[]} */
const modalStack = []

/** @param {HTMLElement} container */
function findInitialFocus(container) {
  const auto = /** @type {HTMLElement|null} */ (container.querySelector('[data-autofocus]:not([disabled])'))
  if (auto) return auto
  const body = container.querySelector('.modal-body')
  if (!body) return null
  const input = /** @type {HTMLElement|null} */ (body.querySelector(
    'input:not([disabled]):not([readonly]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])'))
  if (input) return input
  const scrollArea = /** @type {HTMLElement|null} */ (body.querySelector('[tabindex="0"]'))
  if (scrollArea) return scrollArea
  return null
}

/** @param {{open: boolean, title: string, onClose: ()=>void, children: import('react').ReactNode, inactive?: boolean, className?: string}} props */
export function Modal({ open, title, onClose, children, inactive = false, className = '' }) {
  const dialog = useRef(/** @type {HTMLDialogElement|null} */ (null))
  const pointerDownOnBackdrop = useRef(false)
  const titleId = useId()

  useEffect(() => {
    if (!open || !dialog.current) return
    const previous = document.activeElement
    const element = dialog.current
    if (!element.open) element.showModal()
    modalStack.push(element)
    const target = findInitialFocus(element) ?? element
    target.focus()
    return () => {
      const idx = modalStack.lastIndexOf(element)
      if (idx >= 0) modalStack.splice(idx, 1)
      if (element.open) element.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [open])

  if (!open) return null

  const isTopModal = () => modalStack.length === 0 || modalStack[modalStack.length - 1] === dialog.current

  /** @param {import('react').MouseEvent<HTMLDialogElement>|import('react').PointerEvent<HTMLDialogElement>} event */
  const isOutsideDialog = event => {
    if (event.target !== event.currentTarget) return false
    const bounds = event.currentTarget.getBoundingClientRect()
    return event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom
  }

  const node = <dialog ref={dialog} tabIndex={-1} className={`modal${className ? ` ${className}` : ''}`}
    aria-labelledby={titleId} inert={inactive} aria-hidden={inactive || undefined}
    onCancel={event => {
      event.preventDefault()
      event.stopPropagation()
      if (isTopModal()) onClose()
    }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.key !== 'Tab' || !isTopModal()) return
      const items = /** @type {NodeListOf<HTMLElement>} */ (event.currentTarget.querySelectorAll(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex="0"]'))
      const visible = [...items].filter(item => item.offsetParent !== null || item === document.activeElement)
      const first = visible[0], last = visible[visible.length - 1]
      if (!first) return
      if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) {
        event.preventDefault(); last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus()
      }
    }}
    onPointerDown={event => { pointerDownOnBackdrop.current = isOutsideDialog(event) }}
    onClick={event => {
      const shouldClose = pointerDownOnBackdrop.current && isOutsideDialog(event)
      pointerDownOnBackdrop.current = false
      if (shouldClose && isTopModal()) onClose()
    }}>
    <div className="modal-content">
      <header>
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="icon-button" aria-label="关闭弹窗" onClick={onClose}><X size={20} aria-hidden="true" /></button>
      </header>
      <div className="modal-body">{children}</div>
    </div>
  </dialog>

  return typeof document === 'undefined' ? node : createPortal(node, document.body)
}
