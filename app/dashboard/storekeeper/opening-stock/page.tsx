import Link from 'next/link'
import { UpcomingProducts } from '@/components/stock/upcoming-products'
import { Suspense } from 'react'
import { OpeningProductCheck } from '@/components/stock/opening-product-check'
import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { OpeningStockMatrix } from '@/components/stock/opening-stock-matrix'
import { dayLabels } from '@/lib/list-labels'
import { withPrintedSheets } from '@/lib/stock/opening-stock'
import { liveOpeningRows, OPENING_STOCK_COLUMNS, rolledNoStockFor } from '@/lib/stock/live-opening-rows'
import { LOADED_STATUSES } from '@/lib/stock-outgoing'
import { RoundCallSummary } from '@/components/storekeeper/round-call-summary'
import { planningDay } from '@/lib/planning-day'
import { fetchAll } from '@/lib/supabase/fetch-all'
import { AI_AGENT_EMAIL } from '@/lib/inbox-ai-agent/contract'

/**
 * Storekeeper › Opening stock: the owner's "STOCK SHEET DAILY" - products down, riders across, units in the
 * cells, named as on the AD list. Built live from the day's orders (the same rows the riders' sheets use).
 */
export default async function OpeningStockPage({ searchParams }: { searchParams: Promise<{ date?: string; check?: string }> }) {
  const sp = await searchParams
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, approved').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) redirect('/dashboard')

  const today = muToday()
  if (profile.role === 'admin' && sp.check === 'upcoming') return <UpcomingProducts db={db} today={today} />
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) && new Date(`${sp.date}T00:00:00Z`).toJSON()?.slice(0, 10) === sp.date ? sp.date : (await planningDay(db)).planDay
  if (date >= today) {
    const [due, rolled] = await Promise.all([
      fetchAll((from, to) => db.from('deliveries').select(OPENING_STOCK_COLUMNS).eq('active_date', date).in('status', LOADED_STATUSES).or('sales_type.is.null,sales_type.neq.refund').order('contractor_id').order('id').range(from, to)),
      fetchAll((from, to) => db.from('deliveries').select(OPENING_STOCK_COLUMNS).eq('no_stock', true).like('reschedule_reason', rolledNoStockFor(date)).in('status', ['pending', 'assigned']).or('sales_type.is.null,sales_type.neq.refund').order('id').range(from, to)),
    ])
    const rows = liveOpeningRows(due, rolled, date)
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-3 px-3">
        <RoundCallSummary db={db} date={date} showExceptions={user.email?.toLowerCase() !== AI_AGENT_EMAIL && (profile.role === 'admin' || profile.approved === true)} canReview={profile.role === 'admin' || (profile.role === 'manager' && profile.approved === true)} />
        {(profile.role === 'admin' || profile.approved === true) && (
          <Suspense fallback={null}>
            <OpeningProductCheck rows={rows} date={date} db={db} />
          </Suspense>
        )}
        {profile.role === 'admin' && <Link prefetch={false} className="text-xs underline" href="/dashboard/storekeeper/opening-stock?check=upcoming">Check all scheduled products</Link>}
        <OpeningStockMatrix date={date} basePath="/dashboard/storekeeper/opening-stock" rows={rows} />
      </div>
    )
  }
  // The day's LOAD: orders due that day plus orders postponed OFF it afterwards (attempt history) - otherwise a
  // past day shows only what stayed on it and the opening stock reads low.
  const { data: attempts } = await db.from('delivery_attempts').select('delivery_id, rider_id').eq('attempt_date', date).not('rider_id', 'is', null)
  const attemptIds = [...new Set((attempts ?? []).map((a) => a.delivery_id as string))]
  const SELECT = 'id, products, list_product, qty, rider_id, status, no_stock, replacement_from_van, riders(name)'
  const [{ data: due }, { data: movedOff }] = await Promise.all([
    db.from('deliveries').select(SELECT).eq('active_date', date).neq('status', 'cancelled').neq('sales_type', 'refund'),
    attemptIds.length ? db.from('deliveries').select(SELECT).in('id', attemptIds).gt('active_date', date).in('status', ['pending', 'assigned']).neq('sales_type', 'refund') : Promise.resolve({ data: [] as never[] }),
  ])
  // A postponed order later handed to another rider still counts under the rider who CARRIED it that day.
  const { data: riderRows } = await db.from('riders').select('id, name').in('id', [...new Set((attempts ?? []).map((a) => a.rider_id as string).filter(Boolean))])
  const riderNameById = new Map((riderRows ?? []).map((r) => [r.id as string, r.name as string]))
  const attemptRider = new Map((attempts ?? []).map((a) => [a.delivery_id as string, riderNameById.get(a.rider_id as string) ?? null]))
  const attemptRiderId = new Map((attempts ?? []).map((a) => [a.delivery_id as string, a.rider_id as string]))
  const seen = new Set((due ?? []).map((o) => o.id))
  const movedIds = new Set((movedOff ?? []).filter((o) => !seen.has(o.id)).map((o) => o.id as string))
  const orders = [...(due ?? []), ...(movedOff ?? []).filter((o) => !seen.has(o.id)).map((o) => ({ ...o, riders: { name: attemptRider.get(o.id as string) ?? (o as unknown as { riders?: { name?: string } | null }).riders?.name ?? null } }))]
  const labelOf = dayLabels(orders as { products?: string | null; list_product?: string | null }[])
  const live = (orders ?? []).map((o) => ({
    product: o.products as string,
    label: labelOf(o.products as string),
    qty: Number(o.qty ?? 1),
    rider: ((o as unknown as { riders?: { name?: string } | null }).riders?.name ?? null),
    riderId: (movedIds.has(o.id as string) ? attemptRiderId.get(o.id as string) : null) ?? (o.rider_id as string | null),
    noStock: !!o.no_stock, fromVan: !!(o as unknown as { replacement_from_van?: boolean | null }).replacement_from_van,
  }))
  // A day that is over shows the sheets as they were printed, not the orders as they stand today.
  const { rows, printedAt } = await withPrintedSheets(db, date, muToday(), live)

  return (
    <div className="max-w-5xl mx-auto px-3">
      <OpeningStockMatrix date={date} basePath="/dashboard/storekeeper/opening-stock" rows={rows} printedAt={printedAt} />
    </div>
  )
}
