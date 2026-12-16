import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { filterRiderRound } from '@/lib/rider-round-roster'
import { RiderMobileLayout } from '@/components/rider/mobile-layout'
import { OrdersContent } from '@/components/orders/orders-content'

export default async function RiderOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; status?: string }>
}) {
  const params = await searchParams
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

  // Calculate XP and level
  const { count: totalDelivered } = await supabase
    .from('deliveries')
    .select('*', { count: 'exact', head: true })
    .eq('rider_id', rider.id)
    .eq('status', 'delivered')

  const deliveryCount = totalDelivered || 0
  const level = Math.floor(deliveryCount / 50) + 1
  const xpInCurrentLevel = deliveryCount % 50

  // Get available dates (last 60 days)
  const sixtyDaysAgo = new Date()
  sixtyDaysAgo.setDate(sixtyDaysAgo.getDate() - 60)

  const { data: dateRows } = await supabase
    .from('deliveries')
    .select('active_date')
    .eq('rider_id', rider.id)
    // Days on which work is DUE, so a day that exists only because orders were
    // rescheduled onto it still appears in the picker. Reschedules run as far
    // out as 12 Sep, and there is deliberately no upper bound so a future
    // re-attempt day is reachable rather than silently absent.
    .gte('active_date', sixtyDaysAgo.toISOString().split('T')[0])
    .neq('status', 'cancelled')
    .order('active_date', { ascending: false })

  const dateSet = new Set<string>()
  for (const row of dateRows || []) {
    if (row.active_date) dateSet.add(row.active_date)
  }
  const availableDates = Array.from(dateSet).sort().reverse()

  // Selected date
  const today = muToday()
  const selectedDate = params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date) && new Date(`${params.date}T00:00:00Z`).toJSON()?.slice(0, 10) === params.date
    ? params.date
    : availableDates.findLast((date) => date >= today) ?? availableDates[0] ?? today
  if (!availableDates.includes(selectedDate)) availableDates.push(selectedDate)
  availableDates.sort().reverse()

  // Fetch all deliveries for the selected date
  const { data, error } = await supabase
    .from('deliveries')
    .select('id, customer_name, contact_1, contact_2, locality, delivery_verified_addresses(detail, locality, verified_at), address_pin_recheck, status, delivery_date, active_date, rescheduled_to, reschedule_requested_to, rider_id, index_no, qty, products, amount, payment_method, payment_juice, payment_cash, payment_bank, payment_status, notes, delivery_notes, client_response, created_at, latitude, longitude, delivery_sequence, sales_type, return_product')
    .eq('rider_id', rider.id)
    .eq('active_date', selectedDate)
    .order('locality', { ascending: true })
    .order('created_at', { ascending: true })

  if (error) throw new Error('Could not load your delivery round.')
  const deliveries = await filterRiderRound(data ?? [], selectedDate)

  // Group by unique client to get correct counts
  const clientMap = new Map<string, { status: string }>()
  for (const d of deliveries) {
    // Keyed on the DUE day to match the filter above: a client with one order
    // rescheduled onto this day and one fresh order is a single stop, and
    // keying on `delivery_date` would count them as two.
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

  return (
    <RiderMobileLayout
      profile={profile}
      level={level}
      xp={xpInCurrentLevel}
      xpToNextLevel={50}
    >
      <div className="px-4 py-4">
        <OrdersContent
          deliveries={deliveries}
          availableDates={availableDates}
          selectedDate={selectedDate}
          riders={[{ id: rider.id, name: rider.name }]}
          statusCounts={statusCounts}
          totalCount={uniqueClientCount}
          customTemplates={profile?.message_templates || null}
          riderJuicePolicies={{ [rider.id]: rider.juice_policy || 'rider' }}
        />
      </div>
    </RiderMobileLayout>
  )
}
