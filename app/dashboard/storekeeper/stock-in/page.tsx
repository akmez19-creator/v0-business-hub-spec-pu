import { planningDay } from '@/lib/planning-day'
import { VanDayLedger } from '@/components/storekeeper/van-day-ledger'
import { DayReconciliation } from '@/components/stock/day-reconciliation'
import { ReturnPhotos } from '@/components/stock/return-photos'
import { ReturnPhotosBoard } from '@/components/stock/return-photos-board'
import { CloseDayButton } from '@/components/stock/close-day-button'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import { ReturnsPage } from '@/components/storekeeper/returns-page'
import { incomingToStore } from '@/lib/stock-direction'
import { staysOnVan } from '@/lib/reschedule-stock'
import { pickActiveDate, muToday } from '@/lib/business-date'
import { CarryoverPanel } from '@/components/stock/carryover-panel'
import { VanQueue } from '@/components/stock/van-queue'
import Link from 'next/link'
import { ChevronRight, ClipboardEdit } from 'lucide-react'
import { loadRiderCarryover } from '@/lib/stock-carryover-data'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export default async function StockInPage({ searchParams }: { searchParams: Promise<{ date?: string; contractor?: string; day?: string; photos?: string; photosUntil?: string }> }) {
  const params = await searchParams
  const supabase = await createClient()
  const adminDb = createAdminClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

  const { data: profile } = await adminDb.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || (profile.role !== 'storekeeper' && profile.role !== 'admin')) redirect('/dashboard')

  // Get ALL return deliveries:
  // 1. CMS status deliveries (full returns)
  // `customer_name` and `replacement_from_van` are REQUIRED here. Supabase
  // silently omits a column that was not asked for, so the flag would read
  // `undefined` and the van deduction would never fire - no error, green build.
  const RETURN_COLS =
    // `rescheduled_to` is selected for DISPLAY only. The queries below stay on
    // `delivery_date` on purpose: returns are found by the day the goods
    // physically came back, and `incomingToStore()` needs status='cms' on that
    // original day. Switching these to `active_date` would make a rescheduled
    // order's returns disappear from the day they are actually sitting on the
    // shelf.
    'id, products, qty, delivery_date, rescheduled_to, reschedule_stock_mode, stock_verified, stock_verified_at, rider_id, contractor_id, status, return_product, sales_type, customer_name, replacement_from_van, van_confirmed_by'

  const { data: cmsStatusDeliveries } = await adminDb
    .from('deliveries')
    .select(RETURN_COLS)
    .eq('status', 'cms')
    .order('delivery_date', { ascending: false })

  // 2. Deliveries with sales_type in (exchange, trade_in, refund) that have return_product
  //
  // Deliberately NOT status-filtered: a follow-up the rider has not attempted
  // yet must still be visible, so the storekeeper can see it is coming rather
  // than have it appear out of nowhere tomorrow. `incomingToStore()` decides
  // whether it counts as physically back.
  const { data: returnTypeDeliveries } = await adminDb
    .from('deliveries')
    .select(RETURN_COLS)
    .in('sales_type', ['exchange', 'trade_in', 'refund'])
    .not('return_product', 'is', null)
    .order('delivery_date', { ascending: false })

  // Merge and dedupe
  const allReturns = [...(cmsStatusDeliveries || []), ...(returnTypeDeliveries || [])]
  const seenIds = new Set<string>()
  const cmsDeliveries = allReturns.filter(d => {
    if (seenIds.has(d.id)) return false
    seenIds.add(d.id)
    return true
  })

  // Get return_collections (submitted by contractors/riders)
  const { data: returnCollections } = await adminDb
    .from('return_collections')
    .select('id, rider_id, product_name, qty, collection_date, verified, verified_at, condition, notes')
    .order('collection_date', { ascending: false })

  // Get riders and contractors
  const { data: riders } = await adminDb.from('riders').select('id, name, contractor_id')
  const { data: contractors } = await adminDb.from('contractors').select('id, name')

  const riderMap = new Map((riders || []).map(r => [r.id, r.name]))
  const riderToContractor = new Map((riders || []).map(r => [r.id, r.contractor_id]))
  const contractorMap = new Map((contractors || []).map(c => [c.id, c.name]))

  // Get unique dates from both deliveries and return_collections
  const deliveryDates = (cmsDeliveries || []).map(d => d.delivery_date)
  const returnDates = (returnCollections || []).map(r => r.collection_date)
  // History = THIS MONTH, every day up to today (owner, 4 Nov: "monthly, starting this month"), so the storekeeper
  // can open any past day of the month - even one with nothing left to tick - and see what came back. Trial data
  // from before the month (Aug-Oct) no longer appears in the picker.
  const todayStr = muToday()
  const monthStart = `${todayStr.slice(0, 8)}01`
  const monthDays: string[] = []
  for (let d = new Date(`${monthStart}T00:00:00Z`); d.toISOString().slice(0, 10) <= todayStr; d.setUTCDate(d.getUTCDate() + 1)) monthDays.push(d.toISOString().slice(0, 10))
  const dates = [...new Set([...deliveryDates, ...returnDates, ...monthDays])].filter((d) => d && d >= monthStart && d <= todayStr).sort().reverse()

  // NOT `dates[0]`. A date can exist with nothing countable on it: every 26 Aug
  // return row is still `assigned`, so `incomingToStore()` returns null for all
  // of them and the screen would open on a day showing zero rows to tick while
  // 120 real returns wait on 24 Aug. Open on the newest day that HAS work.
  const dateHasWork = (date: string) =>
    (cmsDeliveries || []).some(d => d.delivery_date === date && !d.stock_verified && incomingToStore(d)) ||
    (returnCollections || []).some(r => r.collection_date === date && !r.verified)

  const selectedDate = pickActiveDate(dates, dateHasWork, params.date)
  // Day reconciliation by value (owner, 9 Nov): this contractor's riders and the round being closed (the last
  // worked day before the planning day) unless the storekeeper picked a day in the ledger.
  const adminDbRidersOf = async (contractorId: string) => ((await adminDb.from('riders').select('id').eq('contractor_id', contractorId)).data ?? []).map((r) => r.id as string)

  // Helper to build contractor data from both deliveries and return_collections
  function buildContractorData(deliveries: typeof cmsDeliveries, returns: typeof returnCollections) {
    const groups = new Map<string, {
      id: string
      name: string
      items: {
        id: string; product: string; qty: number; date: string; riderName: string
        verified: boolean; salesType?: string; source: 'delivery' | 'return_collection'
        incomingKind?: 'unsold' | 'collected' | 'cms'
        customerName?: string | null
        gaveProduct?: string | null
        fromVan?: boolean
        /** Display only - the pile stays on the day the goods came back. */
        rescheduledTo?: string | null
        /**
         * An agent ticked "rider kept it" on the reschedule. Advisory only -
         * set on 1 of 66 rescheduled rows, so it flags a likely gap on the
         * shelf without ever blocking the storekeeper's count.
         */
        vanHint?: boolean
      }[]
      /** Rows where nothing has physically moved. Shown, never counted. */
      awaiting: {
        id: string; product: string; qty: number; date: string; riderName: string
        salesType?: string | null; customerName?: string | null; reason: string
        rescheduledTo?: string | null
        /** On a rider's van, not merely un-dispatched. */
        onVan?: boolean
      }[]
      pendingQty: number
      verifiedQty: number
    }>()

    // Process deliveries (CMS/exchange/trade_in/refund)
    for (const d of deliveries || []) {
      const cId = d.contractor_id
      const cName = contractorMap.get(cId) || 'Unknown'
      if (!groups.has(cId)) {
        groups.set(cId, { id: cId, name: cName, items: [], awaiting: [], pendingQty: 0, verifiedQty: 0 })
      }
      const c = groups.get(cId)!

      // THE STATUS-AWARE RULE. The old line here was
      // `isReturnType ? return_product : products`, which ignored status and
      // was wrong on 9 live rows - 6 not yet out, 2 naming the client's old
      // item instead of the returned replacement, 1 pure phantom.
      const incoming = incomingToStore(d)

      // `reschedule_stock_mode = 'from_van'` USED TO HIDE THE ROW HERE, moving
      // it into the read-only `awaiting` list. That was wrong, and the owner
      // called it out: these rows are the same scenario as every other
      // rescheduled cms row.
      //
      // The evidence. Of 66 rescheduled orders, exactly ONE carries an explicit
      // mode; 38 went through the reschedule dialog and came out with nothing
      // recorded, and 28 were moved by day-closure, which never asks. So the
      // flag marks "somebody happened to tick a box", NOT "the goods are
      // elsewhere". JEFFREY had four identical rows on 24 Aug - same rider,
      // same evening, same 'cms' status, same 'sale' type, three even moving to
      // the same day - and only Nawfal's pen was hidden.
      //
      // A field the agent fills in 1 case out of 66 cannot be the authority on
      // where goods physically are. The storekeeper standing at the shelf is
      // the only person who can see, so the flag is now a HINT he can act on or
      // overrule (`vanHint`), never a verdict that removes his tick.

      if (!incoming) {
        // NOTHING HAS PHYSICALLY MOVED. Shown, but never counted - counting it
        // is what stopped these lists from ever reaching zero.
        // Only `pending`/`assigned` genuinely mean "still in the warehouse".
        // `nwd` (58 live rows) DID go out and was not wanted, so the old
        // catch-all "Not gone out yet" was a false statement about where the
        // goods physically are.
        const notOut = d.status === 'pending' || d.status === 'assigned'
        c.awaiting.push({
          id: d.id,
          product: (d.return_product || d.products || 'Unknown Product').trim(),
          qty: Number(d.qty) || 1,
          date: d.delivery_date,
          riderName: riderMap.get(d.rider_id) || 'Unknown',
          salesType: d.sales_type || null,
          customerName: d.customer_name || null,
          rescheduledTo: d.rescheduled_to || null,
          reason: notOut
            ? 'Not gone out yet'
            : d.status === 'nwd'
              ? 'Went out - not wanted, nothing collected'
              : 'Client missed - nothing was collected',
        })
        continue
      }

      const qty = incoming.qty
      c.items.push({
        id: d.id,
        product: incoming.product,
        qty,
        date: d.delivery_date,
        riderName: riderMap.get(d.rider_id) || 'Unknown',
        verified: d.stock_verified || false,
        salesType: d.sales_type || (d.status === 'cms' ? 'cms' : undefined),
        source: 'delivery',
        incomingKind: incoming.kind,
        customerName: d.customer_name || null,
        // What went OUT, so an exchange reads in both directions.
        gaveProduct: d.products || null,
        fromVan: !!d.replacement_from_van,
        // Display only - the pile stays on this day. Tells the storekeeper the
        // stock is going back out rather than sitting.
        rescheduledTo: d.rescheduled_to || null,
        // An agent ticked "rider kept it" when rescheduling. A HINT, not a
        // verdict: it is set on 1 of 66 rescheduled rows, so its absence proves
        // nothing. Surfaced so the storekeeper knows to expect a gap on the
        // shelf, and still tickable if the goods are in fact in front of him.
        vanHint: staysOnVan(d),
      })
      if (d.stock_verified) {
        c.verifiedQty += qty
      } else {
        c.pendingQty += qty
      }
    }

    // Process return_collections (submitted by riders)
    for (const r of returns || []) {
      const cId = riderToContractor.get(r.rider_id) || ''
      if (!cId) continue
      const cName = contractorMap.get(cId) || 'Unknown'
      if (!groups.has(cId)) {
        groups.set(cId, { id: cId, name: cName, items: [], awaiting: [], pendingQty: 0, verifiedQty: 0 })
      }
      const c = groups.get(cId)!
      const qty = r.qty || 1
      c.items.push({
        id: r.id,
        product: r.product_name || 'Unknown Product',
        qty,
        date: r.collection_date,
        riderName: riderMap.get(r.rider_id) || 'Unknown',
        verified: r.verified || false,
        salesType: r.condition || 'return',
        source: 'return_collection',
      })
      if (r.verified) {
        c.verifiedQty += qty
      } else {
        c.pendingQty += qty
      }
    }

    return Array.from(groups.values()).filter(c => c.items.length > 0)
  }

  // Build data for selected date
  const dayDeliveries = (cmsDeliveries || []).filter(d => d.delivery_date === selectedDate)
  const dayReturns = (returnCollections || []).filter(r => r.collection_date === selectedDate)
  const contractorsByDate = buildContractorData(dayDeliveries, dayReturns)

  // Build data for ALL pending (regardless of date)
  const allPendingDeliveries = (cmsDeliveries || []).filter(d => !d.stock_verified)
  const allPendingReturns = (returnCollections || []).filter(r => !r.verified)
  const allContractorsWithPending = buildContractorData(allPendingDeliveries, allPendingReturns)

  // Total pending across all dates
  const totalPendingAll = allPendingDeliveries.reduce((sum, d) => sum + (d.qty || 1), 0) + 
                          allPendingReturns.reduce((sum, r) => sum + (r.qty || 1), 0)

  // Returning stock per rider, netted against his next round (owner's rule). The storekeeper works ONE van
  // at a time: with no contractor chosen he sees the queue of vans; with one chosen, that contractor's riders'
  // full table + Settle van, above the returns he then ticks in.
  const { data: activeRiders } = await adminDb.from('riders').select('id, contractor_id').eq('is_active', true)
  const contractorOfRider = new Map((activeRiders ?? []).map((r) => [r.id, r.contractor_id as string | null]))
  // The van is netted against the NEXT round: today while loading, tomorrow once today's vans have left.
  const { planDay } = await planningDay(adminDb)
  // The round being closed tonight (for the end-of-day button) and its clients still without a result.
  const { data: globalLast } = await adminDb.from('deliveries').select('active_date').lt('active_date', planDay).not('rider_id', 'is', null).in('status', ['delivered', 'cms']).order('active_date', { ascending: false }).limit(1)
  const globalRoundDay = (globalLast?.[0]?.active_date as string | undefined) ?? planDay
  const { count: openClientsCount } = await adminDb.from('deliveries').select('id', { count: 'exact', head: true }).lt('active_date', planDay).gte('active_date', '2026-11-03').in('status', ['pending', 'assigned']).not('rider_id', 'is', null).not('no_stock', 'is', true)
  const { data: lastRoundRow } = params.contractor ? await adminDb.from('deliveries').select('active_date').eq('contractor_id', params.contractor).in('status', ['delivered', 'cms', 'pending', 'assigned']).lt('active_date', planDay).order('active_date', { ascending: false }).limit(1) : { data: [] }
  const latestRoundDay = (lastRoundRow?.[0]?.active_date as string | undefined) ?? selectedDate
  // A RETURNS CHECK STILL OPEN STAYS ON SCREEN (owner, 14 Nov: checking Patrice's and Thierry's returns of the 13th,
  // the first rider began closing the 14th - planDay moved on, the default day jumped to the 14th and the two open
  // checks "disappeared"). The oldest recent day whose return photos are not verified yet wins: a check already
  // started in the last 4 days, or any unverified photo of the last 2 days (Saturday's still counts on Monday).
  // Older photos nobody ever counted (10 Nov) stay reachable by their day chip but never take over the screen.
  const contractorRiderIds = params.contractor ? await adminDbRidersOf(params.contractor) : []
  const daysBefore = (n: number) => new Date(new Date(`${latestRoundDay}T00:00:00Z`).getTime() - n * 86400000).toISOString().slice(0, 10)
  const { data: openPhotos } = contractorRiderIds.length
    ? await adminDb.from('van_return_photos').select('rider_id, return_date, verified_at, manual_result').in('rider_id', contractorRiderIds)
        .gte('return_date', daysBefore(4)).lte('return_date', latestRoundDay)
    : { data: [] }
  const verifiedGroups = new Set((openPhotos ?? []).filter((p) => p.verified_at).map((p) => `${p.rider_id}|${p.return_date}`))
  const openCheckDays = [...new Set((openPhotos ?? [])
    .filter((p) => !verifiedGroups.has(`${p.rider_id}|${p.return_date}`))
    .filter((p) => p.manual_result || (p.return_date as string) >= daysBefore(2))
    .map((p) => p.return_date as string))].sort()
  const lastRoundDay = openCheckDays[0] ?? latestRoundDay
  // Days this contractor actually worked this month (for the photo / reconciliation day chips), newest first.
  const { data: workedRows } = params.contractor ? await adminDb.from('deliveries').select('active_date').eq('contractor_id', params.contractor).in('status', ['delivered', 'cms']).gte('active_date', `${planDay.slice(0, 8)}01`).lte('active_date', planDay) : { data: [] }
  const workedDays = [...new Set((workedRows ?? []).map((r) => r.active_date as string))].sort().reverse().slice(0, 10)
  const carryover = (await loadRiderCarryover(adminDb, (activeRiders ?? []).map((r) => r.id), planDay))
    .filter((r) => r.totals.onHand > 0)
    .map((r) => ({ ...r, contractorId: contractorOfRider.get(r.riderId) ?? null }))
  const focused = params.contractor ? carryover.filter((r) => r.contractorId === params.contractor) : []

  return (
    <>
      <div className="px-3 pt-3 space-y-3">
        {params.contractor ? (
          <>
            {focused.length > 0 && (
              <CarryoverPanel
                riders={focused}
                heading="This van: keep / back / received"
                canSettle
                mode="in"
                adjustHref={(r) => `/dashboard/storekeeper/round/${(r as (typeof focused)[number]).contractorId ?? params.contractor}?date=${selectedDate}`}
              />
            )}
            {/* The van count disagrees with the entries? Correct the round here, on the contractor's behalf. */}
            <Link href={`/dashboard/storekeeper/round/${params.contractor}`} className="flex items-center justify-between glass-card rounded-xl px-3 py-2.5 text-sm">
              <span className="flex items-center gap-2"><ClipboardEdit className="w-4 h-4 text-sky-500" aria-hidden="true" />Adjust this contractor&apos;s round entries</span>
              <ChevronRight className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
            </Link>
            <VanDayLedger contractorId={params.contractor} day={params.day ?? ''} />
            <DayReconciliation riderIds={(await adminDbRidersOf(params.contractor))} day={params.day || lastRoundDay} />
            <ReturnPhotos contractorId={params.contractor} riderIds={(await adminDbRidersOf(params.contractor))} day={params.day || lastRoundDay} days={workedDays} dayHref={(d) => `/dashboard/storekeeper/stock-in?contractor=${params.contractor}&date=${selectedDate}&day=${d}`} canDelete />
          </>
        ) : (
          <>
            {/* END OF DAY, ALL VANS (owner, 9 Nov): one tap = every van received + every open client of the round postponed like a rider would. */}
            <CloseDayButton planDay={planDay} roundDay={globalRoundDay} openClients={openClientsCount ?? 0} vans={carryover.filter((r) => !r.settledAt && r.totals.onHand > 0).length} units={carryover.filter((r) => !r.settledAt).reduce((s, r) => s + Math.max(0, r.totals.onHand), 0)} />
            <VanQueue riders={carryover} hrefFor={(r) => `/dashboard/storekeeper/stock-in?contractor=${r.contractorId ?? ''}&date=${selectedDate}`} />
            <ReturnPhotosBoard today={todayStr} focusDay={params.photos ?? null} until={params.photosUntil ?? null} hrefFor={(contractorId, d) => `/dashboard/storekeeper/stock-in?contractor=${contractorId ?? ''}&date=${selectedDate}&day=${d}`} />
          </>
        )}
      </div>
      {/* ONE flow (owner, 4 Nov 2026): the van table IS the validation - Settle, then Received / Missing per
          product line. The former pile list is kept only for a van the carry-over knows nothing about. */}
      {params.contractor && focused.length === 0 && (
        <ReturnsPage
          userId={user.id}
          contractors={contractorsByDate}
          allContractors={allContractorsWithPending}
          selectedDate={selectedDate}
          availableDates={dates}
          totalPendingAll={totalPendingAll}
          selectedContractorId={params.contractor || null}
        />
      )}
      {!params.contractor && carryover.length === 0 && (
        <p className="px-3 py-6 text-center text-sm text-muted-foreground">No van has stock to settle or count in.</p>
      )}
    </>
  )
}
