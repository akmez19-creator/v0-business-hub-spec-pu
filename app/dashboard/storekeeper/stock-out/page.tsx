import { earlierCheckCounts, loadEarlierOrders } from '@/lib/stock/earlier-orders'
import { EarlierOrderChecks } from '@/components/storekeeper/earlier-order-checks'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { nextWorkingDay } from '@/lib/orders/quick-order'
import { planningDay } from '@/lib/planning-day'
import { assignPoolLikeLastRound } from '@/lib/pool-assign'
import { redirect } from 'next/navigation'
import { muToday, pickActiveDate } from '@/lib/business-date'
import { withPrintedSheets } from '@/lib/stock/opening-stock'
import { ROUND_CALL_FIELDS } from '@/lib/confirmation-calls'
import { canPlanRoundStock, isCallExcludedFromRound, liveOpeningRows, rolledNoStockFor } from '@/lib/stock/live-opening-rows'
import { fetchAll } from '@/lib/supabase/fetch-all'
import { stockPhotoLookup } from '@/lib/stock/product-photo'
import { RoundCallSummary } from '@/components/storekeeper/round-call-summary'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { StockDispatchContent } from '@/components/storekeeper/stock-dispatch-content'
import { needsReissue, hasStaleStockOut } from '@/lib/reschedule-stock'
import { LOADED_STATUSES } from '@/lib/stock-outgoing'
import { OpeningStockMatrix } from '@/components/stock/opening-stock-matrix'
import { CancelNoStockOrders, type NoStockOrder } from '@/components/storekeeper/cancel-no-stock-orders'
import { returnMergeKey } from '@/lib/returns-merge'
import { AI_AGENT_EMAIL } from '@/lib/inbox-ai-agent/contract'
import { dayLabels } from '@/lib/list-labels'
import { RiderSheetDownload } from '@/components/storekeeper/rider-sheet-download'
import { applyVanKeepsToLoad, releaseOffDutyRiders, rerouteOffRoutePostponed } from '@/lib/stock-auto-keep'

// Force dynamic rendering - no caching - v5 unified header
export const dynamic = 'force-dynamic'
export const revalidate = 0

interface PageProps {
  searchParams: Promise<{ date?: string }>
}

