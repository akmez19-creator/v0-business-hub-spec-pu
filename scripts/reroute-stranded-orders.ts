/**
 * Re-route open orders whose contractor is NOT who their locality resolves to.
 *
 * How they got stranded: an agent or admin edited the order's locality (or
 * date) and the edit path kept the OLD locality's contractor and stop code.
 * Re-stamps match on the locality text, so no later region change could ever
 * find them. Both edit paths now re-resolve; this fixes the rows left behind.
 *
 * Dry run by default. `--apply` writes. Only pending/assigned, not stock_out.
 * Day exceptions are honoured because the resolver is the same one the order
 * paths use.
 *
 *   pnpm exec tsx scripts/reroute-stranded-orders.ts [--apply] [--from=YYYY-MM-DD]
 */
import { createClient } from '@supabase/supabase-js'
import { resolveRegionAllocation } from '../lib/allocation/resolve'

const apply = process.argv.includes('--apply')
const fromArg = process.argv.find((a) => a.startsWith('--from='))?.slice(7)
const from = fromArg ?? new Date().toISOString().slice(0, 10)

const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing')
const db = createClient(url, key, { auth: { persistSession: false } })

async function main() {
  const { data: orders, error } = await db
    .from('deliveries')
    .select('id, order_code, locality, active_date, delivery_date, rte, contractor_id, rider_id, status, stock_out')
    .in('status', ['pending', 'assigned'])
    .gte('active_date', from)
  if (error) throw error

  const { data: contractors } = await db.from('contractors').select('id, name')
  const nameOf = (id: string | null) => (id ? contractors?.find((c) => c.id === id)?.name ?? id.slice(0, 8) : '—')

  const changes: Array<{ id: string; code: string; locality: string; day: string; from: string; to: string; rteFrom: string; rteTo: string; patch: Record<string, unknown> }> = []
  let unknownLocality = 0

  for (const o of orders ?? []) {
    if (o.stock_out) continue
    const day = (o.active_date ?? o.delivery_date ?? '').slice(0, 10) || null
    const allocation = await resolveRegionAllocation(db, o.locality ?? '', day)
    if (!allocation.localityId) { unknownLocality++; continue } // not a region we know; leave it alone
    const sameContractor = (allocation.contractorId ?? null) === (o.contractor_id ?? null)
    const sameRte = (allocation.routeCode ?? null) === (o.rte ?? null)
    if (sameContractor && sameRte) continue
    changes.push({
      id: o.id,
      code: o.order_code,
      locality: o.locality ?? '',
      day: day ?? '',
      from: nameOf(o.contractor_id),
      to: nameOf(allocation.contractorId),
      rteFrom: o.rte ?? '—',
      rteTo: allocation.routeCode ?? '—',
      patch: {
        rte: allocation.routeCode,
        contractor_id: allocation.contractorId,
        rider_id: sameContractor ? o.rider_id : allocation.riderId,
        assigned_at: allocation.contractorId ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      },
    })
  }

  console.log(`open orders from ${from}: ${orders?.length ?? 0} · unknown locality (left alone): ${unknownLocality} · to re-route: ${changes.length}`)
  console.table(changes.map(({ code, locality, day, from, to, rteFrom, rteTo }) => ({ code, locality, day, contractor: `${from} -> ${to}`, stop: `${rteFrom} -> ${rteTo}` })))

  if (!apply) { console.log('dry run - pass --apply to write'); return }

  let written = 0
  for (const ch of changes) {
    const { error: upErr } = await db.from('deliveries').update(ch.patch).eq('id', ch.id).in('status', ['pending', 'assigned'])
    if (upErr) { console.log(`FAILED ${ch.code}: ${upErr.message}`); continue }
    written++
  }
  console.log(`re-routed ${written} of ${changes.length}`)
}

main().catch((e) => { console.error(e); process.exit(1) })
