import { productLabel } from '@/lib/product-label'
import { createAdminClient } from '@/lib/supabase/server'
import { cn } from '@/lib/utils'
import { soldFromVan, SHEET_BASELINE_FROM } from '@/lib/stock/return-check'
import { computeSheetLedger, type RiderDay } from '@/lib/stock/day-ledger'
import { muToday } from '@/lib/business-date'
import { readItemChange } from '@/lib/stock/item-change'

type Row = {
  id: string; order_code: string | null; customer_name: string | null; rider_id: string | null; products: string | null; list_product: string | null
  qty: number | null; amount: number | string | null; status: string; active_date: string; stock_out: boolean | null; stock_verified: boolean | null
  reschedule_stock_mode: string | null; rescheduled_to: string | null; sales_type: string | null; no_stock: boolean | null; delivery_notes: string | null
  payment_cash: number | string | null; payment_juice: number | string | null; payment_bank: number | string | null
  cash_collected: boolean | null; contractor_cash_counted_at: string | null; juice_collected: boolean | null; juice_transferred_at: string | null
}

const rs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-GB')}`
const num = (v: number | string | null | undefined) => Number(v ?? 0) || 0

/**
 * DAILY RECONCILIATION BY VALUE, per rider (owner, 9 Nov): what went OUT with him (value of the orders loaded),
 * what was DELIVERED (value) and what came BACK (CMS / postponed received, leftovers), so
 *   OUT = DELIVERED + BACK + STILL ON VAN + UNACCOUNTED.
 * Then the money side: delivered value vs cash + Juice + bank taken for those deliveries, and where it stands
 * (counted / collected / transferred). Anything that does not close - a unit neither delivered nor back, a
 * delivered order whose payment split does not add up - is listed by client so the right person can be asked.
 * Same component on the storekeeper's Returns and on the contractor's Stock page.
 */
