/** @param {{paused: boolean, onResume: ()=>void, busy?: boolean}} props */
export function PollingNotice({ paused, onResume, busy = false }) {
  if (!paused) return null
  return <div className="polling-notice" role="status">
    <p>后台仍在处理中，页面已暂停自动刷新。</p>
    <button type="button" className="quiet" disabled={busy} onClick={onResume}>{busy ? '正在恢复…' : '继续自动刷新'}</button>
  </div>
}
