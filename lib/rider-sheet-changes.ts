import type { SupabaseClient } from '@supabase/supabase-js'
import { dayLabels } from '@/lib/list-labels'
import { checkedDispatchRows } from '@/lib/dispatch-address'
import { verifiedAddress, type DeliveryAddressFields } from '@/lib/delivery-address'
import { muToday } from '@/lib/business-date'
import { ROUND_CALL_FIELDS } from '@/lib/confirmation-calls'
import { canIncludeInLiveLoad } from '@/lib/stock/live-opening-rows'

export interface IssuedOrder { id: string; code: string | null; customer: string | null; product: string; printedLabel?: string; qty: number; amount: number; locality: string | null; address?: string | null }
export interface RemovedOrder extends IssuedOrder { reason: string }
export interface RiderChanges {
  riderId: string
  rider: string
  contractor: string
  issuedAt: string
  issueNo: number
  added: IssuedOrder[]
  removed: RemovedOrder[]
  changed: { before: IssuedOrder; after: IssuedOrder }[]
  addresses: { before: IssuedOrder; after: IssuedOrder }[]
  /** Net units to add (+) or take off (-) the rider's load versus the printed sheet. */
  net: { product: string; delta: number }[]
}

interface OpenRow extends DeliveryAddressFields {
  id: string
  order_code: string | null
  customer_name: string | null
  products: string | null
  list_product: string | null
  qty: number | null
  amount: number | string | null
  locality: string | null
  rider_id: string
  contractor_id: string | null
  riders?: { name?: string } | { name?: string }[] | null
  contractors?: { name?: string } | { name?: string }[] | null
}
const nameOf = (v: OpenRow['riders']) => (Array.isArray(v) ? v[0]?.name : v?.name) ?? ''

function toIssued(rows: OpenRow[], printedLabel?: ReturnType<typeof dayLabels>): Map<string, IssuedOrder[]> {
  const byRider = new Map<string, IssuedOrder[]>()
  for (const r of rows) {
    const list = byRider.get(r.rider_id) ?? []
    list.push({ id: r.id, code: r.order_code, customer: r.customer_name, product: (r.products ?? '').trim(), ...(printedLabel ? { printedLabel: printedLabel(r.products) } : {}), qty: Number(r.qty ?? 1), amount: Number(r.amount ?? 0), locality: r.locality, address: verifiedAddress(r)?.detail ?? null })
    byRider.set(r.rider_id, list)
  }
  return byRider
}

/** Remember what is on each rider's paper right now (called when a sheet is printed / downloaded). */
export async function recordSheetIssues(db: SupabaseClient, date: string, rows: OpenRow[], issuedBy: string, kind: 'full' | 'changes' = 'full', onlyRiders?: Set<string>) {
  // Keep the raw product for stock accounting and the exact display name for
  // future comparisons. A partial changes sheet does not reprint every row.
  const byRider = toIssued(rows, kind === 'full' ? dayLabels(rows) : undefined)
  const contractorOfRider = new Map(rows.map((r) => [r.rider_id, r.contractor_id]))
  for (const [riderId, orders] of byRider) {
    if (onlyRiders && !onlyRiders.has(riderId)) continue
    const { data: last } = await db.from('rider_sheet_issues').select('issue_no').eq('sheet_date', date).eq('rider_id', riderId).order('issue_no', { ascending: false }).limit(1).maybeSingle()
    await db.from('rider_sheet_issues').insert({ sheet_date: date, rider_id: riderId, contractor_id: contractorOfRider.get(riderId) ?? null, issue_no: (last?.issue_no ?? 0) + 1, issued_by: issuedBy, kind, orders })
  }
}

/** When the order was printed on that rider's sheet for that day (first print carrying it), or null if it never was. */
export async function printedOnSheet(db: SupabaseClient, orderId: string, date: string, riderId: string): Promise<string | null> {
  const { data } = await db.from('rider_sheet_issues').select('issued_at, orders').eq('sheet_date', date).eq('rider_id', riderId).order('issue_no', { ascending: true })
  const hit = (data ?? []).find((i) => ((i.orders ?? []) as IssuedOrder[]).some((o) => o.id === orderId))
  return (hit?.issued_at as string | undefined) ?? null
}

/** An amendment can move the whole drop, even when only the root was printed.
 * A missing or unreadable sheet result cannot establish that a drop is free to move. */
