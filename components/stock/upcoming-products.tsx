import Link from 'next/link'
import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAll } from '@/lib/supabase/fetch-all'
import { upcomingProducts } from '@/lib/stock/upcoming-products'

export async function UpcomingProducts({ db, today }: { db: SupabaseClient; today: string }) {
  const data = await Promise.all([
    fetchAll((from, to) => db.from('deliveries')
      .select('id,active_date,products,product_id,list_product,qty,status,delivery_date,rescheduled_to')
      .gte('active_date', today).in('status', ['pending', 'assigned', 'picked_up', 'cms', 'nwd'])
      .or('sales_type.is.null,sales_type.neq.refund').order('active_date').order('id').range(from, to)),
    fetchAll((from, to) => db.from('products').select('id,name,product_variants(attribute_value)').order('id').range(from, to)),
  ]).catch(() => null)
  if (!data) return <p role="alert">Could not check all scheduled products. Refresh to retry.</p>
  const days = upcomingProducts(data[0], data[1])
  return (
    <section className="mx-auto max-w-3xl space-y-3 px-3 pb-20 text-sm">
      <Link href={`/dashboard/storekeeper/opening-stock?date=${today}`} className="underline">Back to opening stock</Link>
      <h1 className="text-xl font-semibold">Scheduled product checks</h1>
      <p className="text-muted-foreground">All open deliveries from today, including unconfirmed orders and reattempts. Refunds are excluded. Quantities are order units, before stock and call checks.</p>
      <p>Conflicting labels are ignored on new sheets. Check any unmatched items before loading.</p>
      {!days.size && <p>No open deliveries scheduled.</p>}
      {Array.from(days, ([date, day]) => (
        <article key={date} className="space-y-2 rounded-xl border bg-card p-3">
          <h2 className="font-semibold"><Link className="underline" href={`/dashboard/storekeeper/opening-stock?date=${date}`}>{date}</Link> · {day.orders} orders · {day.units} units</h2>
          <p>{day.linked} by ID · {day.matchedByName} by name · {day.review} to verify</p>
          <p>{day.ignored} units with ignored list labels</p>
          {day.items.size > 0 && <ul className="space-y-1 border-t pt-2 text-xs">
            {Array.from(day.items, ([detail, { name, qty }]) => (
              <li className="break-words" key={detail}>
                {qty} × {detail}{day.totals.get(name) !== qty && ` (${day.totals.get(name)} units of this item scheduled)`}
              </li>
            ))}
          </ul>}
        </article>
      ))}
    </section>
  )
}
