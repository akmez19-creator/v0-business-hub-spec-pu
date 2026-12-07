import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { ContractorMobileLayout } from '@/components/contractor/mobile-layout'
import { ContractorJuiceCollectionPage } from '@/components/contractor/juice-collection-page'
import { SYSTEM_LIVE_FROM, muToday } from '@/lib/business-date'

// Contractor juice (MCB Juice) collection with counting
export default async function ContractorJuiceCollectionRoute({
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

  // Get all juice deliveries (not yet collected by store) for this month
  // payment_method = 'juice' indicates Juice payment, amount holds the value
  const startOfMonth = new Date()
  startOfMonth.setDate(1)
  startOfMonth.setHours(0, 0, 0, 0)

  // PAST DUES (owner, 5 Dec: "Patrice does not get option to log past dues for juice"): this month as before, plus
  // every EARLIER day since the system went live that still has Juice he never verified/sent (1 Dec Pravesh,
  // 23 Nov ...). Paged: a contractor has ~1,300 Juice rows since November, one request stops at 1,000.
  const monthStart = muToday().slice(0, 8) + '01'
  type JuiceRow = {
    id: string; index_no?: string; customer_name: string; amount: number | null; payment_juice: number | string | null
    delivery_date: string; rider_id?: string; juice_collected: boolean; contractor_juice_counted: number | null; contractor_juice_counted_at: string | null
  }
  const juiceRows: JuiceRow[] = []
  for (let from = 0; from < 20_000; from += 1000) {
    const { data, error } = await adminDb
      .from('deliveries')
      .select('id, index_no, customer_name, amount, payment_juice, delivery_date:active_date, rider_id, juice_collected, contractor_juice_counted, contractor_juice_counted_at')
      .in('rider_id', riderIds)
      .gt('payment_juice', 0)
      .eq('juice_collected', false) // Only deliveries not yet collected by store
      .gte('active_date', SYSTEM_LIVE_FROM)
      .order('active_date', { ascending: false })
      .order('id')
      .range(from, from + 999)
    if (error || !data) break
    juiceRows.push(...(data as typeof juiceRows))
    if (data.length < 1000) break
  }
  // Juice an admin marked "settled outside the app up to a day" (Storekeeper > Shortages) is not his to send any
  // more (owner, 8 Dec: Thierry's Juice up to 7 Dec was collected as cash, yet those days still asked him to send).
  const { data: juiceCleared } = await adminDb.from('contractor_due_settlements').select('settles_through').eq('contractor_id', contractor.id).eq('kind', 'cleared').eq('settles_juice', true)
  const juiceSettledThrough = (juiceCleared ?? []).map(r => r.settles_through as string).filter(Boolean).sort().at(-1) ?? ''
  const openRows = juiceRows.filter(d => d.delivery_date > juiceSettledThrough)
  const dueDays = new Set(openRows.filter(d => d.delivery_date < monthStart && !d.contractor_juice_counted_at).map(d => d.delivery_date))
  const juiceDeliveries = openRows.filter(d => d.delivery_date >= monthStart || dueDays.has(d.delivery_date))

  // Also get deliveries that HAVE been collected by store (to show in separate section)
  const { data: collectedByStore } = await adminDb
    .from('deliveries')
    .select('id, index_no, customer_name, amount, payment_juice, delivery_date:active_date, rider_id, juice_collected_at')
    .in('rider_id', riderIds)
    .gt('payment_juice', 0)
    .eq('juice_collected', true)
    .gte('active_date', startOfMonth.toISOString().split('T')[0])
    .order('juice_collected_at', { ascending: false })

  const { data: adjustments } = await adminDb.from('payment_adjustments').select('id, round_date, kind, amount, reason, settled_at').in('rider_id', riderIds).eq('kind', 'juice').gte('round_date', startOfMonth.toISOString().split('T')[0])
  const deliveries = (juiceDeliveries || []).map(d => ({
    ...d,
    payment_juice: Number(d.payment_juice || 0), // the JUICE part only - a split payment (cash + juice) must not count its cash here
    rider_name: d.rider_id ? riderMap[d.rider_id] || null : null,
  }))

  const collectedDeliveries = (collectedByStore || []).map(d => ({
    ...d,
    payment_juice: Number(d.payment_juice || 0), // the JUICE part only - a split payment (cash + juice) must not count its cash here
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
      <ContractorJuiceCollectionPage
        contractorId={contractor.id}
        deliveries={deliveries}
        collectedByStore={collectedDeliveries}
        availableDates={availableDates}
        selectedDate={selectedDate}
        adjustments={(adjustments ?? []).map((a) => ({ ...a, amount: Number(a.amount) }))}
      />
    </ContractorMobileLayout>
  )
}
