import { redirect } from 'next/navigation'
import { muToday } from '@/lib/business-date'
import { filterRiderRound, findRiderMapDate } from '@/lib/rider-round-roster'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { loadMapRegionOrders } from '@/lib/map-region-order.server'
import { MapPageContent } from './map-content'

export default async function ContractorMapPage() {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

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

  if (!contractor) {
    return (
      <div className="flex items-center justify-center h-screen bg-black">
        <p className="text-white/50">Contractor profile not found</p>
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
  const riderMap = Object.fromEntries(riders.map(r => [r.id, r.name]))
  const riderJuicePolicies: Record<string, string> = Object.fromEntries(riders.map(r => [r.id, (r as any).juice_policy || 'rider']))

  // Find the rider that matches the contractor (contractor is also a rider)
  const contractorAsRider = riders.find(r => (r as { profile_id?: string | null }).profile_id && (r as { profile_id?: string | null }).profile_id === contractor.profile_id)

  const roundDate = await findRiderMapDate(supabase, riderIds, muToday())
  const dayOrders = () => supabase.from('deliveries')
    .select('id, customer_name, contact_1, contact_2, locality, rte, products, qty, amount, status, rider_id, latitude, longitude, delivery_notes, client_response, delivery_date, active_date, rescheduled_to, location_flagged, client_lat, client_lng, location_source, address_pin_recheck, delivery_verified_addresses(detail, locality, verified_at), sales_type, return_product, is_modified, modification_count, delivered_at, pending_modification_id, rider_priority, rider_remarks')
    .eq('active_date', roundDate)
  const [assigned, unassigned] = await Promise.all([
    riderIds.length ? dayOrders().in('rider_id', riderIds).order('delivery_sequence') : Promise.resolve({ data: [], error: null }),
    dayOrders().eq('contractor_id', contractor.id).is('rider_id', null),
  ])
  if (assigned.error || unassigned.error) throw new Error('Could not load your delivery map.')
  const deliveries = await filterRiderRound([...(assigned.data ?? []), ...(unassigned.data ?? [])], roundDate)

  const [regionOrders, { data: companySettings }] = await Promise.all([
    loadMapRegionOrders(createAdminClient(), roundDate, contractor.id, deliveries),
    supabase.from('company_settings').select('warehouse_name, warehouse_lat, warehouse_lng').limit(1).single(),
  ])

  return (
    <MapPageContent
      deliveries={deliveries}
      regionOrders={regionOrders}
      riderMap={riderMap}
      deliveryDate={roundDate}
      apiKey={process.env.MAPBOX_TOKEN || ''}
      userName={contractor.name || profile.name || contractor.company_name || 'Driver'}
      userPhoto={contractor.photo_url || profile.avatar_url || null}
      warehouseLat={companySettings?.warehouse_lat || null}
      warehouseLng={companySettings?.warehouse_lng || null}
      warehouseName={companySettings?.warehouse_name || 'Warehouse'}
      customTemplates={profile.message_templates || null}
      defaultRiderId={contractorAsRider?.id || null}
      riderJuicePolicies={riderJuicePolicies}
      deviceType={contractor.device_type || 'apple'}
    />
  )
}
