import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { CashCollectionPage } from '@/components/storekeeper/cash-collection-page'
import { CollectedCashSessions } from '@/components/storekeeper/collected-cash-sessions'
import { SYSTEM_LIVE_FROM } from '@/lib/business-date'

export const dynamic = 'force-dynamic'
export const revalidate = 0

// Store cash collection - date-based only (v2)
export default async function CashCollectionRoute({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const params = await searchParams
  const supabase = await createClient()
  const adminDb = createAdminClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

  const { data: profile } = await adminDb.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || (profile.role !== 'storekeeper' && profile.role !== 'admin')) redirect('/dashboard')

  // Get contractors
  const { data: contractors } = await adminDb
    .from('contractors')
    .select('id, name, photo_url')
    .eq('is_active', true)
    .order('name')

  // DAYS THAT HAVE CASH (owner, 13 Nov): `pending_count` counts every delivered order not yet marked collected,
  // including Juice / no-cash ones (82 on 3 Nov), so every day looked like it had cash to collect. A day is listed
  // when real cash is still to collect OR was collected; the screen opens on the latest day with cash still owed.
  const { data: summaryData } = await adminDb
    .from('cash_collection_summary')
    .select('contractor_id, delivery_date, pending_cash, collected_cash')
    .gte('delivery_date', SYSTEM_LIVE_FROM)
    .or('pending_cash.neq.0,collected_cash.neq.0')

  // Cash an admin marked "settled outside the app up to a day" (Shortages, lib/shortage-settle-actions.ts) is no
  // longer the store's to collect: those days drop out of the to-collect list (owner, 8 Dec: Thierry's cash before
  // 18 Nov was settled by hand, yet 4/5/6/14/16 Nov still asked the store for Rs 20,544).
  const { data: clearedRows } = await adminDb.from('contractor_due_settlements').select('contractor_id, settles_through').eq('kind', 'cleared').eq('settles_cash', true)
  const cashSettledThrough = new Map<string, string>()
  for (const r of clearedRows ?? []) if (r.settles_through && (!cashSettledThrough.has(r.contractor_id) || r.settles_through > cashSettledThrough.get(r.contractor_id)!)) cashSettledThrough.set(r.contractor_id, r.settles_through)
  const settledDay = (contractorId: string | null, day: string | null) => !!contractorId && !!day && day <= (cashSettledThrough.get(contractorId) ?? '')

  const owedRows = (summaryData || []).filter(s => !(settledDay(s.contractor_id, s.delivery_date) && Number(s.collected_cash || 0) === 0))
  const availableDates = [...new Set(owedRows.map(s => s.delivery_date as string))].sort((a, b) => b.localeCompare(a))
  const latestOwed = [...new Set(owedRows.filter(s => Number(s.pending_cash || 0) !== 0 && !settledDay(s.contractor_id, s.delivery_date)).map(s => s.delivery_date as string))].sort((a, b) => b.localeCompare(a))[0]
  const selectedDate = params.date || latestOwed || availableDates[0] || new Date().toISOString().split('T')[0]

  // Every uncollected cash order, paged (one read stops at 1,000 rows), minus the days settled outside the app.
  const deliveriesData: any[] = [] // eslint-disable-line @typescript-eslint/no-explicit-any
  for (let from = 0; ; from += 1000) {
    const { data, error } = await adminDb
      .from('deliveries')
      .select('id, index_no, customer_name, payment_cash, delivery_date:active_date, rider_id, contractor_id, cash_collected, contractor_cash_denoms, contractor_cash_counted, contractor_cash_counted_at')
      .eq('status', 'delivered')
      .eq('cash_collected', false)
      // A cash refund the rider paid out at the door is a NEGATIVE line: it must
      // appear here so the expected hand-over nets it off, matching the summary view.
      .neq('payment_cash', 0)
      .order('active_date', { ascending: false })
      .order('id')
      .range(from, from + 999)
    if (error) throw new Error(`Could not read cash orders: ${error.message}`)
    deliveriesData.push(...(data ?? []).filter(d => !settledDay(d.contractor_id, d.delivery_date)))
    if ((data?.length ?? 0) < 1000) break
  }

  // Get riders for names
  const { data: riders } = await adminDb.from('riders').select('id, name').eq('is_active', true)
  const riderMap = new Map((riders || []).map(r => [r.id, r.name]))

  const deliveries = (deliveriesData || []).map(d => ({
    id: d.id,
    index_no: d.index_no,
    customer_name: d.customer_name,
    payment_cash: Number(d.payment_cash || 0),
    delivery_date: d.delivery_date,
    rider_id: d.rider_id,
    rider_name: riderMap.get(d.rider_id) || 'Unknown',
    contractor_id: d.contractor_id,
    cash_collected: d.cash_collected ?? false,
    contractor_cash_denoms: d.contractor_cash_denoms || null,
    contractor_cash_counted: Number(d.contractor_cash_counted || 0),
    contractor_cash_counted_at: d.contractor_cash_counted_at || null,
  }))

  const contractorList = (contractors || []).map(c => ({
    id: c.id,
    name: c.name,
    photo_url: c.photo_url || null,
  }))

  // Already collected on the selected day: expected recomputed from the orders NOW (a payment corrected after the
  // count changes it), counted = the denominations stored at collection. Editable.
  const { data: collectedRows } = await adminDb
    .from('deliveries')
    .select('contractor_id, payment_cash, contractor_cash_counted, contractor_cash_denoms, cash_collected_at')
    .eq('status', 'delivered')
    .eq('cash_collected', true)
    .eq('active_date', selectedDate)
    .neq('payment_cash', 0)
  const byContractor = new Map<string, { expected: number; counted: number; denoms: Record<string, number>; at: string | null }>()
  for (const r of collectedRows ?? []) {
    const k = r.contractor_id as string
    if (!k) continue
    const g = byContractor.get(k) ?? { expected: 0, counted: 0, denoms: {}, at: null }
    g.expected += Number(r.payment_cash || 0)
    if (Number(r.contractor_cash_counted || 0) > 0) { g.counted += Number(r.contractor_cash_counted) }
    if (r.contractor_cash_denoms && typeof r.contractor_cash_denoms === 'object') for (const [key, v] of Object.entries(r.contractor_cash_denoms as Record<string, number>)) g.denoms[key.replace('denomination_', '')] = Number(v) || 0
    g.at = g.at ?? (r.cash_collected_at as string | null)
    byContractor.set(k, g)
  }
  const { data: sessionRows } = await adminDb.from('cash_collection_sessions').select('*').eq('collection_date', selectedDate).order('created_at')
  const noteOf = new Map((sessionRows ?? []).filter((s) => s.notes).map((s) => [s.contractor_id as string, s.notes as string]))
  const sessionOf = new Map((sessionRows ?? []).map((s) => [s.contractor_id as string, s]))
  // POST-COLLECTION CHANGES (owner, 9 Nov): money was taken, then entries changed - a delivery added or corrected
  // after the count, an amount edited, an order un-delivered. Each such order is listed with its effect so the
  // difference is reconciled, not discovered weeks later.
  const changesOf = new Map<string, { customer: string | null; code: string | null; effect: number; what: string }[]>()
  for (const [cid, g] of byContractor.entries()) {
    const sess = sessionOf.get(cid)
    const since = (sess?.created_at as string | undefined) ?? g.at
    if (!since) continue
    const { data: changed } = await adminDb.from('deliveries').select('order_code, customer_name, status, payment_cash, payment_method, cash_collected, status_updated_at, updated_at, delivery_notes').eq('contractor_id', cid).eq('active_date', selectedDate).or(`status_updated_at.gt.${since},updated_at.gt.${since}`).or('cash_collected.eq.true,status.eq.delivered')
    const list: { customer: string | null; code: string | null; effect: number; what: string }[] = []
    for (const r of changed ?? []) {
      const cash = Number(r.payment_cash || 0)
      if (r.status === 'delivered' && !r.cash_collected && cash !== 0) list.push({ customer: r.customer_name, code: r.order_code, effect: cash, what: `delivered (${r.payment_method ?? 'cash'}) after the count - Rs ${cash} still to collect` })
      else if (r.status !== 'delivered' && r.cash_collected && cash !== 0) list.push({ customer: r.customer_name, code: r.order_code, effect: -cash, what: `no longer delivered after the count - Rs ${cash} collected for nothing (over)` })
      else if (r.status === 'delivered' && r.cash_collected && /CHANGED BY|corrected/i.test(r.delivery_notes ?? '')) list.push({ customer: r.customer_name, code: r.order_code, effect: 0, what: `entry corrected after the count: ${(r.delivery_notes ?? '').split(' | ').find((x: string) => /CHANGED BY|corrected/i.test(x)) ?? ''}` })
    }
    if (list.length) changesOf.set(cid, list)
  }
  // COUNTED = what the STORE counted (its session), not the contractor's own per-order count: when the storekeeper
  // counted for a contractor who never counted (Thierry 7 Dec: store Rs 7,600), the orders carry 0 and the card
  // read "counted Rs 0 - Short by Rs 7,599". The session's notes / denominations are the same count.
  const sessionDenoms = (s: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(s ?? {}).filter(([k, v]) => k.startsWith('denomination_') && Number(v) > 0).map(([k, v]) => [k.replace('denomination_', ''), Number(v)]))
  const collectedSessions = [...byContractor.entries()].map(([contractorId, g]) => {
    const sess = sessionOf.get(contractorId) as Record<string, unknown> | undefined
    const counted = sess ? Number(sess.collected_cash ?? 0) : g.counted
    const denoms = Object.keys(g.denoms).length && g.counted === counted ? g.denoms : sess ? sessionDenoms(sess) : g.denoms
    return {
    contractorId, contractorName: contractorList.find((c) => c.id === contractorId)?.name ?? 'Contractor', date: selectedDate,
    expected: g.expected, counted, denoms: Object.fromEntries(Object.entries(denoms).map(([d, v]) => [Number(d), v])), collectedAt: g.at,
    shortageNote: noteOf.get(contractorId) ?? null,
    collectedCash: Number(sessionOf.get(contractorId)?.collected_cash ?? g.counted), expectedAtCollection: Number(sessionOf.get(contractorId)?.expected_cash ?? g.expected),
    changes: changesOf.get(contractorId) ?? [],
  }}).sort((a, b) => a.contractorName.localeCompare(b.contractorName))

  return (
    <>
      <CashCollectionPage
        userId={user.id}
        deliveries={deliveries}
        contractors={contractorList}
        availableDates={availableDates}
        selectedDate={selectedDate}
        collected={{
          expected: collectedSessions.reduce((n, s) => n + s.expected, 0),
          counted: collectedSessions.reduce((n, s) => n + s.counted, 0),
          contractors: collectedSessions.length,
        }}
      />
      <div className="px-4 pb-28">
        <CollectedCashSessions sessions={collectedSessions} />
      </div>
    </>
  )
}
