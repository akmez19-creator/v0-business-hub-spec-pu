import Link from 'next/link'
import { createAdminClient } from '@/lib/supabase/server'
import { fetchAll } from '@/lib/supabase/fetch-all'
import { MAURITIUS_TZ } from '@/lib/business-date'
import { CmsCloseCorrection } from './cms-close-correction'

// A request survives the ordinary 48-hour queue and any later change of
// delivery status. It is never replayed as an instruction to change stock.
export async function CmsCorrections({ history }: { history: boolean }) {
  const db = createAdminClient()
  const events = await fetchAll((from, to) => db.from('delivery_change_log')
    .select('id,delivery_id,field,old_value,new_value,reason,created_at,profiles(name),deliveries(order_code,contractor_id)')
    .in('field', ['cms_correction', 'cms_correction_closed'])
    .order('created_at', { ascending: false }).order('id').range(from, to)).catch(() => null)
  if (!events) return <p role="alert" className="text-sm text-destructive">Could not load corrections. Refresh CMS Review.</p>
  const closed = new Map(events.filter(e => e.field === 'cms_correction_closed').map(e => [e.delivery_id + '/' + e.old_value, e]))
  const requests = events.filter(e => e.field === 'cms_correction' && (history || !closed.has(e.delivery_id + '/' + e.id)))
  if (!requests.length) return null
  return (
    <details id="cms-corrections" open={!history} className="scroll-mt-24 rounded-xl border border-amber-500/40 bg-card p-4">
      <summary className="cursor-pointer font-semibold">{history ? 'Correction history' : 'Corrections awaiting checks'} ({requests.length})</summary>
      <p className="mt-2 text-sm text-muted-foreground">Check Results, returns and cash with the storekeeper. Closing a request records the outcome and leaves the order unchanged.</p>
      {requests.map(r => {
        const done = closed.get(r.delivery_id + '/' + r.id)
        const delivery = Array.isArray(r.deliveries) ? r.deliveries[0] : r.deliveries
        const person = Array.isArray(r.profiles) ? r.profiles[0] : r.profiles
        const resolver = Array.isArray(done?.profiles) ? done.profiles[0] : done?.profiles
        const date = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: MAURITIUS_TZ })
        return (
          <article key={r.id} className="mt-4 space-y-2 break-words border-t pt-3 text-sm">
            <p className="font-medium">{delivery?.order_code} · {person?.name} · {date(r.created_at)}</p>
            <p className="whitespace-pre-line text-xs text-muted-foreground">{r.old_value}</p>
            <p><strong>Requested</strong> · {r.new_value}</p>
            <p>{r.reason}</p>
            {done ? <p className="text-muted-foreground">Closed by {resolver?.name} · {date(done.created_at)} · {done.reason}</p> : <>
              <Link prefetch={false} className="inline-block py-1 font-medium underline"
                href={delivery?.contractor_id ? '/dashboard/storekeeper/round/' + delivery.contractor_id + '?focus=' + r.delivery_id : '/dashboard/storekeeper/round'}>
                Check round results
              </Link>
              <CmsCloseCorrection id={r.id} />
            </>}
          </article>
        )
      })}
    </details>
  )
}