export async function amendmentCommitment(
  db: SupabaseClient,
  rows: readonly { id: string; rider_id: string | null; active_date: string | null; stock_out: boolean | null }[],
): Promise<'printed sheet' | 'van' | 'uncommitted' | null> {
  const rounds = new Map<string, { rider: string; date: string; ids: Set<string> }>()
  for (const row of rows) {
    if (!row.rider_id) {
      if (row.stock_out) return null
      continue
    }
    if (!row.active_date) return null
    const key = `${row.rider_id}/${row.active_date}`
    const round = rounds.get(key) ?? { rider: row.rider_id, date: row.active_date, ids: new Set<string>() }
    round.ids.add(row.id)
    rounds.set(key, round)
  }
  let printed = false
  for (const { date, rider, ids } of rounds.values()) {
    const { data, error } = await db.from('rider_sheet_issues').select('orders').eq('sheet_date', date).eq('rider_id', rider)
    if (error || !Array.isArray(data)) return null
    for (const issue of data) {
      if (!Array.isArray(issue?.orders)) return null
      for (const order of issue.orders) {
        if (!order?.id) return null
        if (ids.has(order.id)) printed = true
      }
    }
  }
  return printed ? 'printed sheet' : rows.some(row => row.stock_out) ? 'van' : 'uncommitted'
}

