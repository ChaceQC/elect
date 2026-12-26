import { useEffect, useRef } from 'react'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { AriaComponent, GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { moneyLabel } from '../../lib/money.js'

echarts.use([LineChart, AriaComponent, GridComponent, TooltipComponent, CanvasRenderer])

/** @typedef {import('../../api/generated').components['schemas']['Bucket']} Bucket */
/** @param {{buckets: Bucket[], granularity?: 'day'|'week'|'month'}} props */
export function ConsumptionTrend({ buckets, granularity = 'day' }) {
  const hasEstimates = buckets.some(bucket => bucket.estimated_amount != null)
  const description = hasEstimates ? '消费趋势，含余额变化估算，未知日期保留断点' : '学校消费记录趋势，未知日期保留断点'
  const element = useRef(/** @type {HTMLDivElement|null} */ (null))
  const chart = useRef(/** @type {ReturnType<typeof echarts.init>|null} */ (null))

  useEffect(() => {
    if (!element.current) return
    const instance = echarts.init(element.current)
    chart.current = instance
    const resize = () => instance.resize()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)
    observer?.observe(element.current)
    window.addEventListener('resize', resize)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', resize)
      instance.dispose()
      chart.current = null
    }
  }, [])

  useEffect(() => {
    const crossesYear = buckets.length > 1
      && buckets[0].start_date.slice(0, 4) !== buckets[buckets.length - 1].start_date.slice(0, 4)
    const showAllSymbols = buckets.length <= 14

    /** @param {number} index */
    const isIsolated = index => {
      if (buckets[index]?.amount === null) return false
      const prevNull = index === 0 || buckets[index - 1]?.amount === null
      const nextNull = index === buckets.length - 1 || buckets[index + 1]?.amount === null
      return prevNull && nextNull
    }

    const lineData = buckets.map(bucket => {
      if (bucket.amount === null) return null
      const estimated = bucket.estimated_amount != null
      return {
        value: Number(bucket.amount),
        symbol: 'circle',
        symbolSize: estimated ? 7 : 6,
        itemStyle: estimated
          ? { color: '#ffffff', borderColor: '#c97a16', borderWidth: 2.5 }
          : { color: '#1f6fa8', borderColor: '#ffffff', borderWidth: 1.5 },
      }
    })

    const highlightPoints = buckets.map((bucket, index) => {
      if (bucket.amount === null) return null
      const estimated = bucket.estimated_amount != null
      const isolated = isIsolated(index)
      if (!isolated && !estimated) return null
      return {
        value: Number(bucket.amount),
        symbol: 'circle',
        symbolSize: 7,
        itemStyle: estimated
          ? { color: '#ffffff', borderColor: '#c97a16', borderWidth: 2.5 }
          : { color: '#1f6fa8', borderColor: '#ffffff', borderWidth: 1.5 },
      }
    })

    const hasHighlights = highlightPoints.some(point => point !== null)

    chart.current?.setOption({
      animation: false,
      textStyle: { fontFamily: 'Inter, "Segoe UI", "Microsoft YaHei", sans-serif', color: '#4b6880', fontSize: 12 },
      aria: { enabled: true, label: { description } },
      grid: { left: 12, right: 16, top: 38, bottom: 16, containLabel: true },
      tooltip: {
        trigger: 'axis',
        confine: true,
        backgroundColor: '#ffffff',
        borderColor: '#bdd4e8',
        borderWidth: 1,
        textStyle: { color: '#1e3a52', fontSize: 12 },
        formatter: (/** @type {any} */ params) => {
          const first = Array.isArray(params) ? params[0] : params
          const bucket = buckets[first?.dataIndex]
          if (!bucket) return ''
          const heading = bucket.start_date === bucket.end_date
            ? bucket.start_date
            : `${bucket.start_date} 至 ${bucket.end_date}`
          const amountKind = bucket.estimated_amount != null ? '消费金额' : '学校记录金额'
          const estimateLine = bucket.estimated_amount != null
            ? `<br/>含余额变化估算：${moneyLabel(bucket.estimated_amount)}（${bucket.estimated_days}天）`
            : ''
          const coverageSuffix = bucket.complete
            ? ''
            : bucket.known_days === 0
              ? '（暂无数据）'
              : '（部分数据）'
          return `<strong>${heading}</strong><br/>${amountKind}：${moneyLabel(bucket.amount)}${estimateLine}<br/>已知 ${bucket.known_days}/${bucket.expected_days} 天${coverageSuffix}`
        },
      },
      xAxis: {
        type: 'category',
        boundaryGap: buckets.length <= 1,
        data: buckets.map(b => b.start_date),
        axisLabel: {
          hideOverlap: true,
          fontSize: 12,
          color: '#4b6880',
          formatter: (/** @type {string} */ value) => {
            if (granularity === 'month') return value.slice(0, 7)
            if (crossesYear) return value
            return value.slice(5)
          },
        },
        axisLine: { lineStyle: { color: '#cfe0ef' } },
        axisTick: { show: false },
      },
      yAxis: {
        type: 'value',
        name: '消费 / 元',
        nameTextStyle: { color: '#4b6880', fontSize: 12 },
        min: (/** @type {{min: number}} */ value) => {
          if (value.min >= 0) return 0
          const pad = Math.max(Math.abs(value.min) * 0.15, 0.5)
          return Math.floor((value.min - pad) * 10) / 10
        },
        axisLabel: { fontSize: 12, color: '#4b6880' },
        splitLine: { lineStyle: { type: 'dashed', color: '#e2edf6' } },
      },
      series: [
        {
          type: 'line',
          smooth: true,
          connectNulls: false,
          showSymbol: showAllSymbols,
          symbolSize: 6,
          lineStyle: { width: 2.5, color: '#1f6fa8' },
          itemStyle: { color: '#1f6fa8' },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: '#78b8e855' },
              { offset: 1, color: '#f4f9ff00' },
            ]),
          },
          data: lineData,
        },
        ...(hasHighlights && !showAllSymbols ? [{
          type: 'line',
          silent: true,
          showSymbol: true,
          connectNulls: false,
          lineStyle: { width: 0, opacity: 0 },
          tooltip: { show: false },
          z: 4,
          data: highlightPoints,
        }] : []),
      ],
    }, { notMerge: true })
  }, [buckets, description, granularity])

  return <>
    {hasEstimates && <div className="chart-legend" aria-label="图表图例">
      <span className="chart-legend-item"><i className="chart-dot chart-dot-actual" aria-hidden="true" />学校实测</span>
      <span className="chart-legend-item"><i className="chart-dot chart-dot-estimated" aria-hidden="true" />含余额估算</span>
    </div>}
    <div ref={element} className="consumption-chart" role="img" aria-label={description} />
    {hasEstimates && <p className="muted chart-estimate-note">含余额变化估算，充值等变化可能导致偏差；当天首次余额减少计入前一天。</p>}
    <details className="chart-data">
      <summary>查看图表数据（共 {buckets.length} 条）</summary>
      <div className="chart-data-scroll" tabIndex={0}>
        <table className="chart-data-table">
          <caption className="sr-only">图表数据明细</caption>
          <thead>
            <tr>
              <th>日期</th>
              <th className="col-num">消费金额</th>
              <th>数据说明</th>
            </tr>
          </thead>
          <tbody>
            {buckets.map(bucket => {
              const dateLabel = bucket.start_date === bucket.end_date
                ? bucket.start_date
                : `${bucket.start_date} 至 ${bucket.end_date}`
              const suffix = bucket.complete
                ? ''
                : bucket.known_days === 0
                  ? '，暂无数据'
                  : '，部分数据'
              return <tr key={bucket.start_date}>
                <td className="tabular">{dateLabel}</td>
                <td className="col-num tabular">{moneyLabel(bucket.amount)}</td>
                <td>
                  {bucket.estimated_amount != null && `含余额变化估算 ${moneyLabel(bucket.estimated_amount)} · `}
                  已知{bucket.known_days}/{bucket.expected_days}天{suffix}
                </td>
              </tr>
            })}
          </tbody>
        </table>
      </div>
    </details>
  </>
}
