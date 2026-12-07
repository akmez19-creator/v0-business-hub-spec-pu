import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { ContractorMobileLayout } from '@/components/contractor/mobile-layout'
import { ContractorCashCollectionPage } from '@/components/contractor/cash-collection-page'
import { coverJuiceWithCashOver, loadJuiceDays } from '@/lib/juice-shortage'
import { muToday } from '@/lib/business-date'

// Contractor cash collection with edit functionality - v2
export default async function ContractorCashCollectionRoute({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>
}) {
  const supabase = await createClient()
  const adminDb = createAdminClient()
  const params = await searchParams

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

  // Get profile
  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single()

  if (!profile) redirect('/dashboard')

  // Get contractor
  let contractor = null
  const { data: contractorByProfile } = await supabase
    .from('contractors')
    .select('*')
    .eq('profile_id', user.id)
    .single()

  if (contractorByProfile) {
    contractor = contractorByProfile
  } else if (profile?.contractor_id) {
    const { data: contractorById } = await supabase
      .from('contractors')
      .select('*')
      .eq('id', profile.contractor_id)
      .single()
    contractor = contractorById
  }

  if (!contractor) redirect('/dashboard')

  // Get riders for this contractor
  const { data: riders } = await adminDb
    .from('riders')
    .select('id, name')
    .eq('contractor_id', contractor.id)

  const riderIds = (riders || []).map(r => r.id)
  const riderMap: Record<string, string> = Object.fromEntries((riders || []).map(r => [r.id, r.name]))

  if (riderIds.length === 0) {
    return (
      <ContractorMobileLayout
        profile={profile}
        companyName={contractor.name}
        photoUrl={contractor.photo_url}
        riderCount={0}
        hasPartners={contractor.has_partners ?? false}
      >
        <div className="p-4 text-center text-muted-foreground">
          No riders assigned to you yet.
        </div>
      </ContractorMobileLayout>
    )
  }

  // Get all cash deliveries (not yet collected by store) for this month
  const startOfMonth = new Date()
  startOfMonth.setDate(1)
  startOfMonth.setHours(0, 0, 0, 0)

  const { data: cashDeliveries } = await adminDb
    .from('deliveries')
    .select('id, index_no, customer_name, payment_cash, delivery_date:active_date, rider_id, cash_collected, contractor_cash_counted, contractor_cash_denoms, contractor_cash_counted_at')
    .in('rider_id', riderIds)
    .neq('payment_cash', 0)
    .eq('cash_collected', false) // Only deliveries not yet collected by store
    .gte('active_date', startOfMonth.toISOString().split('T')[0])
    .order('active_date', { ascending: false })

  // Also get deliveries that HAVE been collected by store (to show in separate section)
  const { data: collectedByStore } = await adminDb
    .from('deliveries')
    .select('id, index_no, customer_name, payment_cash, delivery_date:active_date, rider_id, cash_collected_at')
    .in('rider_id', riderIds)
    .neq('payment_cash', 0)
    .eq('cash_collected', true)
    .gte('active_date', startOfMonth.toISOString().split('T')[0])
    .order('cash_collected_at', { ascending: false })

  // What the store physically counted per round, against what the orders said. ALL months:
  // nothing records a shortage being repaid, so last month's shortage is still due.
  const { data: storeCounts } = await adminDb
    .from('cash_collection_sessions')
    .select('collection_date, expected_cash, collected_cash, notes, created_at')
    .eq('contractor_id', contractor.id)
    .order('collection_date', { ascending: false })
    .range(0, 999)

  const { data: settlementData } = await adminDb.from('contractor_due_settlements').select('deducted, kind, settles_through, settles_cash, settles_juice').eq('contractor_id', contractor.id)
  const settlementRows = settlementData ?? []
  const { data: adjustments } = await adminDb.from('payment_adjustments').select('id, round_date, kind, amount, reason, settled_at').in('rider_id', riderIds).eq('kind', 'cash').gte('round_date', startOfMonth.toISOString().split('T')[0])
  const deliveries = (cashDeliveries || []).map(d => ({
    ...d,
    payment_cash: Number(d.payment_cash || 0),
    rider_name: d.rider_id ? riderMap[d.rider_id] || null : null,
  }))

  const collectedDeliveries = (collectedByStore || []).map(d => ({
    ...d,
    payment_cash: Number(d.payment_cash || 0),
    rider_name: d.rider_id ? riderMap[d.rider_id] || null : null,
  }))

  // Get unique dates
  const availableDates = [...new Set(deliveries.map(d => d.delivery_date))].sort((a, b) => b.localeCompare(a))
  const selectedDate = params.date || availableDates[0] || new Date().toISOString().split('T')[0]

  return (
    <ContractorMobileLayout
      profile={profile}
      companyName={contractor.name}
      photoUrl={contractor.photo_url}
      riderCount={riders?.length || 0}
      hasPartners={contractor.has_partners ?? false}
    >
      <ContractorCashCollectionPage
        contractorId={contractor.id}
        deliveries={deliveries}
        collectedByStore={collectedDeliveries}
        availableDates={availableDates}
        selectedDate={selectedDate}
        adjustments={(adjustments ?? []).map((a) => ({ ...a, amount: Number(a.amount) }))}
        juiceDays={coverJuiceWithCashOver((await loadJuiceDays(adminDb, contractor.id)).get(contractor.id) ?? [], (storeCounts ?? []).map((s) => ({ date: s.collection_date as string, expected: Number(s.expected_cash || 0), counted: Number(s.collected_cash || 0) })))}
        settledDues={settlementRows.filter((r) => r.kind !== 'cleared').reduce((s, r) => s + Number(r.deducted || 0), 0)}
        settledThrough={{
          cash: settlementRows.filter((r) => r.kind === 'cleared' && r.settles_cash).map((r) => r.settles_through as string).sort().at(-1) ?? null,
          juice: settlementRows.filter((r) => r.kind === 'cleared' && r.settles_juice).map((r) => r.settles_through as string).sort().at(-1) ?? null,
        }}
        today={muToday()}
        storeCounts={(storeCounts ?? []).map((s) => ({
          date: s.collection_date as string,
          expected: Number(s.expected_cash || 0),
          counted: Number(s.collected_cash || 0),
          note: typeof s.notes === 'string' ? s.notes : null,
          at: s.created_at as string,
        }))}
      />
    </ContractorMobileLayout>
  )
}
