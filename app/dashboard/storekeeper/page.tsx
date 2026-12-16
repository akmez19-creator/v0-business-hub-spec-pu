import { planningDay } from '@/lib/planning-day'
import { loadRiderCarryover } from '@/lib/stock-carryover-data'
import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { StorekeeperModule } from '@/components/storekeeper/storekeeper-module'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export default async function StorekeeperPage() {
  const supabase = await createClient()
  const adminDb = createAdminClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

  const { data: profile } = await adminDb
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single()

  if (!profile || (profile.role !== 'storekeeper' && profile.role !== 'admin')) {
    redirect('/dashboard')
  }

  const [contractorResult, cashResult, shortageResult, riderResult, { planDay }] = await Promise.all([
    adminDb.from('contractors').select('id, name, photo_url').eq('is_active', true),
    adminDb.from('cash_collection_summary').select('contractor_id, delivery_date, pending_cash, pending_count').gt('pending_count', 0),
    adminDb.from('cash_collection_sessions').select('shortage').eq('status', 'short').gt('shortage', 0),
    adminDb.from('riders').select('id, contractor_id').eq('is_active', true),
    planningDay(adminDb),
  ])
  // A failed lookup must never be reported as a cleared balance.
  if (contractorResult.error || cashResult.error || riderResult.error) {
    return <p role="alert" className="p-4 text-amber-300">Store totals are unavailable. Refresh before settling a round.</p>
  }
  const contractors = contractorResult.data
  const cashSummary = cashResult.data
  const activeRiders = riderResult.data
  const outstanding = shortageResult.error ? null : (shortageResult.data ?? []).reduce((sum, row) => sum + Number(row.shortage), 0)

  // Build contractor cash totals from SUMMARY (no row limit issues)
  const contractorCashTotals = new Map<string, { pendingCash: number; pendingDates: Set<string> }>()
  for (const s of cashSummary || []) {
    if (!contractorCashTotals.has(s.contractor_id)) {
      contractorCashTotals.set(s.contractor_id, { pendingCash: 0, pendingDates: new Set() })
    }
    const c = contractorCashTotals.get(s.contractor_id)!
    c.pendingCash += Number(s.pending_cash || 0)
    c.pendingDates.add(s.delivery_date)
  }

  // RETURNS = THE VAN LOGIC (owner, 5 Nov), not "CMS rows ever": units that must come BACK to the store tonight from
  // each van (CMS + postponed not needed next round + not-taken + client items), minus what is already received.
  // Same loader as the Returns screen, so the dashboard figure and the van table never disagree.
  const carry = await loadRiderCarryover(adminDb, (activeRiders ?? []).map((r) => r.id as string), planDay)
  const contractorOfRider = new Map((activeRiders ?? []).map((r) => [r.id as string, r.contractor_id as string | null]))
  const cmsItems = carry
    .map((r) => ({ r, back: r.settledAt ? (r.validation?.pending ?? 0) : r.totals.toReturn }))
    .filter(({ back }) => back > 0)
    .map(({ r, back }) => {
      const cid = contractorOfRider.get(r.riderId) ?? ''
      const contractor = (contractors || []).find((c) => c.id === cid)
      return { id: r.riderId, delivery_date: planDay, contractor_id: cid, contractor_name: contractor?.name || r.riderName, contractor_photo_url: contractor?.photo_url || null, products: 'to hand back', qty: back, stock_verified: false }
    })

  // Build contractor list with cash totals
  const contractorList = (contractors || []).map(c => {
    const cashData = contractorCashTotals.get(c.id)
    return {
      id: c.id,
      name: c.name,
      photoUrl: c.photo_url || null,
      pendingCash: cashData?.pendingCash || 0,
      pendingDates: cashData?.pendingDates.size || 0,
    }
  }).filter(c => c.pendingCash > 0)

  return (
    <StorekeeperModule
      contractorCashTotals={contractorList}
      cmsItems={cmsItems}
      outstanding={outstanding}
    />
  )
}
