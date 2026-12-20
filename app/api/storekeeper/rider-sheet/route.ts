import { NextResponse } from 'next/server'
import * as XLSX from 'xlsx'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { compareRte } from '@/lib/allocation/rte'
import { dayLabels } from '@/lib/list-labels'
import { buildRiderSheetPdf } from '@/lib/rider-sheet-pdf'
import { checkedDispatchRows } from '@/lib/dispatch-address'
import { recordSheetIssues } from '@/lib/rider-sheet-changes'
import { verifiedAddress, type DeliveryAddressFields } from '@/lib/delivery-address'
import { loadRiderCarryover } from '@/lib/stock-carryover-data'
import { returnMergeKey } from '@/lib/returns-merge'
import { loadRouteOrders, stopRanker, withLateStops } from '@/lib/route-order'
import { canDispatchOrder, ROUND_ASSIGNABLE_STATUSES, ROUND_DISPATCH_FIELDS } from '@/lib/stock/live-opening-rows'
import { fetchAll } from '@/lib/supabase/fetch-all'

const HEADERS = ['Customer Name', 'Contact #1', 'Contact #2', 'Region', 'Qty', 'Products', 'Amt', 'Payment Method', 'SalesType', 'Notes', 'MEDIUM', 'Rider', 'Address / landmark'] as const
const SALES_LABEL: Record<string, string> = { sale: 'SALES', exchange: 'EXCHANGE', trade_in: 'TRADE IN', drop_off: 'DROP OFF', refund: 'REFUND' }

/**
 * The riders' sheet for one day, in the owner's AD-list columns: one tab per rider (in run order) plus an
 * "All" tab. `?contractor=<id>` limits it to that contractor's riders. Storekeeper / admin / manager only.
 */
