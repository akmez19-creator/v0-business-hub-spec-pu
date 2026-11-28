import { compareRte } from '@/lib/allocation/rte'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { filterRiderRound } from '@/lib/rider-round-roster'
import { ContractorMobileLayout } from '@/components/contractor/mobile-layout'
import { OrdersContent } from '@/components/orders/orders-content'

export default async function ContractorOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; status?: string }>
}) {
  const params = await searchParams
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

  // Get profile
  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single()

  if (!profile) redirect('/dashboard')

  // Get contractor record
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

  if (!contractor) {
    return (
      <div className="flex items-center justify-center h-64">
        <p className="text-muted-foreground">Contractor profile not found</p>
      </div>
    )
  }

  // Get riders under this contractor
  const { data: allRiders } = await supabase
    .from('riders')
    .select('id, name, juice_policy, profile_id')
    .eq('contractor_id', contractor.id)
    .order('name')

  const riders = allRiders || []
  const riderIds = riders.map(r => r.id)

  // Build juice policy map for payment proof requirements
  const riderJuicePolicies: Record<string, string> = {}
  for (const r of riders) {
    riderJuicePolicies[r.id] = (r as any).juice_policy || 'rider'
  }

  // Check if contractor also acts as rider
  const contractorAsRider = riders.find(r => (r as { profile_id?: string | null }).profile_id && (r as { profile_id?: string | null }).profile_id === contractor.profile_id) || null

  // Past rounds keep the stock-validation requirement; live rounds can be previewed here read-only.
  const today = muToday()
  let availableDates: string[] = []
  const { data: validatedStockDates } = await supabase
    .from('contractor_stock_validation')
    .select('stock_date')
    .eq('contractor_id', contractor.id)
    .eq('is_validated', true)
    .order('stock_date', { ascending: false })

  const validatedDateSet = new Set<string>(
    (validatedStockDates || []).map((v: any) => v.stock_date)
  )

  if (riderIds.length) {
    const [{ data: upcoming, error: upcomingError }, { data: history, error: historyError }] = await Promise.all([
      supabase.from('deliveries').select('active_date').in('rider_id', riderIds).gte('active_date', today).neq('status', 'cancelled').order('active_date'),
      validatedDateSet.size
        ? supabase.from('deliveries').select('active_date').in('rider_id', riderIds).in('active_date', [...validatedDateSet]).order('active_date', { ascending: false })
        : Promise.resolve({ data: [], error: null }),
    ])
    if (upcomingError || historyError) throw new Error('Could not load your delivery dates.')
    availableDates = [...new Set([...(upcoming ?? []), ...(history ?? [])].flatMap((row) => row.active_date ? [row.active_date as string] : []))].sort().reverse()
  }

  const selectedDate = params.date && availableDates.includes(params.date)
    ? params.date
    : availableDates.findLast((date) => date >= today) ?? availableDates[0] ?? ''

  // Fetch all deliveries for the selected date (by rider_ids + by contractor_id for unassigned)
  let deliveries: any[] = []
  if (selectedDate) {
    const seen = new Set<string>()
    // 1. Deliveries assigned to this contractor's riders
    if (riderIds.length > 0) {
      const { data } = await supabase
        .from('deliveries')
        .select('id, customer_name, contact_1, contact_2, locality, delivery_verified_addresses(detail, locality, verified_at), address_pin_recheck, status, delivery_date, active_date, rescheduled_to, reschedule_requested_to, rider_id, index_no, qty, products, amount, payment_method, payment_juice, payment_cash, payment_bank, payment_status, notes, delivery_notes, client_response, created_at, latitude, longitude, delivery_sequence, sales_type, return_product, rte')
        .in('rider_id', riderIds)
        .eq('active_date', selectedDate)
        .order('customer_name', { ascending: true })
        .order('rte', { ascending: true })

      for (const d of data || []) {
        if (!seen.has(d.id)) {
          seen.add(d.id)
          deliveries.push(d)
        }
      }
    }
    // 2. Unassigned deliveries linked to this contractor
    const { data: unassigned } = await supabase
      .from('deliveries')
      .select('id, customer_name, contact_1, contact_2, locality, delivery_verified_addresses(detail, locality, verified_at), address_pin_recheck, status, delivery_date, active_date, rescheduled_to, reschedule_requested_to, rider_id, index_no, qty, products, amount, payment_method, payment_juice, payment_cash, payment_bank, payment_status, notes, delivery_notes, client_response, created_at, latitude, longitude, delivery_sequence, sales_type, return_product, rte')
      .eq('contractor_id', contractor.id)
      .eq('active_date', selectedDate)
      .is('rider_id', null)
      .order('customer_name', { ascending: true })
      .order('rte', { ascending: true })

    for (const d of unassigned || []) {
      if (!seen.has(d.id)) {
        seen.add(d.id)
        deliveries.push(d)
      }
    }
    deliveries = await filterRiderRound(deliveries, selectedDate)
    // Client name A-Z, then RTE (same order as the Results page and the rider PDF).
    deliveries.sort((a, b) => String(a.customer_name ?? '').localeCompare(String(b.customer_name ?? ''), undefined, { sensitivity: 'base' }) || compareRte((a as { rte?: string | null }).rte, (b as { rte?: string | null }).rte))
  }

  // Group by unique client to get correct counts
  const clientMap = new Map<string, { status: string }>()
  for (const d of deliveries) {
    // Keyed on the DUE day to match the filter - see riders/deliveries/page.tsx.
    const key = `${(d.customer_name || '').trim().toLowerCase()}|${(d.contact_1 || '').trim()}|${d.active_date || d.delivery_date}|${d.rider_id || ''}`
    if (!clientMap.has(key)) {
      clientMap.set(key, { status: d.status })
    }
  }
  const statusCounts: Record<string, number> = {}
  for (const [, v] of clientMap) {
    statusCounts[v.status] = (statusCounts[v.status] || 0) + 1
  }
  const uniqueClientCount = clientMap.size

  // If no validated dates, show a prompt to validate stock first
  if (availableDates.length === 0 || !selectedDate) {
    return (
      <ContractorMobileLayout
        profile={profile}
        companyName={contractor?.name}
        photoUrl={contractor?.photo_url}
        totalEarnings={0}
        riderCount={riders.length}
        isAlsoRider={!!contractorAsRider}
        hasPartners={contractor?.has_partners ?? false}
      >
        <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
          <div className="w-14 h-14 rounded-2xl bg-amber-500/10 flex items-center justify-center mb-4">
            <svg xmlns="http://www.w3.org/2000/svg" className="w-7 h-7 text-amber-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
            </svg>
          </div>
          <h3 className="text-sm font-bold text-foreground mb-1">Stock validation required</h3>
          <p className="text-xs text-muted-foreground max-w-[260px] leading-relaxed">
            Please validate your stock first before managing orders. Go to the Stock tab to confirm what you received.
          </p>
          <a
            href="/dashboard/contractors/stock"
            className="mt-5 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-foreground text-background text-xs font-semibold hover:opacity-90 transition-opacity"
          >
            Go to Stock
            <svg xmlns="http://www.w3.org/2000/svg" className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </a>
        </div>
      </ContractorMobileLayout>
    )
  }

  return (
      <ContractorMobileLayout
        profile={profile}
        companyName={contractor?.name}
        photoUrl={contractor?.photo_url}
        totalEarnings={0}
        riderCount={riders.length}
        isAlsoRider={!!contractorAsRider}
        hasPartners={contractor?.has_partners ?? false}
      >
        {!validatedDateSet.has(selectedDate) && <p className="mx-4 mt-4 rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground">Planned deliveries. Stock for this round has not been validated yet.</p>}
        <OrdersContent
          deliveries={deliveries}
        availableDates={availableDates}
        selectedDate={selectedDate}
        riders={riders}
        statusCounts={statusCounts}
        totalCount={uniqueClientCount}
        contractorId={contractor.id}
        contractorAsRiderId={contractorAsRider?.id || null}
        customTemplates={profile?.message_templates || null}
        riderJuicePolicies={riderJuicePolicies}
        readOnly={true}
      />
    </ContractorMobileLayout>
  )
}
