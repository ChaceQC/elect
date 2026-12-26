import { lazy, Suspense } from 'react'

const Chart = lazy(() => import('./ConsumptionTrend.jsx').then(module => ({ default: module.ConsumptionTrend })))

/** @param {{buckets: import('../../api/generated').components['schemas']['Bucket'][], granularity?: 'day'|'week'|'month'}} props */
export function ConsumptionTrend(props) {
  return <Suspense fallback={
    <div className="skeleton-block consumption-chart" role="status" aria-label="正在加载图表…">
      <span className="sr-only">正在加载图表…</span>
    </div>
  }><Chart {...props} /></Suspense>
}
