import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { ContractorMobileLayout } from '@/components/contractor/mobile-layout'
import { OpeningStockMatrix } from '@/components/stock/opening-stock-matrix'
import { dayLabels } from '@/lib/list-labels'
import { withPrintedSheets } from '@/lib/stock/opening-stock'
import { liveOpeningRows, OPENING_STOCK_COLUMNS, rolledNoStockFor } from '@/lib/stock/live-opening-rows'
import { LOADED_STATUSES } from '@/lib/stock-outgoing'

/** Contractor › Opening stock: the same matrix, limited to his own riders. */
export default async function ContractorOpeningStockPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const sp = await searchParams
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const { data: profile } = await supabase.from('profiles').select('*').eq('id', user.id).single()
  if (!profile) redirect('/dashboard')
  const { data: byProfile } = await supabase.from('contractors').select('*').eq('profile_id', user.id).maybeSingle()
  const contractor = byProfile ?? (profile.contractor_id ? (await supabase.from('contractors').select('*').eq('id', profile.contractor_id).single()).data : null)
  if (!contractor) redirect('/dashboard')
  const { data: riders } = await supabase.from('riders').select('id, name').eq('contractor_id', contractor.id).eq('is_active', true)
  const riderIds = (riders ?? []).map((r) => r.id)
  const today = muToday()
  const date = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) && new Date(`${sp.date}T00:00:00Z`).toJSON()?.slice(0, 10) === sp.date ? sp.date : today
  const db = createAdminClient()
  if (date >= today) {
    const rows = await (async () => {
      if (!riderIds.length) return []
      const [due, rolled] = await Promise.all([
        db.from('deliveries').select(OPENING_STOCK_COLUMNS).eq('active_date', date).in('rider_id', riderIds).in('status', LOADED_STATUSES).or('sales_type.is.null,sales_type.neq.refund'),
        db.from('deliveries').select(OPENING_STOCK_COLUMNS).eq('no_stock', true).like('reschedule_reason', rolledNoStockFor(date)).in('rider_id', riderIds).in('status', ['pending', 'assigned']).or('sales_type.is.null,sales_type.neq.refund'),
      ])
      if (due.error || rolled.error) throw new Error('Could not load opening stock for this round.')
      return liveOpeningRows(due.data ?? [], rolled.data ?? [], date)
    })()
    return (
      <ContractorMobileLayout profile={{ name: profile.name, email: profile.email }} companyName={contractor.name} photoUrl={contractor.photo_url}>
        <OpeningStockMatrix date={date} basePath="/dashboard/contractors/opening-stock" rows={rows} />
      </ContractorMobileLayout>
    )
  }
  const SELECT = 'id, products, list_product, qty, rider_id, no_stock, replacement_from_van, riders(name)'
  const { data: attempts } = riderIds.length ? await db.from('delivery_attempts').select('delivery_id, rider_id').eq('attempt_date', date).in('rider_id', riderIds) : { data: [] }
  const attemptIds = [...new Set((attempts ?? []).map((a) => a.delivery_id as string))]
  const [{ data: due }, { data: movedOff }] = await Promise.all([
    riderIds.length ? db.from('deliveries').select(SELECT).eq('active_date', date).in('rider_id', riderIds).neq('status', 'cancelled').neq('sales_type', 'refund') : Promise.resolve({ data: [] as never[] }),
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
    product: o.products as string, label: labelOf(o.products as string), qty: Number(o.qty ?? 1),
    rider: ((o as unknown as { riders?: { name?: string } | null }).riders?.name ?? null),
    riderId: (movedIds.has(o.id as string) ? attemptRiderId.get(o.id as string) : null) ?? (o.rider_id as string | null),
    noStock: !!o.no_stock, fromVan: !!(o as unknown as { replacement_from_van?: boolean | null }).replacement_from_van,
  }))
  // A day that is over shows the sheets as they were printed, not the orders as they stand today.
  const { rows, printedAt } = await withPrintedSheets(db, date, muToday(), live, riderIds)

  return (
    <ContractorMobileLayout profile={{ name: profile.name, email: profile.email }} companyName={contractor.name} photoUrl={contractor.photo_url}>
      <OpeningStockMatrix date={date} basePath="/dashboard/contractors/opening-stock" rows={rows} printedAt={printedAt} />
    </ContractorMobileLayout>
  )
}
