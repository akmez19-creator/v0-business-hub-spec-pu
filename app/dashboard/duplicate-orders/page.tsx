import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { getUrgentDuplicates, tomorrowInMauritius } from '@/lib/orders/duplicate-review'
import { todayInMauritius } from '@/lib/business-date'
import { Badge } from '@/components/ui/badge'
import { AlertTriangle } from 'lucide-react'

const ALLOWED = ['admin', 'manager']

export const metadata = {
  title: 'Duplicate orders | AKMEZ Business Hub',
  description: 'Orders raised twice for the same customer, product and delivery day.',
}

function time(iso: string | null): string {
  if (!iso) return '-'
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export default async function DuplicateOrdersPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !ALLOWED.includes(profile.role)) redirect('/dashboard')

  const groups = await getUrgentDuplicates()
  const today = todayInMauritius()
  const tomorrow = tomorrowInMauritius(today)
  const extraRows = groups.reduce((n, g) => n + g.orders.length - 1, 0)

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-foreground">Duplicate orders</h2>
        <p className="text-muted-foreground text-pretty">
          The same customer, product and delivery day entered more than once - each extra copy is an
          item a rider would take out twice. Showing orders raised today ({today}) or due tomorrow ({tomorrow}).
        </p>
      </div>

      {groups.length === 0 ? (
        <div className="rounded-lg border border-border bg-card p-8 text-center">
          <p className="text-sm text-muted-foreground">
            No duplicates raised today or going out tomorrow. New ones are now refused as they are created.
          </p>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2 rounded-md border border-amber-500/60 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {groups.length} {groups.length === 1 ? 'customer has' : 'customers have'} a repeated order
              {' '}({extraRows} extra {extraRows === 1 ? 'row' : 'rows'}). Cancel the copy you do not want from the order search - nothing is changed here.
            </span>
          </div>

          <ul className="space-y-3">
            {groups.map((g) => (
              <li key={g.key} className="rounded-lg border border-border bg-card p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-foreground">{g.customerName || 'Unnamed customer'}</p>
                    <p className="text-sm text-muted-foreground">
                      {g.products} &middot; {g.phone} &middot; delivery {g.deliveryDate}
                    </p>
                  </div>
                  <Badge variant="outline" className="border-amber-500/60 text-amber-600 dark:text-amber-400">
                    {g.reason === 'due_tomorrow' ? 'Going out tomorrow' : g.reason === 'both' ? 'Raised today, out tomorrow' : 'Raised today'}
                  </Badge>
                </div>

                <ul className="mt-3 space-y-1.5">
                  {g.orders.map((o, i) => (
                    <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                      <span className={i === 0 ? 'font-medium text-foreground' : 'text-amber-600 dark:text-amber-400'}>
                        {i === 0 ? 'Original' : `Copy ${i}`}
                      </span>
                      <span className="font-mono text-xs text-muted-foreground">{o.orderCode || o.id.slice(0, 8)}</span>
                      <span className="text-muted-foreground">{o.qty ?? 1} &times;</span>
                      <span className="text-muted-foreground">{o.status}</span>
                      <span className="text-muted-foreground">raised {time(o.createdAt)}</span>
                      <span className="text-muted-foreground">by {o.agent || 'unknown'}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