export async function GET(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, approved').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role) || (!profile.approved && profile.role !== 'admin') || user.email?.toLowerCase() === 'ai-agent@akmez.system') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const url = new URL(request.url)
  const date = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date') ?? '') ? url.searchParams.get('date')! : muToday()
  const contractorId = url.searchParams.get('contractor')

  const data = await fetchAll((from, to) => {
    let query = db
      .from('deliveries')
      .select(`id, order_code, customer_name, contact_1, contact_2, locality, delivery_verified_addresses(detail, locality, verified_at), qty, products, list_product, amount, payment_method, return_product, notes, delivery_notes, medium, rte, rider_id, contractor_id, replacement_from_van, van_qty, delivery_date, rescheduled_to, stock_out, stock_out_at, riders(name), contractors(name), ${ROUND_DISPATCH_FIELDS}`)
      .eq('active_date', date)
      .in('status', ROUND_ASSIGNABLE_STATUSES)
      .not('rider_id', 'is', null)
      .not('no_stock', 'is', true)
    if (contractorId) query = query.eq('contractor_id', contractorId)
    return query.order('id').range(from, to)
  }).catch(() => null)
  if (!data) return NextResponse.json({ error: 'Could not load rider sheets.' }, { status: 500 })
  const rows = date < muToday() ? data : await checkedDispatchRows(db, data.filter(canDispatchOrder), date)

  type Row = Omit<NonNullable<typeof rows>[number], 'riders' | 'contractors' | 'delivery_verified_addresses'> & DeliveryAddressFields & { riders?: { name?: string } | null; contractors?: { name?: string } | null }
  // Per rider: client name A-Z (how the sheet is read and ticked), then RTE for the same name - the same order
  // the contractor's Results page opens in.
  // Run order (RTE) by default - the owner's routing system; name A-Z only on request.
  const sortMode = url.searchParams.get('sort') === 'name' ? 'name' : 'rte'
  const byName = (a: Row, b: Row) => (a.customer_name ?? '').localeCompare(b.customer_name ?? '', undefined, { sensitivity: 'base' })
  // A route checked and rearranged before printing (Route check) wins over the plain stop-code order.
  const rankOf = stopRanker(withLateStops(await loadRouteOrders(db, date), (rows ?? []) as Row[]))
  const byCheckedRoute = (a: Row, b: Row) => {
    const ra = rankOf(a.rider_id as string | null, a.locality)
    const rb = rankOf(b.rider_id as string | null, b.locality)
    return ra !== null && rb !== null ? ra - rb : 0
  }
  const sorted = ((rows ?? []) as Row[]).sort((a, b) =>
    (a.riders?.name ?? '').localeCompare(b.riders?.name ?? '') ||
    (sortMode === 'rte' ? byCheckedRoute(a, b) || compareRte(a.rte, b.rte) || byName(a, b) : byName(a, b) || compareRte(a.rte, b.rte)))

  // SAME CLIENT, SEVERAL ITEMS = ONE STOP (owner, 5 Nov): rows of one client (phone last 7 digits, else name) on
  // the same rider are kept together and each line is tagged "1/2", "2/2" so the rider knows it is one delivery.
  const clientKey = (d: Row) => { const ph = (d.contact_1 ?? '').replace(/\D/g, '').slice(-7); return `${d.riders?.name ?? ''}|${ph || (d.customer_name ?? '').trim().toLowerCase()}` }
  const groupSize = new Map<string, number>()
  for (const d of sorted) groupSize.set(clientKey(d), (groupSize.get(clientKey(d)) ?? 0) + 1)
  const firstIndex = new Map<string, number>()
  sorted.forEach((d, i) => { const k = clientKey(d); if (!firstIndex.has(k)) firstIndex.set(k, i) })
  sorted.sort((a, b) => (a.riders?.name ?? '').localeCompare(b.riders?.name ?? '') || (firstIndex.get(clientKey(a))! - firstIndex.get(clientKey(b))!))
  const seq = new Map<string, number>()
  const stopTag = (d: Row) => { const k = clientKey(d); const n = groupSize.get(k) ?? 1; if (n < 2) return ''; const i = (seq.get(k) ?? 0) + 1; seq.set(k, i); return `SAME ${i}/${n}` }
  const labelOf = dayLabels(sorted)
  // SAME RULE AS STOCK OUT / RETURNS: "on van" for this day can never exceed what the van really keeps for THIS
  // date's assignment (live van logic). A stale "from van" mark (a rider who returned everything, an order moved)
  // prints as a store issue instead of a unit that is already back on the shelf.
  const riderIdsOnSheet = [...new Set(sorted.map((d) => d.rider_id as string).filter(Boolean))]
  const keepBudget = new Map<string, number>()
  for (const r of await loadRiderCarryover(db, riderIdsOnSheet, date)) {
    if (r.targetDate !== date) continue
    for (const l of r.lines) keepBudget.set(`${r.riderId}|${l.key}`, l.keep)
  }
  const effVan = new Map<Row, number>()
  for (const d of sorted) {
    const k = `${d.rider_id}|${returnMergeKey(d.products)}`
    const q = Math.max(1, Number(d.qty) || 1)
    const marked = Math.min(q, Number((d as { van_qty?: number | null }).van_qty ?? (d.replacement_from_van ? q : 0)))
    const left = keepBudget.get(k) ?? 0
    const take = Math.max(0, Math.min(marked, left))
    keepBudget.set(k, left - take)
    effVan.set(d, take)
  }
  // The rider's stock for the day: units per product, split into what he already carries (kept on the van) and
  // what the store hands him this morning.
  const stockOf = (list: Row[]) => {
    const m = new Map<string, { units: number; van: number }>()
    for (const d of list) { const k = labelOf(d.products); const q = Number(d.qty ?? 1); const s = m.get(k) ?? { units: 0, van: 0 }; s.units += q; s.van += effVan.get(d) ?? 0; m.set(k, s) }
    return [...m.entries()].sort((a, b) => b[1].units - a[1].units || a[0].localeCompare(b[0])).map(([product, s]) => ({ product, units: s.units, van: s.van, store: s.units - s.van }))
  }
  // Office audit trail written into the notes by corrections ("Qty corrected 4 Nov...", "Never loaded on 3 Nov...",
  // "SHORTAGE...") is for the back office: it must not print on the rider's paper. Client notes stay.
  const INTERNAL_NOTE = /^(Qty corrected|Amount corrected|Payment corrected|Never loaded|Not loaded|Booked today after loading|Loaded 3 Nov|Unit sold from|SHORTAGE|Stale|Duplicate:|Duplicate of|Postponed by|Back on|Delivered 3 Nov|Delivery date corrected|DISCREPANCY|CHANGED BY|ITEM CHANGED|Region on sheet|Not on the AD list|Rider sheet|AD list|Grinding Head .* sold out|Unreachable|No result reported|Re-routed|Colours?:|Colour options|Qty = sets|Client wants|CMS unit returned|Unit returned to store|returned with the|Munsah absent|Goods handed|Store issued|LOCALITY|AMBIGUOUS|DELIVERY LOCALITY|AREA QUESTION|EARLIER ADS)/i
  // Office-trail phrases can sit anywhere in a note segment (they often start with a rider's name:
  // "MUNSAH not working on 2026-11-06 - released by Agent 001 ..."). The rider's paper carries ONLY what helps the
  // delivery: client instructions, address details, the trade-in line.
  const SYSTEM_PHRASE = /not working on \d{4}|released by|re-routed|hand back|handed from|owner confirmed|owner rule|owner,|corrected by owner|Confirm price with client|back to stock|kept on van|received back|reschedule mirror|AD NEW|auto-?validated/i
  const clientNotes = (t: string | null | undefined) => (t ?? '').split(' | ').map((x) => x.trim()).filter((x) => x && !INTERNAL_NOTE.test(x) && !SYSTEM_PHRASE.test(x)).join(' | ')
  const toLine = (d: Row) => {
    const type = SALES_LABEL[d.sales_type ?? 'sale'] ?? (d.sales_type ?? 'SALES').toUpperCase()
    // The marker goes in Notes (wide column); the name column is clipped at 26 characters on the PDF.
    const notes = [stopTag(d) || null, d.return_product && type !== 'SALES' ? `IN : ${d.return_product}` : null, clientNotes(d.notes), clientNotes(d.delivery_notes)].filter(Boolean).join(' | ')
    // The PDF font has no emoji: strip symbols from names (a name that is only emoji prints as the phone number).
    const cleanName = (d.customer_name ?? '').replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '').replace(/\s+/g, ' ').trim() || `Client ${d.contact_1 ?? ''}`.trim()
    return [cleanName, d.contact_1 ?? '', d.contact_2 ?? '', d.locality ?? '', Number(d.qty ?? 1), labelOf(d.products), Number(d.amount ?? 0), d.payment_method ?? '', type, notes, d.medium ?? '', (d.riders?.name ?? '').toUpperCase(), verifiedAddress(d)?.detail ?? '']
  }

  // Every print / download is remembered per rider: this is the baseline the "changes since printed" list compares to.
  const remember = async () => { try { await recordSheetIssues(db, date, sorted, user.id, 'full') } catch (e) { console.error('[rider-sheet] could not record issue', e) } }

  const who = contractorId ? (sorted[0]?.contractors?.name ?? 'contractor') : 'all'
  const fileBase = `riders-${who.replace(/[^a-z0-9]+/gi, '-')}-${date}`

  // PDF: A4 landscape, one rider per page (continues onto extra pages if long), the rider's name, date, order
  // count and amount in the header, so each sheet can be printed and handed over as is.
  if (url.searchParams.get('format') === 'pdf') {
    const pdf = await buildRiderSheetPdf({ date, day: new Date(`${date}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), rows: sorted.map((d) => ({ line: toLine(d).map((v) => (typeof v === 'number' ? v.toLocaleString('en-US') : String(v))), address: verifiedAddress(d)?.detail, rider: d.riders?.name ?? 'Unknown', contractor: d.contractors?.name ?? '', qty: Number(d.qty ?? 1), amount: Number(d.amount ?? 0), product: labelOf(d.products), fromVan: !!d.replacement_from_van, vanQty: effVan.get(d) ?? 0 })) })
    await remember()
    return new NextResponse(new Uint8Array(pdf), {
      headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${fileBase}.pdf"`, 'Cache-Control': 'no-store' },
    })
  }

  const wb = XLSX.utils.book_new()
  const addSheet = (name: string, list: Row[]) => {
    const stock = stockOf(list)
    const ws = XLSX.utils.aoa_to_sheet([
      [...HEADERS],
      ...list.map(toLine),
      [],
      [`STOCK ${date}`, '', '', '', 'Units', 'Product', '', '', 'On van', 'Store'],
      ...stock.map((s) => ['', '', '', '', s.units, s.product, '', '', s.van || '', s.store || '']),
    ])
    ws['!cols'] = [24, 12, 12, 20, 5, 34, 8, 14, 10, 50, 8, 12, 44].map((wch) => ({ wch }))
    ws['!autofilter'] = { ref: `A1:M${list.length + 1}` }
    XLSX.utils.book_append_sheet(wb, ws, name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet')
  }
  addSheet('All', sorted)
  for (const rider of [...new Set(sorted.map((d) => d.riders?.name ?? 'Unknown'))]) addSheet(rider, sorted.filter((d) => (d.riders?.name ?? 'Unknown') === rider))

  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
  await remember()
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${fileBase}.xlsx"`,
      'Cache-Control': 'no-store',
    },
  })
}