export async function DayReconciliation({ riderIds, day, compact = false }: { riderIds: string[]; day: string; compact?: boolean }) {
  if (!riderIds.length) return null
  const db = createAdminClient()
  const cols = 'id, order_code, customer_name, rider_id, products, list_product, qty, amount, status, active_date, stock_out, stock_verified, reschedule_stock_mode, rescheduled_to, sales_type, no_stock, delivery_notes, payment_cash, payment_juice, payment_bank, cash_collected, contractor_cash_counted_at, juice_collected, juice_transferred_at'
  // The day's round = attempt row dated that day on one of these riders, or active that day.
  const [{ data: attempts }, { data: riders }] = await Promise.all([
    db.from('delivery_attempts').select('delivery_id, rider_id').eq('attempt_date', day).in('rider_id', riderIds),
    db.from('riders').select('id, name').in('id', riderIds),
  ])
  const attemptRider = new Map((attempts ?? []).map((a) => [a.delivery_id as string, a.rider_id as string]))
  const [{ data: a }, { data: b }] = await Promise.all([
    attemptRider.size ? db.from('deliveries').select(cols).in('id', [...attemptRider.keys()]) : Promise.resolve({ data: [] as Row[] }),
    db.from('deliveries').select(cols).in('rider_id', riderIds).eq('active_date', day),
  ])
  const rows = new Map<string, Row>()
  for (const r of [...(a ?? []), ...(b ?? [])] as Row[]) if (!rows.has(r.id)) rows.set(r.id, r)
  // THE PRINTED SHEET decides what went out and did not reach a client (same source as the By-day table), for past
  // days from the baseline: re-routing after the round clears the marks this card used to read, so a van that left
  // with 58 units showed "Out 38" the next morning (Ouwais, 11 Nov).
  const sheet = day >= SHEET_BASELINE_FROM && day < muToday() ? await computeSheetLedger(db, riderIds, day, muToday()) : new Map<string, RiderDay>()
  const fromSheet = new Set([...sheet.values()].filter((d) => d.hasSheet).map((d) => d.riderId))
  const missing = [...new Set([...sheet.values()].filter((d) => d.hasSheet).flatMap((d) => d.leftOrders.map((o) => o.deliveryId)).filter((id) => !rows.has(id)))]
  const leftRows = new Map<string, Row>()
  for (let i = 0; i < missing.length; i += 200) {
    const { data } = await db.from('deliveries').select(cols).in('id', missing.slice(i, i + 200))
    for (const r of (data ?? []) as Row[]) leftRows.set(r.id, r)
  }
  const { data: leftovers } = rows.size ? await db.from('return_collections').select('rider_id, delivery_id, product_name, qty, verified, notes').in('rider_id', riderIds).eq('collection_date', day) : { data: [] }
  // Catalogue price for rows booked at Rs 0 (the value still left the shelf).
  const names = [...new Set([...rows.values(), ...leftRows.values()].map((r) => (r.products ?? '').trim()).filter(Boolean))]
  const { data: prices } = names.length ? await db.from('products').select('name, price').in('name', names) : { data: [] }
  const priceOf = new Map((prices ?? []).map((p) => [String(p.name).trim().toLowerCase(), num(p.price)]))
  const unitValue = (r: Row) => { const q = Math.max(1, Number(r.qty) || 1); const amt = num(r.amount); return amt > 0 ? amt / q : priceOf.get((r.products ?? '').trim().toLowerCase()) ?? 0 }
  const nameOf = new Map((riders ?? []).map((r) => [r.id as string, r.name as string]))

  type Line = { code: string | null; customer: string | null; product: string; qty: number; value: number; why: string }
  type R = { rider: string; out: { units: number; value: number }; delivered: { units: number; value: number; orders: number }; back: { units: number; value: number }; onVan: { units: number; value: number }; unaccounted: Line[]; cash: number; juice: number; bank: number; cashCounted: boolean; cashCollected: boolean; juiceTransferred: boolean; juiceCollected: boolean; moneyGaps: Line[] }
  const per = new Map<string, R>()
  const get = (rid: string): R => { if (!per.has(rid)) per.set(rid, { rider: nameOf.get(rid) ?? 'Rider', out: { units: 0, value: 0 }, delivered: { units: 0, value: 0, orders: 0 }, back: { units: 0, value: 0 }, onVan: { units: 0, value: 0 }, unaccounted: [], cash: 0, juice: 0, bank: 0, cashCounted: true, cashCollected: true, juiceTransferred: true, juiceCollected: true, moneyGaps: [] }); return per.get(rid)! }

  for (const r of rows.values()) {
    if (r.status === 'cancelled' || r.sales_type === 'refund' || r.no_stock) continue
    const rid = attemptRider.get(r.id) ?? r.rider_id
    if (!rid || !riderIds.includes(rid)) continue
    const onSheet = r.stock_out || r.status === 'delivered' || r.status === 'cms' || r.status === 'nwd'
    if (!onSheet) continue
    const q = Math.max(1, Number(r.qty) || 1), v = unitValue(r) * q
    const x = get(rid)
    const label = productLabel(r) || '?'
    x.out.units += q; x.out.value += v
    if (r.status === 'delivered' && r.active_date === day) {
      x.delivered.units += q; x.delivered.value += num(r.amount); x.delivered.orders++
      const cash = num(r.payment_cash), juice = num(r.payment_juice), bank = num(r.payment_bank)
      x.cash += cash; x.juice += juice; x.bank += bank
      if (cash > 0) { if (!r.contractor_cash_counted_at) x.cashCounted = false; if (!r.cash_collected) x.cashCollected = false }
      if (juice > 0) { if (!r.juice_transferred_at) x.juiceTransferred = false; if (!r.juice_collected) x.juiceCollected = false }
      if (Math.abs(num(r.amount) - cash - juice - bank) > 0.5) x.moneyGaps.push({ code: r.order_code, customer: r.customer_name, product: label, qty: q, value: num(r.amount) - cash - juice - bank, why: `Rs ${num(r.amount)} delivered, Rs ${cash + juice + bank} recorded as paid` })
      continue
    }
    // Not delivered that day on a rider with a printed sheet: counted from the sheet below, once.
    if (fromSheet.has(rid)) { x.out.units -= q; x.out.value -= v; continue }
    if (r.status === 'delivered') continue // delivered on a later day: left that day, closed later
    // Sold from the van to another client: out with him, but counted in THAT client's delivered value - not back, not on van.
    // Its value sits in the swap/extra order's DELIVERED figure, so OUT = DELIVERED + BACK still balances.
    if (soldFromVan(r)) continue
    const cameBack = (r.status === 'cms' && r.stock_verified) || r.reschedule_stock_mode === 'received_back'
    const stillOnVan = !cameBack && (r.status === 'cms' || r.status === 'nwd' || (r.rescheduled_to && r.rescheduled_to > day) || r.active_date > day) && r.stock_out
    if (cameBack) { x.back.units += q; x.back.value += v }
    else if (stillOnVan) { x.onVan.units += q; x.onVan.value += v }
    else x.unaccounted.push({ code: r.order_code, customer: r.customer_name, product: label, qty: q, value: v, why: r.status === 'pending' || r.status === 'assigned' ? 'no result entered' : `status ${r.status}, not received, not on the van` })
  }
  const stat = (x: R, r: Row, q: number, back: boolean) => {
    // Postponed that day with another item: the unit that went out is valued as the item it WAS.
    const changed = readItemChange(r.delivery_notes, day)
    const v = (changed ? changed.was.amount / Math.max(1, changed.was.qty) : unitValue(r)) * q
    x.out.units += q; x.out.value += v
    const stillOnVan = !back && (r.status === 'cms' || r.status === 'nwd' || (r.rescheduled_to && r.rescheduled_to > day) || r.active_date > day) && r.stock_out
    if (back) { x.back.units += q; x.back.value += v }
    else if (stillOnVan) { x.onVan.units += q; x.onVan.value += v }
    else x.unaccounted.push({ code: r.order_code, customer: r.customer_name, product: productLabel(r) || '?', qty: q, value: v, why: r.status === 'pending' || r.status === 'assigned' ? 'no result entered' : `status ${r.status}, not received, not on the van` })
  }
  for (const d of sheet.values()) {
    if (!d.hasSheet) continue
    for (const o of d.leftOrders) {
      const r = rows.get(o.deliveryId) ?? leftRows.get(o.deliveryId)
      // Sold from the van to another client: its value sits in that client's DELIVERED figure.
      if (!r || o.qty <= 0 || o.sold) continue
      stat(get(d.riderId), r, o.qty, o.back)
    }
  }
  for (const lo of leftovers ?? []) {
    if (fromSheet.has(lo.rider_id as string)) continue // already in the sheet's units
    const x = get(lo.rider_id as string)
    const q = Math.max(1, Number(lo.qty) || 1)
    const src = lo.delivery_id ? rows.get(lo.delivery_id as string) : undefined
    const v = (src ? priceOf.get(String(lo.product_name ?? '').trim().toLowerCase()) ?? unitValue(src) : priceOf.get(String(lo.product_name ?? '').trim().toLowerCase()) ?? 0) * q
    // Units of an order already counted in OUT (not taken / swapped out) are not out twice.
    if (!src) { x.out.units += q; x.out.value += v }
    if (lo.verified) { x.back.units += q; x.back.value += v } else { x.onVan.units += q; x.onVan.value += v }
  }

  const list = [...per.values()].filter((x) => x.out.units > 0).sort((p, q) => p.rider.localeCompare(q.rider))
  if (!list.length) return null
  const fmtDay = new Date(`${day}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })

  return (
    <section className="glass-card rounded-xl p-3 space-y-3" aria-labelledby="day-recon">
      <div>
        <h3 id="day-recon" className="text-sm font-semibold">Day reconciliation by value · {fmtDay}</h3>
        <p className="text-[11px] text-muted-foreground">Out with the rider = delivered + back in store + still on van + unaccounted. Delivered value must equal cash + Juice + bank taken. Anything open is listed by client.</p>
      </div>
      {list.map((x) => {
        const unacc = x.unaccounted.reduce((s, l) => s + l.value, 0)
        const closes = x.unaccounted.length === 0
        const money = x.cash + x.juice + x.bank
        const moneyDiff = Math.round(x.delivered.value - money)
        return (
          <div key={x.rider} className="rounded-lg border border-border/60 p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold">{x.rider}</p>
              <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-medium', closes && moneyDiff === 0 ? 'bg-emerald-500/15 text-emerald-500' : 'bg-amber-500/15 text-amber-500')}>
                {closes && moneyDiff === 0 ? 'closes' : `${x.unaccounted.length ? `${x.unaccounted.length} unit${x.unaccounted.length > 1 ? 's' : ''} open` : ''}${x.unaccounted.length && moneyDiff ? ' · ' : ''}${moneyDiff ? `money ${rs(Math.abs(moneyDiff))} ${moneyDiff > 0 ? 'short' : 'over'}` : ''}`}
              </span>
            </div>
            <div className={cn('grid gap-1.5 text-center', compact ? 'grid-cols-5' : 'grid-cols-5')}>
              <Stat label="Out" units={x.out.units} value={x.out.value} tone="text-foreground" />
              <Stat label="Delivered" units={x.delivered.units} value={x.delivered.value} tone="text-emerald-500" />
              <Stat label="Back" units={x.back.units} value={x.back.value} tone="text-sky-500" />
              <Stat label="On van" units={x.onVan.units} value={x.onVan.value} tone="text-amber-500" />
              <Stat label="Unaccounted" units={x.unaccounted.reduce((s, l) => s + l.qty, 0)} value={unacc} tone={x.unaccounted.length ? 'text-red-500' : 'text-muted-foreground'} />
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
              <span className="font-medium">Money:</span>
              <span>Cash {rs(x.cash)} <Flag ok={x.cashCollected} okText="collected" midOk={x.cashCounted} midText="counted" /></span>
              <span>Juice {rs(x.juice)} <Flag ok={x.juiceCollected} okText="verified" midOk={x.juiceTransferred} midText="transferred" /></span>
              {x.bank > 0 && <span>Bank {rs(x.bank)}</span>}
              <span className={cn('font-semibold', moneyDiff === 0 ? 'text-emerald-500' : 'text-red-500')}>{moneyDiff === 0 ? `= delivered ${rs(x.delivered.value)}` : `vs delivered ${rs(x.delivered.value)} (${moneyDiff > 0 ? '-' : '+'}${rs(Math.abs(moneyDiff))})`}</span>
            </div>
            {(x.unaccounted.length > 0 || x.moneyGaps.length > 0) && (
              <ul className="space-y-0.5 text-[11px]">
                {x.unaccounted.map((l, i) => <li key={`u${i}`} className="flex justify-between gap-2 text-red-500"><span className="truncate">{l.customer} · {l.product}{l.qty > 1 ? ` ×${l.qty}` : ''} · {l.code}</span><span className="shrink-0">{rs(l.value)} · {l.why}</span></li>)}
                {x.moneyGaps.map((l, i) => <li key={`m${i}`} className="flex justify-between gap-2 text-amber-500"><span className="truncate">{l.customer} · {l.product} · {l.code}</span><span className="shrink-0">{l.why}</span></li>)}
              </ul>
            )}
          </div>
        )
      })}
    </section>
  )
}

function Stat({ label, units, value, tone }: { label: string; units: number; value: number; tone: string }) {
  return (
    <div className="rounded-lg bg-muted/30 px-1 py-1.5">
      <p className="text-[9px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn('text-sm font-bold tabular-nums leading-tight', tone)}>{units}</p>
      <p className={cn('text-[10px] tabular-nums', tone)}>{rs(value)}</p>
    </div>
  )
}

function Flag({ ok, okText, midOk, midText }: { ok: boolean; okText: string; midOk: boolean; midText: string }) {
  const cls = ok ? 'bg-emerald-500/15 text-emerald-500' : midOk ? 'bg-sky-500/15 text-sky-500' : 'bg-amber-500/15 text-amber-500'
  return <span className={cn('rounded px-1 py-0.5 text-[9px] font-medium', cls)}>{ok ? okText : midOk ? midText : 'pending'}</span>
}
