import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { loadRiderPay, mondayOf } from '@/lib/rider-pay'
import { loadContractorDues } from '@/lib/contractor-dues'
import { muToday } from '@/lib/business-date'
import { RiderPayContent } from '@/components/storekeeper/rider-pay-content'
import { RiderPayOverview, type DuesLine, type SettlementLine } from '@/components/storekeeper/rider-pay-overview'
import { cn } from '@/lib/utils'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Rider pay | AKMEZ Business Hub' }

/**
 * Storekeeper > Rider pay. "All together" (default, owner 5 Dec): every contractor's pay owed up to the last closed
 * week, his shortages still due and what to hand over, with Pay & settle (lib/rider-pay-actions.ts). "By week":
 * the week-by-week read-only view (owner, 16 Nov: "payment is done by week"). Figures from lib/rider-pay.ts, the
 * same rule Finance > Payments uses; dues from lib/contractor-dues.ts, the same as Shortages.
 */
export default async function RiderPayPage({ searchParams }: { searchParams: Promise<{ week?: string; view?: string }> }) {
  const params = await searchParams
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) redirect('/dashboard')

  const today = muToday()
  const [pay, duesMap] = await Promise.all([loadRiderPay(db), loadContractorDues(db, today)])
  const contractors = pay.contractors.filter((c) => c.orders > 0 || c.paidOut > 0 || (duesMap.get(c.contractorId)?.due ?? 0) > 0)
  const weeks = [...new Set(contractors.flatMap((c) => c.payWeeks.map((w) => w.monday)))].sort((a, b) => b.localeCompare(a))
  // The week to pay is the last one that is over; while a week is still running it stays reachable with the arrows.
  const currentMonday = mondayOf(today)
  const lastClosed = weeks.find((w) => w < currentMonday) ?? weeks[0] ?? currentMonday
  const byWeek = params.view === 'week' || !!params.week
  const requested = params.week && /^\d{4}-\d{2}-\d{2}$/.test(params.week) ? mondayOf(params.week) : null
  const week = requested && weeks.includes(requested) ? requested : lastClosed

  const tab = 'flex min-h-10 flex-1 items-center justify-center rounded-lg px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
  const tabs = (
    <nav aria-label="Rider pay view" className="flex gap-1 rounded-xl border border-border p-1">
      <Link href="/dashboard/storekeeper/rider-pay" aria-current={!byWeek ? 'page' : undefined} className={cn(tab, !byWeek ? 'bg-primary text-primary-foreground' : 'hover:bg-muted')}>All together</Link>
      <Link href="/dashboard/storekeeper/rider-pay?view=week" aria-current={byWeek ? 'page' : undefined} className={cn(tab, byWeek ? 'bg-primary text-primary-foreground' : 'hover:bg-muted')}>By week</Link>
    </nav>
  )

  if (byWeek) {
    return (
      <div className="flex flex-col">
        <div className="px-3 pt-3">{tabs}</div>
        <RiderPayContent contractors={contractors.filter((c) => c.orders > 0 || c.paidOut > 0)} weeks={weeks} week={week} currentMonday={currentMonday} liveFrom={pay.liveFrom} lastDay={pay.lastDay} unattributed={pay.unattributed} />
      </div>
    )
  }

  const dues: Record<string, DuesLine> = {}
  for (const [id, d] of duesMap) dues[id] = { cash: d.cash, juice: d.juiceTotal, settled: d.settled, due: d.due }
  const { data: recent } = await db.from('contractor_due_settlements').select('id, contractor_id, created_at, gross_pay, deducted, handed_over, pay_through, note, created_by').order('created_at', { ascending: false }).limit(15)
  const people = [...new Set((recent ?? []).map((s) => s.created_by).filter(Boolean))]
  const { data: profiles } = people.length ? await db.from('profiles').select('id, name').in('id', people) : { data: [] }
  const nameOf = new Map(pay.contractors.map((c) => [c.contractorId, c.name]))
  const byOf = new Map((profiles ?? []).map((p) => [p.id as string, p.name as string]))
  const settlements: SettlementLine[] = (recent ?? []).map((s) => ({
    id: s.id, name: nameOf.get(s.contractor_id) ?? 'Unknown contractor', at: s.created_at, gross: Number(s.gross_pay), deducted: Number(s.deducted),
    handedOver: Number(s.handed_over), through: s.pay_through, note: s.note, by: byOf.get(s.created_by) ?? null,
  }))

  return (
    <div className="flex flex-col gap-3 px-3 pb-28 pt-3">
      {tabs}
      {/* Owner, 5 Dec: "take all his payout" - Pay & settle covers EVERY week up to today, the running one included. */}
      <RiderPayOverview contractors={contractors} dues={dues} throughMonday={currentMonday} throughLabel={`today${pay.lastDay ? ` (results up to ${pay.lastDay.slice(8)}/${pay.lastDay.slice(5, 7)})` : ''}`} settlements={settlements} />
    </div>
  )
}
