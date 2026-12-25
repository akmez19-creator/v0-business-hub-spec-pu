import { redirect } from 'next/navigation'
import { muToday } from '@/lib/business-date'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { loadMapRegionOrders } from '@/lib/map-region-order.server'
import { filterRiderRound, findRiderMapDate } from '@/lib/rider-round-roster'
import { RiderMobileLayout } from '@/components/rider/mobile-layout'
import { MapPageContent } from '@/app/dashboard/contractors/map/map-content'

export default async function RiderMapPage() {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single()

  if (!profile) redirect('/auth/login')

  // Get rider record
  let rider = null
  const { data: riderByProfile } = await supabase
    .from('riders')
    .select('*')
    .eq('profile_id', user.id)
    .single()

  if (riderByProfile) {
    rider = riderByProfile
  } else if (profile?.rider_id) {
    const { data: riderById } = await supabase
      .from('riders')
      .select('*')
      .eq('id', profile.rider_id)
      .single()
    rider = riderById
  }

  if (!rider) {
    return (
      <div className="flex items-center justify-center h-64">
        <p className="text-muted-foreground">Rider profile not found</p>
      </div>
    )
  }

  // Calculate XP and level for layout
  const { count: totalDelivered } = await supabase
    .from('deliveries')
    .select('*', { count: 'exact', head: true })
    .eq('rider_id', rider.id)
    .eq('status', 'delivered')

  const deliveryCount = totalDelivered || 0
  const level = Math.floor(deliveryCount / 50) + 1
  const xpInCurrentLevel = deliveryCount % 50

  const roundDate = await findRiderMapDate(supabase, [rider.id], muToday())
  const { data, error } = await supabase
    .from('deliveries')
    .select('id, customer_name, contact_1, locality, rte, products, qty, amount, status, rider_id, latitude, longitude, delivery_notes, client_response, delivery_date, active_date, rescheduled_to, location_flagged, client_lat, client_lng, location_source, address_pin_recheck, delivery_verified_addresses(detail, locality, verified_at), sales_type, return_product, is_modified, modification_count, delivered_at')
    .eq('rider_id', rider.id)
    .eq('active_date', roundDate)
    .order('delivery_sequence', { ascending: true })
  if (error) throw new Error('Could not load your delivery map.')
  const deliveries = await filterRiderRound(data ?? [], roundDate)
  // Match the contractor's paper only for this login's visible round.
  // Riders without a contractor keep their usual map without a sheet lookup.
  const regionOrders = rider.contractor_id && deliveries.length
    ? await loadMapRegionOrders(createAdminClient(), roundDate, rider.contractor_id, deliveries)
    : undefined
  const riderMap = { [rider.id]: rider.name }

  return (
    <RiderMobileLayout
      profile={profile}
      level={level}
      xp={xpInCurrentLevel}
      xpToNextLevel={50}
    >
      <MapPageContent
        deliveries={deliveries}
        regionOrders={regionOrders}
        riderMap={riderMap}
        deliveryDate={roundDate}
        apiKey={process.env.MAPBOX_TOKEN || ''}
        userName={profile.name || rider.name || 'Rider'}
        userPhoto={rider.photo_url || null}
        riderJuicePolicies={{ [rider.id]: rider.juice_policy || 'rider' }}
      />
    </RiderMobileLayout>
  )
}
