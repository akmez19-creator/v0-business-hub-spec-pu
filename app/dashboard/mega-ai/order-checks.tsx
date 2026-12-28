'use client'

import { useState } from 'react'
import type { OrderReport, OrderAlert, Signal } from '@/lib/mega-ai/order-contract'

const labels: Record<Signal, string> = {
  cancellation: 'Possible cancellation', extra: 'Extra units', quantity: 'Quantity change',
  pack: 'Pack count', product: 'Product change', address: 'Delivery address',
  date: 'Delivery date', number: 'Contact number',
}
const groups = {
  all: 'All listed', flagged: 'Flagged', after: 'After confirmation', issued: 'Stock issued',
  ...labels, gaps: 'Missing evidence',
}
type Filter = keyof typeof groups
const filters = Object.keys(groups) as Filter[]
const pageSize = 15
const panel = 'min-w-0 rounded-2xl border bg-card p-4 shadow-sm sm:p-5'
const quiet = 'text-xs leading-5 text-muted-foreground'
const warning = 'text-sm text-amber-900 dark:text-amber-200'
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Indian/Mauritius', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
})
function stamp(at: string | null) {
  const time = Date.parse(at ?? '')
  return Number.isFinite(time) ? clock.format(time) : null
}

export function matchesOrderFilter(row: OrderAlert, filter: Filter) {
  switch (filter) {
    case 'all': return true
    case 'flagged': return row.signals.length > 0
    case 'gaps': return row.link !== 'linked' || row.incomplete
    case 'after': return row.afterConfirmation
    case 'issued': return row.issued && row.signals.length > 0
    default: return row.signals.includes(filter)
  }
}

function OrderRow({ row }: { row: OrderAlert }) {
  const when = stamp(row.latest)
  const params = new URLSearchParams()
  if (row.day) params.set('day', row.day)
  params.set('focus', row.id)
  const reasons = row.signals.map(key => labels[key])
  if (row.link === 'unlinked') reasons.push('No linked chat')
  if (row.link === 'ambiguous') reasons.push('Chat match unclear')
  if (row.incomplete) reasons.push('Partial history')
  return <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-sm">
    <div className="w-32">
      <div className="break-words font-semibold">{row.code || 'Order'}</div>
      <div className={quiet}>{row.day || 'No delivery date'}</div>
    </div>
    <div className="min-w-0 flex-1 basis-56">
      <p className="font-medium">{reasons.join(' · ')}</p>
      <p className={quiet}>
        {[row.afterConfirmation ? 'After confirmation' : row.confirmed ? 'Confirmed order' : '',
          when ? 'Latest activity ' + when : '', row.multi ? 'Check which item the customer meant' : ''].filter(Boolean).join(' · ')}
      </p>
      {row.issued && <p className={warning}>Stock issued. Check with the rider before making changes.</p>}
    </div>
    <a href={'/dashboard/inbox/confirmations?' + params.toString()}
      aria-label={'Review ' + (row.code || 'order') + ' in Confirmation calls'}
      className="inline-flex min-h-10 items-center rounded-xl border px-3 font-medium text-teal-800 hover:bg-muted dark:text-teal-300">
      Review order
    </a>
  </li>
}

function OrderList({ alerts }: { alerts: OrderAlert[] }) {
  const [filter, setFilter] = useState<Filter>('all')
  const [limit, setLimit] = useState(pageSize)
  const visible = alerts.filter(row => matchesOrderFilter(row, filter))
  return <details className="mt-3 border-t pt-3 text-sm">
    <summary className="cursor-pointer font-semibold text-teal-800 dark:text-teal-300">
      Review {alerts.length} {alerts.length === 1 ? 'order' : 'orders'} with flags or missing evidence
    </summary>
    <p className={'mt-2 ' + quiet}>Each order appears once and can match several filters. Check the latest agreement before changing any order.</p>
    <div role="group" aria-label="Filter orders" className="my-3 flex flex-wrap gap-1.5">
      {filters.map(key => {
        const count = alerts.filter(row => matchesOrderFilter(row, key)).length
        return <button key={key} type="button" aria-pressed={key === filter} disabled={!count}
          onClick={() => {setFilter(key); setLimit(pageSize)}}
          className={'min-h-10 rounded-xl border px-3 text-xs font-medium disabled:opacity-50 ' +
            (key === filter ? 'border-teal-800 bg-teal-800 text-white' : 'hover:bg-muted')}>
          {groups[key]} · {count}
        </button>
      })}
    </div>
    <p aria-live="polite" className={quiet}>Showing {Math.min(limit, visible.length)} of {visible.length} · Mauritius time</p>
    <ul className="divide-y">{visible.slice(0, limit).map(row => <OrderRow key={row.id} row={row}/>)}</ul>
    {limit < visible.length && <button type="button" className="min-h-10 rounded-xl border px-4 font-medium hover:bg-muted"
      onClick={() => setLimit(n => n + pageSize)}>Show more orders</button>}
  </details>
}

export function OrderChecks({ report, now }: { report: OrderReport | null, now: number }) {
  const at = stamp(report?.at ?? null)
  const stale = !report || !at || now - Date.parse(report.at) >= 30 * 60_000
  return <section aria-label="Order checks" className={panel}>
    <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1">
      <h2 className="font-semibold">Order checks</h2>
      <p className={quiet}>Every 15 minutes{at && ' · Last checked ' + at + ' Mauritius'}</p>
    </div>
    {!report ? <p role="status" className={'mt-2 ' + warning}>No report available yet. Refresh after the next check.</p> : <>
      {stale && <p role="status" className={'mt-2 ' + warning}>This report may be out of date. Refresh before acting.</p>}
      {report.overflow && <p role="status" className={'mt-2 ' + warning}>Only part of the order list was checked. Totals cover that part only.</p>}
      <dl className="my-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[[report.open, 'Open orders'], [report.flagged, 'Flagged orders'], [report.afterConfirmation, 'After confirmation'],
          [report.issuedFlags, 'Flagged with stock issued']].map(([count, label]) =>
          <div key={label} className="flex flex-col-reverse justify-end rounded-xl bg-muted/60 px-3 py-2">
            <dt className={quiet}>{label}</dt><dd className="text-xl font-semibold tabular-nums">{count.toLocaleString('en-GB')}</dd>
          </div>)}
      </dl>
      <p className="text-sm">{report.confirmed} confirmed · {report.linked} linked to a chat</p>
      {(report.unlinked + report.ambiguous + report.incomplete > 0) &&
        <p className={'mt-1 ' + warning}>{report.unlinked} without a chat link · {report.ambiguous} unclear {report.ambiguous === 1 ? 'match' : 'matches'} · {report.incomplete} with partial history</p>}
    </>}
    <p className={'mt-1 ' + quiet}>These checks never change orders or send messages.</p>
    {report && report.alerts.length > 0 && <OrderList key={report.at} alerts={report.alerts}/>}
  </section>
}
