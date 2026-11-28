import { SYSTEM_LIVE_FROM } from '@/lib/business-date'
import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { ContractorMobileLayout } from '@/components/contractor/mobile-layout'
import { ContractorRidersContent } from '@/components/contractor/riders-content'
import { NON_PAYOUT_FILTER } from '@/lib/types'

export default async function ContractorRidersPage() {
  const supabase = await createClient()
  const adminDb = createAdminClient()
  
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

  // Get profile
  const { data: profile } = await adminDb
    .from('profiles')
    .select('*, contractor_id')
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

  // Get ALL riders under this contractor
  const { data: allRiders } = await supabase
    .from('riders')
    .select('*')
    .eq('contractor_id', contractor.id)
    .order('name')

  const riders = allRiders || []
  const riderIds = riders.map(r => r.id)
  
  // Check if contractor also acts as rider
  // "You (as rider)" = the rider row LINKED to the contractor's own login - never by name. Hishaam's van is driven
  // by Kheyur under the rider name HISHAAM; a name match showed Kheyur as "You" (4 Nov).
  const contractorAsRider = riders.find(r => r.profile_id && r.profile_id === contractor.profile_id) || null

  // Get deliveries for all riders (last 30 days)
  const thirtyDaysAgo = new Date()
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30)
  
  let allDeliveries: any[] = []
  if (riderIds.length > 0) {
    const { data } = await supabase
      .from('deliveries')
      .select('*')
      .in('rider_id', riderIds)
      .gte('delivery_date', thirtyDaysAgo.toISOString().split('T')[0])
    allDeliveries = data || []
  }

  // Get payment settings for riders
  const { data: paymentSettings } = await supabase
    .from('rider_payment_settings')
    .select('*')
    .in('rider_id', riderIds.length > 0 ? riderIds : ['no-riders'])

  // Get delivered for earnings with monthly breakdown
  const now = new Date()
  const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0]
  const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1).toISOString().split('T')[0]
  const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0).toISOString().split('T')[0]

  let lifetimeDeliveries: any[] = []
  if (riderIds.length > 0) {
    const { data } = await supabase
      .from('deliveries')
      .select('rider_id, customer_name, contact_1, delivery_date')
      .in('rider_id', riderIds)
      .eq('status', 'delivered')
      // System live from SYSTEM_LIVE_FROM (owner, 4 Nov): trial rounds before it are not owed, so "Last" and
      // "Owed" start there too.
      .gte('delivery_date', SYSTEM_LIVE_FROM)
      .not('sales_type', 'in', NON_PAYOUT_FILTER)
    lifetimeDeliveries = data || []
  }

  // Get payouts already made to each rider
  let riderPayouts: any[] = []
  if (riderIds.length > 0) {
    const { data } = await supabase
      .from('payment_transactions')
      .select('recipient_id, amount, created_at, description')
      .eq('recipient_type', 'rider')
      .eq('transaction_type', 'payout')
      .in('recipient_id', riderIds)
      .order('created_at', { ascending: false })
    riderPayouts = data || []
  }

  // Days worked by PER-DAY riders (Kheyur under Hishaam): marked days + any day he had orders or results.
  let workDays: { rider_id: string; work_date: string; status?: string; adjustment_amount?: number | null; adjustment_note?: string | null }[] = []
  if (riderIds.length > 0) {
    const { data } = await createAdminClient().from('rider_work_days').select('rider_id, work_date, status, adjustment_amount, adjustment_note').in('rider_id', riderIds).gte('work_date', SYSTEM_LIVE_FROM)
    workDays = (data || []) as { rider_id: string; work_date: string; status?: string; adjustment_amount?: number | null; adjustment_note?: string | null }[]
  }
  // Per day: present = full rate, half_day = half, absent = 0; a day with orders/results but no record = present.
  // Each day may carry an adjustment (+ bonus / - deduction) entered by the contractor.
  const dayPay = (riderId: string, rate: number, from?: string, to?: string) => {
    const byDay = new Map<string, { status: string; adj: number }>()
    for (const d of lifetimeDeliveries) if (d.rider_id === riderId && d.delivery_date) byDay.set(String(d.delivery_date).slice(0, 10), { status: 'present', adj: 0 })
    for (const w of workDays) if (w.rider_id === riderId) byDay.set(String(w.work_date).slice(0, 10), { status: w.status ?? 'present', adj: Number(w.adjustment_amount ?? 0) })
    let days = 0, amount = 0
    for (const [day, v] of byDay) {
      if ((from && day < from) || (to && day > to)) continue
      const factor = v.status === 'present' ? 1 : v.status === 'half_day' ? 0.5 : 0
      if (factor > 0) days += factor
      amount += factor * rate + v.adj
    }
    return { days, amount }
  }

  // Calculate rider stats
  const riderStats = riders.map(rider => {
    const riderDeliveries = allDeliveries.filter(d => d.rider_id === rider.id)
    const total = riderDeliveries.length
    const delivered = riderDeliveries.filter(d => d.status === 'delivered').length
    const failed = riderDeliveries.filter(d => ['nwd', 'cms'].includes(d.status)).length
    const pending = riderDeliveries.filter(d => ['assigned', 'picked_up'].includes(d.status)).length
    const rate = total > 0 ? Math.round((delivered / total) * 100) : 0
    const rating = total > 0 ? Math.min(5, Math.max(1, Math.round(rate / 20))) : 0

    const paymentSetting = paymentSettings?.find(p => p.rider_id === rider.id)
    const perDeliveryRate = Number(paymentSetting?.per_delivery_rate || 90)
    const isDaily = paymentSetting?.payment_type === 'daily'
    const dailyRate = Number(paymentSetting?.daily_rate || 0)

    // Compute unique deliveries and earnings (lifetime, this month, last month)
    const rLifetime = lifetimeDeliveries.filter(d => d.rider_id === rider.id)
    const seen = new Set<string>()
    for (const d of rLifetime) {
      seen.add(`${(d.customer_name || '').trim().toLowerCase()}|${(d.contact_1 || '').trim()}|${d.delivery_date}`)
    }
    const lifetimeUniqueDelivered = seen.size
    const lifetimePay = dayPay(rider.id, dailyRate)
    const lifetimeDays = lifetimePay.days
    const lifetimeEarnings = isDaily ? lifetimePay.amount : lifetimeUniqueDelivered * perDeliveryRate

    // This month
    const thisMonthRows = rLifetime.filter(d => d.delivery_date >= thisMonthStart)
    const thisMonthSeen = new Set<string>()
    for (const d of thisMonthRows) thisMonthSeen.add(`${(d.customer_name || '').trim().toLowerCase()}|${(d.contact_1 || '').trim()}|${d.delivery_date}`)
    const thisMonthDelivered = thisMonthSeen.size
    const thisMonthPay = dayPay(rider.id, dailyRate, thisMonthStart)
    const thisMonthDays = thisMonthPay.days
    const thisMonthEarnings = isDaily ? thisMonthPay.amount : thisMonthDelivered * perDeliveryRate

    // Last month
    const lastMonthRows = rLifetime.filter(d => d.delivery_date >= lastMonthStart && d.delivery_date <= lastMonthEnd)
    const lastMonthSeen = new Set<string>()
    for (const d of lastMonthRows) lastMonthSeen.add(`${(d.customer_name || '').trim().toLowerCase()}|${(d.contact_1 || '').trim()}|${d.delivery_date}`)
    const lastMonthDelivered = lastMonthSeen.size
    const lastMonthPay = dayPay(rider.id, dailyRate, lastMonthStart, lastMonthEnd)
    const lastMonthDays = lastMonthPay.days
    const lastMonthEarnings = isDaily ? lastMonthPay.amount : lastMonthDelivered * perDeliveryRate

    // Payouts received
    const rPayouts = riderPayouts.filter(p => p.recipient_id === rider.id)
    const totalPaidOut = rPayouts.reduce((s: number, p: any) => s + Number(p.amount || 0), 0)

    return {
      ...rider,
      total,
      delivered,
      failed,
      pending,
      rate,
      rating,
      paymentType: paymentSetting?.payment_type || 'per_delivery',
      dailyRate,
      lifetimeDays,
      thisMonthDays,
      lastMonthDays,
      workDays: workDays.filter((w) => w.rider_id === rider.id).map((w) => ({ date: String(w.work_date).slice(0, 10), status: w.status ?? 'present', adjustment: Number(w.adjustment_amount ?? 0), note: w.adjustment_note ?? null })),
      deliveryDays: [...new Set(lifetimeDeliveries.filter((d) => d.rider_id === rider.id && d.delivery_date).map((d) => String(d.delivery_date).slice(0, 10)))],
      perDeliveryRate,
      walletBalance: lifetimeEarnings - totalPaidOut,
      lifetimeEarnings,
      totalPaidOut,
      lifetimeUniqueDelivered,
      thisMonthEarnings,
      thisMonthDelivered,
      lastMonthEarnings,
      lastMonthDelivered,
      recentPayouts: rPayouts.slice(0, 5),
      isContractor: contractorAsRider?.id === rider.id,
      juicePolicy: (rider as any).juice_policy || 'rider',
    }
  })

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
      <ContractorRidersContent
        riders={riderStats}
        contractorAsRider={contractorAsRider}
        totalDeliveries={allDeliveries.length}
      />
    </ContractorMobileLayout>
  )
}
