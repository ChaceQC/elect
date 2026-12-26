/** @param {{page: number, total: number, pageSize?: number, busy?: boolean, canNext?: boolean,
 * summary?: string, onPageChange: (page: number)=>void}} props */
export function Pagination({ page, total, pageSize = 10, busy = false, canNext = true, summary, onPageChange }) {
  if (total <= 0) return null
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const hasMultiple = totalPages > 1 || page > 1
  if (!summary && !hasMultiple) return null
  return <div className="pagination-bar">
    {summary ? <p className="muted">{summary}</p> : <span />}
    {hasMultiple && <div className="pagination" role="navigation" aria-label="分页导航">
      <button type="button" className="quiet" disabled={page <= 1 || busy} onClick={() => onPageChange(page - 1)}>上一页</button>
      <span className="pagination-status">第 {page} / {totalPages} 页</span>
      <button type="button" className="quiet" disabled={page >= totalPages || busy || !canNext} onClick={() => onPageChange(page + 1)}>下一页</button>
    </div>}
  </div>
}
