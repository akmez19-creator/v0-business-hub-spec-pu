import type { EarlierCheck } from '@/lib/stock/earlier-orders'
import { staleWindowStart } from '@/lib/stale-open-orders'

export function EarlierOrderChecks({ checks, names, today, canOpen, canDispatch }: {
  checks: EarlierCheck[]
  names: Map<string, string>
  today: string
  canOpen: boolean
  canDispatch: boolean
}) {
  if (!checks.length) return null
  const unassigned = checks.filter(row => row.kind === 'unassigned').length
  const stock = checks.filter(row => row.kind === 'stock').length
  const results = checks.length - unassigned - stock
  const windowStart = staleWindowStart(today)
  return (
    <details className="mt-2 rounded-lg border border-border px-3 text-xs">
      <summary className="cursor-pointer py-2 font-medium">
        Earlier orders · {[
          results && `${results} rider result${results === 1 ? '' : 's'} pending`,
          stock && `${stock} stock check${stock === 1 ? '' : 's'}`,
          unassigned && `${unassigned} unassigned`,
        ].filter(Boolean).join(' · ')}
      </summary>
      {unassigned > 0 && <p className="mb-1 text-muted-foreground">Unassigned orders stay in scheduling. They do not count against a van.</p>}
      {stock > 0 && <p className="mb-1 text-amber-600 dark:text-amber-400">A rider link is missing. Check the sheet and stock history before preparing the van.</p>}
      {canOpen && <ul className="divide-y divide-border">
        {checks.map(row => {
          const date = new Date(row.active_date + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
          const inCalls = row.active_date >= windowStart && row.sales_type !== 'free_item'
          const href = row.kind === 'result' ? `/dashboard/storekeeper/round/${row.contractor_id}?date=${row.active_date}&focus=${row.id}`
            : row.kind === 'stock' ? `/dashboard/storekeeper/stock-in?contractor=${row.contractor_id}&day=${row.active_date}`
            : inCalls ? `/dashboard/storekeeper/open-orders?focus=${row.id}`
            : canDispatch ? `/dashboard/deliveries/all?order=${row.id}` : null
          const action = row.kind === 'result' ? 'Review result' : row.kind === 'stock' ? 'Check stock' : inCalls ? 'Calls & scheduling' : 'All Deliveries'
          return (
            <li key={row.id} className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1">
              <span>{date} · {row.order_code || 'Order'} · {row.kind === 'unassigned' ? 'No rider' : names.get(row.contractor_id) || 'Van'}</span>
              {href ? <a className="py-2 font-medium underline" href={href}>{action}</a> : <span>Admin review in All Deliveries</span>}
            </li>
          )
        })}
      </ul>}
    </details>
  )
}