export default async function StockOutPage({ searchParams }: PageProps) {
  const supabase = await createClient()
  const { data: { user: authUser } } = await supabase.auth.getUser()
  if (!authUser) redirect('/auth/login')

  const adminDb = createAdminClient()
  
  // Get profile with role
  const { data: profile } = await adminDb
    .from('profiles')
    .select('*')
    .eq('id', authUser.id)
    .single()

  // Allow admin, manager, and storekeeper roles
  const allowedRoles = ['admin', 'manager', 'storekeeper']
  if (!profile || !allowedRoles.includes(profile.role || '')) {
    redirect('/dashboard')
  }

  const params = await searchParams
  const today = muToday()

  // Every day that actually HAS a round, so the chevrons can skip straight over
  // off-days instead of landing the storekeeper on an empty screen.
  const { data: dateRows, error: dateRowsError } = await adminDb
    .from('deliveries')
    .select('active_date')
    .in('status', LOADED_STATUSES as unknown as string[])
    .or('sales_type.is.null,sales_type.neq.refund')

  // A failed read must never render as "no work". Without this the page would
  // fall back to today and quietly claim an empty round.
  if (dateRowsError) throw new Error(`Could not load working days: ${dateRowsError.message}`)

  const availableDates = Array.from(
    new Set((dateRows || []).map(r => r.active_date as string).filter(Boolean)),
  ).sort()

  // Prefer today, else the most recent working day on or before today. Never a
  // plain `|| today`: on an off-day that stranded him on an empty screen even
  // though yesterday's round still had unticked rows.
  // After today's round has left, open on the next working day (the day to plan); arrows still reach today.
  const { planDay } = await planningDay(adminDb)
  if (planDay !== today && !availableDates.includes(planDay)) availableDates.push(planDay)
  availableDates.sort()
  const selectedDate = params.date || (planDay !== today ? planDay : pickActiveDate(availableDates, today))

  // Owner's rule applied automatically: riders loading on this day keep what they already carry; the orders
  // covered by kept units are stamped from_van first, so the dispatch list below issues only the gap.
  await releaseOffDutyRiders(adminDb, selectedDate)
  // Empty slots of the day are pre-filled the same way as the last round (rider who covered the locality).
  await assignPoolLikeLastRound(adminDb, selectedDate, profile.id)
  await rerouteOffRoutePostponed(adminDb, selectedDate, profile.id)
  const { data: loadingRiders } = await adminDb.from('deliveries').select('rider_id').eq('active_date', selectedDate).in('status', ['pending', 'assigned']).not('rider_id', 'is', null)
  await applyVanKeepsToLoad(adminDb, [...new Set((loadingRiders ?? []).map((r) => r.rider_id as string))], selectedDate, profile.id, selectedDate >= today)

  // Run all queries in parallel for faster loading
  // SAFETY NET (owner, 5 Nov): "no stock" means NO client on any rider's list for that product - only the store-side
  // line remains. Any open order of this day still flagged no_stock (flagged elsewhere, e.g. by an agent) is rolled
  // to the next working day here, exactly like the Opening Stock button does.
  if (!(await phoneContext())) {
    // A FLAG FROM AN EARLIER DAY IS NOT A DECISION FOR THIS DAY (owner, 10 Nov: Aluminium Tape "still in stock" yet
    // pushed to Thursday). The no-stock button rolls an order to the next day but leaves it flagged, so this safety net
    // pushed it one more day EVERY time Stock Out was opened on its new day - 50 orders, some flagged since 4 Nov, and
    // even two days ahead when someone only browsed a future day. Now:
    //  - a CARRIED flag (set before the order landed on this day) whose product is being issued to other clients that
    //    day is stale: the flag is cleared and the order stays on the day, so the storekeeper decides ONCE for the
    //    whole product (tick, or No stock which rolls them all) - "no stock = no client for that product";
    //  - anything else still flagged is rolled as before, but only on the day being prepared, never while browsing ahead.
    const { data: flaggedRows, error: flaggedError } = await adminDb.from('deliveries').select(`id, rider_id, products, no_stock_at, reschedule_reason, ${ROUND_CALL_FIELDS}`).eq('active_date', selectedDate).eq('no_stock', true).in('status', ['pending', 'assigned'])
    if (flaggedError) throw new Error('Could not check call status for stock shortages.')
    const flagged = selectedDate >= today ? (flaggedRows ?? []).filter((row) => !isCallExcludedFromRound(row)) : flaggedRows ?? []
    const keyOf = (v: unknown) => String(v ?? '').trim().toLowerCase()
    const { data: issuing, error: issuingError } = flagged.length
      ? await adminDb.from('deliveries').select(`products, status, sales_type, no_stock, ${ROUND_CALL_FIELDS}`).eq('active_date', selectedDate).not('no_stock', 'is', true).in('status', ['pending', 'assigned']).in('products', [...new Set(flagged.map((r) => r.products as string))])
      : { data: [], error: null }
    if (issuingError) throw new Error('Could not check current stock issues.')
    const issued = new Set((issuing ?? []).filter((row) => selectedDate < today || canPlanRoundStock(row)).map((r) => keyOf(r.products)))
    const carried = (r: { no_stock_at: string | null; reschedule_at: string | null; reschedule_reason: string | null }) => {
      const m = /^Not loaded on (\d{4}-\d{2}-\d{2})/.exec(r.reschedule_reason ?? '')
      return !!m && m[1] < selectedDate && (!r.no_stock_at || !r.reschedule_at || r.no_stock_at <= r.reschedule_at)
    }
    const stale = (flagged ?? []).filter((r) => carried(r) && issued.has(keyOf(r.products)))
    if (stale.length) {
      const nowIso = new Date().toISOString()
      await adminDb.from('deliveries').update({ no_stock: false, no_stock_at: null, no_stock_by: null, status_updated_at: nowIso, updated_at: nowIso }).in('id', stale.map((r) => r.id as string))
    }
    const staleIds = new Set(stale.map((r) => r.id as string))
    const stray = selectedDate <= planDay ? (flagged ?? []).filter((r) => !staleIds.has(r.id as string)) : []
    if (stray?.length) {
      const { data: st } = await adminDb.from('extension_settings').select('holidays').eq('id', 1).single()
      const nextDay = nextWorkingDay(selectedDate, Array.isArray(st?.holidays) ? st!.holidays : [])
      const reason = `Not loaded on ${selectedDate} (no stock at store)`
      const nowIso = new Date().toISOString()
      await adminDb.from('deliveries').update({ rescheduled_to: nextDay, reschedule_reason: reason, reschedule_at: nowIso, reschedule_validated_at: nowIso, stock_out: false, stock_out_at: null, replacement_from_van: false, reschedule_stock_mode: null, status_updated_at: nowIso, updated_at: nowIso }).in('id', stray.map((r) => r.id))
    }
  }
  // Rows this day's "no stock" rolled to the next working day: they left the riders' lists, but the product must
  // stay on the store's Opening Stock flagged NO STOCK (owner, 5 Nov) - otherwise the flag looked unsaved.
  const noStockRolled = await fetchAll((from, to) => adminDb
    .from('deliveries')
    .select(`id, order_code, rider_id, delivery_date, active_date, rescheduled_to, reschedule_stock_mode, contractor_id, product_id, products, list_product, qty, status, stock_out, stock_out_at, updated_at, sales_type, replacement_from_van, van_qty, no_stock, customer_name, locality, delivery_verified_addresses(detail, locality, verified_at), address_pin_recheck, notes, delivery_notes, riders(name), ${ROUND_CALL_FIELDS}`)
    .eq('no_stock', true)
    .like('reschedule_reason', rolledNoStockFor(selectedDate))
    .or('sales_type.is.null,sales_type.neq.refund')
    .in('status', ['pending', 'assigned']).order('id').range(from, to))
  const [deliveries, contractorsResult, sessionsResult, products] = await Promise.all([
    // Fetch all deliveries for selected date (assigned or not) to show opening stock
    fetchAll((from, to) => adminDb
      .from('deliveries')
      .select(`id, order_code, rider_id, delivery_date, active_date, rescheduled_to, reschedule_stock_mode, contractor_id, product_id, products, list_product, qty, status, stock_out, stock_out_at, updated_at, sales_type, replacement_from_van, van_qty, no_stock, customer_name, locality, delivery_verified_addresses(detail, locality, verified_at), address_pin_recheck, notes, delivery_notes, riders(name), ${ROUND_CALL_FIELDS}`)
      // Due-day basis: this screen decides what physically goes ONTO the van
      // today, so a re-attempt scheduled for today has to be issued today.
      // Keying on `delivery_date` meant 35 rescheduled open orders were never
      // put back on a van at all.
      .eq('active_date', selectedDate)
      // NOT pending/assigned only. Once a round is delivered every row moves to
      // delivered/nwd/cms, so that filter made the finished work disappear: on
      // 24 Aug it showed 1 row out of 315 with 264 already ticked out. The ticks
      // were saved all along - the page simply could not see the rows any more,
      // which reads exactly like "it did not save".
      //
      // `cms`/`nwd` also catch RE-ATTEMPTS, whose status still records the
      // attempt that failed - a reschedule cannot clear it without erasing the
      // original day's returns. Narrowed to genuine re-issues just below; an
      // ordinary `cms` row that was never rescheduled must NOT appear.
      .in('status', LOADED_STATUSES as unknown as string[])
      // Refunds are EXCLUDED: the goods come BACK from the client, so there is
      // nothing to hand out. Written as an OR, not .neq(): in SQL
      // `NULL <> 'refund'` is NULL, so a plain neq would silently drop every
      // row with no sales type instead of keeping it.
      .or('sales_type.is.null,sales_type.neq.refund')
      .order('contractor_id').order('id').range(from, to)),
    // Fetch contractors with photos
    adminDb
      .from('contractors')
      .select('id, name, photo_url')
      .order('name'),
    // Fetch existing dispatch sessions for this date
    adminDb
      .from('stock_dispatch_sessions')
      .select(`
        id,
        contractor_id,
        dispatch_date,
        dispatched_by,
        total_items,
        total_products,
        status,
        created_at
      `)
      .eq('dispatch_date', selectedDate)
      .eq('status', 'dispatched'),
    // Check the entire catalogue so a same-name item beyond the first page isn't missed.
    fetchAll((from, to) => adminDb.from('products')
      .select('id, name, image_url, sold_out').order('id').range(from, to)).catch(() => [])
  ])

  const liveDate = selectedDate >= today ? selectedDate : undefined
  const issueRows = liveDate ? deliveries.filter((row) => row.status === 'delivered' || canPlanRoundStock(row)) : deliveries
  const dueIds = new Set(deliveries.map((row) => row.id))
  const priorShortages = liveDate ? [] : (noStockRolled ?? []).filter((row) => !dueIds.has(row.id))
  const contractors = contractorsResult.data
  const sessions = sessionsResult.data || []

  // One name per product for the day, as on the AD list (Load, dispatch and rider sheets all agree).
  const labelOf = dayLabels((deliveries || []) as { products?: string | null; list_product?: string | null }[])

  const photoFor = stockPhotoLookup(products)
  const soldOutSet = new Set(products.filter((p) => (p as unknown as { sold_out?: boolean }).sold_out).map((p) => p.name))

  // Build contractor name map
  const contractorMap = new Map((contractors || []).map(c => [c.id, c.name]))

  // Map deliveries with contractor names and product images
  const deliveryList = [...issueRows, ...priorShortages]
    // Keep ordinary open work, ALREADY-DELIVERED rows from this round, plus
    // rescheduled orders that genuinely need handing out again.
    //
    // `delivered` belongs here: those are the rows he already ticked out. Drop
    // them and a finished round renders almost empty, which is what made saved
    // work look lost. `needsReissue()` still excludes `from_van` rows - the
    // rider kept those overnight, so issuing one would push a SECOND unit out
    // of the store for a single sale.
    .filter(d =>
      d.status === 'pending' ||
      d.status === 'assigned' ||
      d.status === 'delivered' ||
      needsReissue(d)
    )
    // KEPT ON THE VAN at settlement (owner's rule): the unit is already in the rider's hands, so it is not
    // issued again - it only appears in the load matrix as "van". Without this the store hands out a second unit.
    .filter(d => !(d.replacement_from_van && d.status !== 'delivered'))
    .map(d => ({
      id: d.id,
      delivery_date: d.delivery_date,
      contractor_id: d.contractor_id || '',
      contractor_name: d.contractor_id ? (contractorMap.get(d.contractor_id) || 'Unknown') : 'Unassigned',
      product_id: d.product_id,
      products: labelOf(d.products) || 'Unknown Product',
      product_image: photoFor(d.products, d.product_id, d.qty),
      sold_out: soldOutSet.has(d.products || ''),
      // Units the STORE hands out = order qty minus the units already on his van (partial keeps: van_qty < qty).
      qty: Math.max(0, (Number(d.qty) || 1) - Math.min(Number(d.qty) || 1, Number((d as unknown as { van_qty?: number | null }).van_qty ?? 0))),
      status: d.status || 'pending',
      // A STALE FLAG IS NOT AN ISSUE. `stock_out` is one undated boolean, so a
      // re-attempt carries the `true` from the van load that has since come
      // back - Nawfal's pen reads `stock_out = true` with a `stock_out_at` of
      // 23 Aug against a due date of 26 Aug. Left as-is it would show today's
      // re-issue as already handed over and it would never be loaded.
      stock_out: hasStaleStockOut(d, selectedDate) ? false : (d.stock_out ?? false),
      stock_out_at: (d as unknown as { stock_out_at?: string | null }).stock_out_at ?? null,
      updated_at: (d as unknown as { updated_at?: string | null }).updated_at ?? null,
      no_stock: !!(d as unknown as { no_stock?: boolean | null }).no_stock,
      customer_name: (d as unknown as { customer_name?: string | null }).customer_name ?? null,
    locality: d.locality,
    delivery_verified_addresses: d.delivery_verified_addresses,
    address_pin_recheck: d.address_pin_recheck,
      notes: [(d as unknown as { notes?: string | null }).notes, (d as unknown as { delivery_notes?: string | null }).delivery_notes].filter(Boolean).join(' | ') || null,
    }))

  // LOAD + STOCK OUT = one screen. The matrix (products x riders, list names) shows the day's load with the
  // units each rider already KEEPS on his van; the dispatch list below issues only the difference.
  const liveMatrixRows = liveOpeningRows(deliveries, noStockRolled ?? [], liveDate)
  // A day that is over shows the sheets as they were printed, not the orders as they stand today.
  const { rows: matrixRows, printedAt: matrixPrintedAt } = await withPrintedSheets(adminDb, selectedDate, today, liveMatrixRows)
  const shortagesByProduct = new Map<string, NoStockOrder[]>()
  if (liveDate && !matrixPrintedAt && profile.email !== AI_AGENT_EMAIL && (profile.role === 'admin' || profile.approved === true)) {
    const seen = new Set<string>()
    for (const order of [...deliveries, ...(noStockRolled ?? [])]) {
      if (!order.no_stock || !['pending', 'assigned'].includes(order.status) || isCallExcludedFromRound(order) || seen.has(order.id)) continue
      seen.add(order.id)
      const key = returnMergeKey(order.products ?? '')
      const rider = (Array.isArray(order.riders) ? order.riders[0] : order.riders) as { name?: string } | null
      const group = shortagesByProduct.get(key) ?? []
      group.push({
        id: order.id,
        customer: order.customer_name || 'Unnamed customer',
        code: order.order_code,
        locality: order.locality,
        rider: rider?.name ?? null,
        date: order.active_date,
        qty: Math.max(1, Number(order.qty) || 1),
        updatedAt: order.updated_at,
      })
      shortagesByProduct.set(key, group)
    }
  }

  const batchIds = [...new Set(deliveryList.map(row => row.contractor_id).filter(Boolean))]
  const checks = await loadEarlierOrders(adminDb, selectedDate, batchIds)
  const canOpen = authUser.email?.toLowerCase() !== AI_AGENT_EMAIL && (profile.role === 'admin' || profile.approved === true)

  return (
    <div className="max-w-4xl mx-auto px-3 space-y-4">
      {selectedDate >= today && <RoundCallSummary db={adminDb} date={selectedDate} showExceptions={authUser.email?.toLowerCase() !== AI_AGENT_EMAIL && (profile.role === 'admin' || profile.approved === true)} canReview={profile.role === 'admin' || (profile.role === 'manager' && profile.approved === true)} />}
      <RiderSheetDownload date={selectedDate} contractors={(contractors || []).map((c) => ({ id: c.id, name: c.name }))} />
      {/* The product x rider grid is a reference, not the work: folded by default so Opening Stock and the per-rider
          removal come first (owner, 5 Nov). */}
      <details className="rounded-2xl border border-border bg-card px-3 py-2">
        <summary className="cursor-pointer text-sm font-semibold">Load grid - units per rider (tap to open)</summary>
        <div className="mt-2">
          {shortagesByProduct.size > 0 && <p className="mb-2 text-xs text-muted-foreground">Tap a <strong>no stock</strong> count to review and cancel individual orders.</p>}
          <OpeningStockMatrix
            date={selectedDate}
            rows={matrixRows}
            basePath="/dashboard/storekeeper/stock-out"
            compact
            printedAt={matrixPrintedAt}
            noStockAction={(key, label, count) => {
              const orders = shortagesByProduct.get(key)
              return orders ? <CancelNoStockOrders label={label} count={count} date={selectedDate} orders={orders} /> : null
            }}
          />
        </div>
      </details>
      <StockDispatchContent
        openPreviousByContractor={earlierCheckCounts(checks)}
        earlierChecks={<EarlierOrderChecks checks={checks} names={contractorMap} today={today} canOpen={canOpen} canDispatch={profile.role !== 'storekeeper'} />}
        userId={profile.id}
        today={today}
        selectedDate={selectedDate}
        availableDates={availableDates}
        deliveries={deliveryList}
        contractors={contractors || []}
        sessions={sessions}
      />
    </div>
  )
}
