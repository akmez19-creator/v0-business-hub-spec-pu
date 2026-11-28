import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { PaymentsOverview } from '@/components/deliveries/payments-overview'
import { loadRiderPay } from '@/lib/rider-pay'
import { muToday } from '@/lib/business-date'

export default async function PaymentsPage() {
  const supabase = await createClient()
  const adminDb = createAdminClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

  const { data: profile } = await adminDb
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single()

  if (!profile || !['admin', 'manager'].includes(profile.role)) {
    redirect('/dashboard')
  }

  // Fetch riders
  const { data: riders } = await adminDb
    .from('riders')
    .select('id, name, phone, contractor_id')
    .eq('is_active', true)
    .order('name')

  // Fetch contractors with their rate and pay type
  const { data: contractors } = await adminDb
    .from('contractors')
    .select('id, name, phone, email, rate_per_delivery, pay_type, monthly_salary')
    .eq('is_active', true)
    .order('name')

  // Deliveries, earnings and what is owed come from the one shared rule (lib/rider-pay.ts): the same figures
  // the storekeeper's Rider pay screen shows. This page used to read every delivered order in a single
  // request, which the API cuts at 1,000 rows, so it counted 937 November deliveries where 1,494 were made.
  const pay = await loadRiderPay(adminDb)
  const payOf = new Map(pay.contractors.map((c) => [c.contractorId, c]))
  const thisMonthKey = muToday().slice(0, 7)
  const [year, month] = thisMonthKey.split('-').map(Number)
  const lastMonthKey = month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`

  const contractorDeliveryCounts: Record<string, number> = {}
  const contractorThisMonthCounts: Record<string, number> = {}
  const contractorLastMonthCounts: Record<string, number> = {}
  const contractorRateMap: Record<string, number> = {}
  const contractorEarnings: Record<string, number> = {}
  const contractorThisMonthEarnings: Record<string, number> = {}
  const contractorLastMonthEarnings: Record<string, number> = {}
  const contractorMonthlySalary: Record<string, number> = {}
  const contractorPaidOut: Record<string, number> = {}
  const contractorOwed: Record<string, number> = {}

  for (const c of contractors || []) {
    const p = payOf.get(c.id)
    const thisMonth = p?.months.find((m) => m.month === thisMonthKey)
    const lastMonth = p?.months.find((m) => m.month === lastMonthKey)
    contractorRateMap[c.id] = p?.rate ?? 0
    contractorMonthlySalary[c.id] = p?.salary ?? 0
    contractorDeliveryCounts[c.id] = p?.deliveries ?? 0
    contractorThisMonthCounts[c.id] = thisMonth?.deliveries ?? 0
    contractorLastMonthCounts[c.id] = lastMonth?.deliveries ?? 0
    contractorEarnings[c.id] = p?.value ?? 0
    contractorThisMonthEarnings[c.id] = thisMonth?.value ?? 0
    contractorLastMonthEarnings[c.id] = lastMonth?.value ?? 0
    contractorPaidOut[c.id] = p?.paidOut ?? 0
    contractorOwed[c.id] = p?.toPay ?? 0
  }

  // Fetch all admin transactions for history
  const { data: recentTransactions } = await adminDb
    .from('payment_transactions')
    .select('*, wallets (owner_type, owner_id)')
    .order('created_at', { ascending: false })
    .limit(50)

  // Fetch contractor wallets
  const { data: wallets } = await adminDb
    .from('wallets')
    .select('*')
    .eq('owner_type', 'contractor')

  const contractorWallets: Record<string, any> = {}
  for (const wallet of wallets || []) {
    contractorWallets[wallet.owner_id] = wallet
  }

  // Fetch pending/approved contractor withdrawal requests
  const { data: withdrawalRequests } = await adminDb
    .from('payout_requests')
    .select('*')
    .eq('requester_type', 'contractor')
    .in('status', ['pending', 'approved'])
    .order('requested_at', { ascending: false })

  // Summary totals: each card is the sum of its column in the table below.
  const sum = (values: Record<string, number>) => Object.values(values).reduce((s, v) => s + v, 0)
  const totalContractorEarnings = sum(contractorEarnings)
  const totalContractorPaidOut = sum(contractorPaidOut)
  const totalContractorOwed = sum(contractorOwed)
  const totalThisMonth = sum(contractorThisMonthEarnings)
  const totalLastMonth = sum(contractorLastMonthEarnings)

  // Count riders per contractor
  const ridersPerContractor: Record<string, number> = {}
  for (const r of riders || []) {
    if (r.contractor_id) {
      ridersPerContractor[r.contractor_id] = (ridersPerContractor[r.contractor_id] || 0) + 1
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Payments & Wallets</h1>
        <p className="text-muted-foreground">Contractor earnings auto-calculated from delivered orders. Record payouts when contractors are paid.</p>
      </div>

      <PaymentsOverview
        contractors={contractors || []}
        contractorWallets={contractorWallets}
        contractorRateMap={contractorRateMap}
        contractorMonthlySalary={contractorMonthlySalary}
        contractorEarnings={contractorEarnings}
        contractorThisMonthEarnings={contractorThisMonthEarnings}
        contractorLastMonthEarnings={contractorLastMonthEarnings}
        contractorPaidOut={contractorPaidOut}
        contractorOwed={contractorOwed}
        contractorDeliveryCounts={contractorDeliveryCounts}
        contractorThisMonthCounts={contractorThisMonthCounts}
        contractorLastMonthCounts={contractorLastMonthCounts}
        ridersPerContractor={ridersPerContractor}
        recentTransactions={recentTransactions || []}
        totalContractorEarnings={totalContractorEarnings}
        totalContractorPaidOut={totalContractorPaidOut}
        totalContractorOwed={totalContractorOwed}
        totalThisMonth={totalThisMonth}
        totalLastMonth={totalLastMonth}
        withdrawalRequests={withdrawalRequests || []}
      />
    </div>
  )
}
