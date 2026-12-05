import { createClient, createAdminClient } from '@/lib/supabase/server'
import { loadContractorBalance } from '@/lib/contractor-balance'
import { muToday } from '@/lib/business-date'
import { NextResponse } from 'next/server'
import { isPendingReattempt } from '@/lib/reschedule-stock'

export async function GET() {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // Get profile
  const { data: profile } = await supabase
    .from('profiles')
    .select('*, contractor_id')
    .eq('id', user.id)
    .single()

  if (!profile?.contractor_id) {
    return NextResponse.json({ balanceOwed: 0, activeDeliveries: 0, activeRiders: 0, riderCount: 0 })
  }

  // Get contractor
  const { data: contractor } = await supabase
    .from('contractors')
    .select('id')
    .eq('id', profile.contractor_id)
    .single()

  if (!contractor) {
    return NextResponse.json({ balanceOwed: 0, activeDeliveries: 0, activeRiders: 0, riderCount: 0 })
  }

  // Get riders under this contractor
  const { data: riders } = await supabase
    .from('riders')
    .select('id, is_active')
    .eq('contractor_id', contractor.id)

  const riderIds = riders?.map(r => r.id) || []
  const riderCount = riderIds.length
  const activeRiders = riders?.filter(r => r.is_active).length || 0

  if (riderIds.length === 0) {
    return NextResponse.json({ balanceOwed: 0, activeDeliveries: 0, activeRiders: 0, riderCount: 0 })
  }

  const { data: contractorFull } = await supabase
    .from('contractors')
    .select('rate_per_delivery, monthly_salary')
    .eq('id', contractor.id)
    .single()
  const monthlySalary = Number(contractorFull?.monthly_salary || 0)

  // Earned - payouts + adjustments, from the transactions (lib/contractor-balance.ts). The service client reads
  // contractor_due_settlements; every filter is this contractor's own id from his profile.
  const { balance: balanceBeforeSalary } = await loadContractorBalance(createAdminClient(), { contractorId: contractor.id, riderIds, rate: contractorFull?.rate_per_delivery ?? null })
  const balanceAfterSalary = Math.max(0, balanceBeforeSalary - monthlySalary)

  // Count active deliveries (DUE today, not delivered/nwd/cms)
  const today = muToday()
  const { data: activeRows } = await supabase
    .from('deliveries')
    // `delivery_date`/`rescheduled_to` are needed by `isPendingReattempt()`.
    .select('id, status, delivery_date, rescheduled_to')
    .in('rider_id', riderIds)
    // Open work DUE today, matching the contractor's own delivery and stock
    // screens. The earnings and balance figures above stay on `delivery_date`.
    .eq('active_date', today)
    // 'cms'/'nwd' are fetched then narrowed in JS: a rescheduled order keeps
    // the status of the attempt that failed, so filtering the open statuses in
    // SQL hid real outstanding stops from this count.
    .in('status', ['pending', 'assigned', 'picked_up', 'cms', 'nwd'])

  const openToday = (activeRows || []).filter(
    d => !['cms', 'nwd'].includes(d.status) || isPendingReattempt(d),
  )

  return NextResponse.json({
    balanceOwed: balanceBeforeSalary,
    balanceAfterSalary,
    monthlySalary,
    activeDeliveries: openToday.length,
    activeRiders,
    riderCount,
  })
}
