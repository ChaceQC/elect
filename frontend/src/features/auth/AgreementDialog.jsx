import { useEffect, useRef, useState } from 'react'
import { Modal } from '../../components/Modal.jsx'

/** @typedef {import('../../api/generated').components['schemas']['Agreement']} Agreement */

/** @param {{active: boolean, agreement: Agreement, onClose: ()=>void, onRead: ()=>void, showCancel?: boolean, cancelLabel?: string}} props */
export function AgreementBody({ active, agreement, onClose, onRead, showCancel = false, cancelLabel = '返回' }) {
  const content = useRef(/** @type {HTMLDivElement|null} */ (null))
  const [read, setRead] = useState(false)

  useEffect(() => {
    setRead(false)
    if (!active) return undefined
    const checkScroll = () => {
      const element = content.current
      if (element && element.scrollHeight <= element.clientHeight + 2) setRead(true)
    }
    const frame = requestAnimationFrame(() => {
      checkScroll()
      if (showCancel) content.current?.focus()
    })
    let observer = /** @type {ResizeObserver|null} */ (null)
    if (typeof ResizeObserver !== 'undefined' && content.current) {
      observer = new ResizeObserver(checkScroll)
      observer.observe(content.current)
    }
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [active, showCancel, agreement.version, agreement.content_hash])

  return <>
    <p className="muted">版本 {agreement.version}</p>
    <div
      ref={content}
      className="agreement-content"
      tabIndex={0}
      onScroll={event => {
        const element = event.currentTarget
        if (element.scrollTop + element.clientHeight >= element.scrollHeight - 4) setRead(true)
      }}>
      {agreement.content}
    </div>
    <p className="muted">{read ? '已到达协议末尾，请确认。' : '请向下滚动阅读至末尾后确认。'}</p>
    <div className="modal-actions">
      {showCancel && <button type="button" className="quiet" onClick={onClose}>{cancelLabel}</button>}
      <button type="button" disabled={!read} onClick={() => { onRead(); onClose() }}>我已阅读</button>
    </div>
  </>
}

/** @param {{open: boolean, agreement: Agreement, onClose: ()=>void, onRead: ()=>void}} props */
export function AgreementDialog({ open, agreement, onClose, onRead }) {
  return <Modal open={open} title="应用使用协议" onClose={onClose}>
    <AgreementBody active={open} agreement={agreement} onClose={onClose} onRead={onRead} />
  </Modal>
}