/** What changed on each rider's sheet since it was last printed. Riders never printed are skipped. */
export async function loadSheetChanges(db: SupabaseClient, date: string, contractorId?: string | null): Promise<{ changes: RiderChanges[]; snapshotRows: OpenRow[] }> {
  let iq = db.from('rider_sheet_issues').select('rider_id, contractor_id, issue_no, issued_at, orders').eq('sheet_date', date).order('issue_no', { ascending: false })
  if (contractorId) iq = iq.eq('contractor_id', contractorId)
  const { data: issues } = await iq
  const latest = new Map<string, { issue_no: number; issued_at: string; orders: IssuedOrder[] }>()
  for (const i of issues ?? []) if (!latest.has(i.rider_id as string)) latest.set(i.rider_id as string, { issue_no: i.issue_no as number, issued_at: i.issued_at as string, orders: (i.orders ?? []) as IssuedOrder[] })
  if (!latest.size) return { changes: [], snapshotRows: [] }

  // Everything that is on a rider's sheet NOW, whatever its status: a result recorded during the day (delivered,
  // CMS, postponed by the rider) is the rider's own work, not a change to the paper.
  const { data: dayRows, error: dayError } = await db
    .from('deliveries')
    .select(`id, order_code, customer_name, products, list_product, qty, amount, locality, delivery_verified_addresses(detail, locality, verified_at), rider_id, contractor_id, status, sales_type, delivery_date, rescheduled_to, stock_out, stock_out_at, riders(name), contractors(name), ${ROUND_CALL_FIELDS}`)
    .eq('active_date', date)
    .not('rider_id', 'is', null)
    .neq('status', 'cancelled')
    .not('no_stock', 'is', true)
  if (dayError) throw new Error('Could not check orders against the rider sheets.')
  const printed = new Map([...latest].map(([riderId, sheet]) => [riderId, new Set(sheet.orders.map((o) => o.id))]))
  const live = date >= muToday()
  const eligible = (dayRows ?? []).filter((row) => !live || row.sales_type === 'refund' ||
    printed.get(row.rider_id)?.has(row.id) || canIncludeInLiveLoad(row, date),
  )
  const current = (live ? await checkedDispatchRows(db, eligible, date) : eligible) as unknown as (OpenRow & { status: string })[]
  const label = dayLabels(current)
  const nowBy = new Map<string, (IssuedOrder & { open: boolean })[]>()
  for (const r of current) {
    const list = nowBy.get(r.rider_id) ?? []
    list.push({ id: r.id, code: r.order_code, customer: r.customer_name, product: (r.products ?? '').trim(), qty: Number(r.qty ?? 1), amount: Number(r.amount ?? 0), locality: r.locality, address: verifiedAddress(r)?.detail ?? null, open: r.status === 'pending' || r.status === 'assigned' })
    nowBy.set(r.rider_id, list)
  }
  const verifiedAtById = new Map(current.map((r) => [r.id, verifiedAddress(r)?.verified_at]))
  const riderName = new Map(current.map((r) => [r.rider_id, nameOf(r.riders)]))
  const contractorName = new Map(current.map((r) => [r.rider_id, nameOf(r.contractors)]))
  const { data: riders } = await db.from('riders').select('id, name, contractors(name)').in('id', [...latest.keys()])
  for (const r of riders ?? []) {
    if (!riderName.get(r.id as string)) riderName.set(r.id as string, r.name as string)
    if (!contractorName.get(r.id as string)) contractorName.set(r.id as string, nameOf(r.contractors as OpenRow['contractors']))
  }
  const show = (o: IssuedOrder): IssuedOrder => ({ ...o, product: o.printedLabel || label(o.product) || o.product })

  const diffs: RiderChanges[] = []
  const goneIds = new Set<string>()
  for (const [riderId, base] of latest) {
    const now = nowBy.get(riderId) ?? []
    const baseById = new Map(base.orders.map((o) => [o.id, o]))
    const nowById = new Map(now.map((o) => [o.id, o]))
    const added = now.filter((o) => !baseById.has(o.id))
    const gone = base.orders.filter((o) => !nowById.has(o.id))
    // Qty / product corrected on an order that is still open (a delivered order may legitimately differ: swaps, price taken).
    const changed = now.filter((o) => o.open && baseById.has(o.id)).map((o) => ({ before: baseById.get(o.id)!, after: o })).filter(({ before, after }) => before.qty !== after.qty || before.product !== after.product)
    const addresses = now.filter((o) => o.open && baseById.has(o.id)).flatMap((after) => {
      const before = baseById.get(after.id)!
      const verifiedAt = verifiedAtById.get(after.id)
      const detailChanged = before.address !== undefined ? before.address !== after.address : Boolean(after.address && verifiedAt && Date.parse(verifiedAt) > Date.parse(base.issued_at))
      return detailChanged || (before.locality != null && before.locality !== after.locality) ? [{ before: show(before), after: show(after) }] : []
    })
    gone.forEach((g) => goneIds.add(g.id))
    diffs.push({ riderId, rider: riderName.get(riderId) ?? 'Rider', contractor: contractorName.get(riderId) ?? '', issuedAt: base.issued_at, issueNo: base.issue_no, added: added.map(show), removed: gone.map((g) => ({ ...show(g), reason: '' })), changed: changed.map(({ before, after }) => ({ before: show(before), after: show(after) })), addresses, net: [] })
  }

  // Why did an order leave a rider's sheet? "Postponed" is the rider's own result and is not reported.
  const reasonOf = new Map<string, string | null>()
  if (goneIds.size) {
    const { data: moved } = await db.from('deliveries').select('id, status, active_date, rider_id, no_stock, riders(name)').in('id', [...goneIds])
    for (const m of moved ?? []) {
      const name = nameOf(m.riders as OpenRow['riders'])
      reasonOf.set(m.id as string,
        m.status === 'cancelled' ? 'cancelled' : m.no_stock ? 'no stock' :
        m.active_date !== date ? null : m.rider_id ? `moved to ${name || 'another rider'}` : 'taken off the round')
    }
  }

  const out: RiderChanges[] = []
  for (const d of diffs) {
    d.removed = d.removed.filter((g) => reasonOf.get(g.id) !== null).map((g) => ({ ...g, reason: reasonOf.get(g.id) ?? 'taken off the round' }))
    const net = new Map<string, number>()
    const bump = (p: string, n: number) => net.set(p, (net.get(p) ?? 0) + n)
    d.added.forEach((o) => bump(o.product, o.qty))
    d.removed.forEach((o) => bump(o.product, -o.qty))
    d.changed.forEach(({ before, after }) => { bump(before.product, -before.qty); bump(after.product, after.qty) })
    d.net = [...net.entries()].filter(([, n]) => n !== 0).map(([product, delta]) => ({ product, delta })).sort((a, b) => a.product.localeCompare(b.product))
    if (d.added.length || d.removed.length || d.changed.length || d.addresses.length) out.push(d)
  }
  const snapshotRows = current.filter((row) => (row.status === 'pending' || row.status === 'assigned') && (!contractorId || row.contractor_id === contractorId))
  return { changes: out.sort((a, b) => a.rider.localeCompare(b.rider)), snapshotRows }
}
