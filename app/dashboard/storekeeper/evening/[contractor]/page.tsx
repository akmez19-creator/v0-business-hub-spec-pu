import { loadClosingRound } from '@/lib/stock/earlier-orders'
import { EarlierOrderChecks } from '@/components/storekeeper/earlier-order-checks'
import { AI_AGENT_EMAIL } from '@/lib/inbox-ai-agent/contract'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { planningDay } from '@/lib/planning-day'
import { loadRiderCarryover } from '@/lib/stock-carryover-data'
import { ClipboardEdit, PackageCheck, Banknote, Smartphone, Check, ChevronRight, AlertTriangle } from 'lucide-react'
import { cn } from '@/lib/utils'

export const revalidate = 0

/**
 * THE EVENING FLOW FOR ONE CONTRACTOR (owner, 5 Nov). Tap a contractor on the dashboard and the storekeeper lands
 * here: 1) results of today's round still open -> update them with the rider; 2) van to settle (client items -
 * exchange / trade-in / refund - first); 3) cash to collect; 4) juice: transferred and collected, or ask the rider
 * for the transfer screenshot now. The first unfinished step is highlighted and is one tap away.
 */
export default async function EveningFlowPage({ params }: { params: Promise<{ contractor: string }> }) {
  const { contractor: contractorId } = await params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, approved').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) redirect('/dashboard')

  const today = muToday()
  const { planDay } = await planningDay(db)
  // The round being CLOSED = the contractor's last round before the day being planned: in the morning that is
  // yesterday (Jeffrey arrives with 1 open result from yesterday), in the evening it is today. Closing it -
  // results, then Settle van - is what starts his next round (Stock Out).
  const [{ data: contractor }, { data: riders }] = await Promise.all([
    db.from('contractors').select('id, name').eq('id', contractorId).single(),
    db.from('riders').select('id, name').eq('contractor_id', contractorId).eq('is_active', true),
  ])
  if (!contractor) redirect('/dashboard/storekeeper')
  const riderIds = (riders ?? []).map((r) => r.id as string)

  const { day: round, checks } = await loadClosingRound(db, contractorId, planDay, today, true)
  const [{ data: moneyRows }, carry] = await Promise.all([
    db.from('deliveries').select('payment_method, payment_cash, payment_juice, cash_collected, contractor_cash_counted_at, juice_collected, juice_transferred_at').eq('contractor_id', contractorId).eq('active_date', round).eq('status', 'delivered'),
    riderIds.length ? loadRiderCarryover(db, riderIds, planDay) : Promise.resolve([]),
  ])

  const openResults = checks.filter(row => row.kind === 'result' && row.active_date === round).length
  const canOpen = user.email?.toLowerCase() !== AI_AGENT_EMAIL && (profile.role === 'admin' || profile.approved === true)
  const vans = carry.filter((r) => r.totals.onHand > 0)
  const clientItems = vans.reduce((s, r) => s + r.lines.reduce((x, l) => x + (l.held.client_item ?? 0), 0), 0)
  const toReturn = vans.reduce((s, r) => s + r.totals.toReturn, 0)
  const vanPending = vans.reduce((s, r) => s + (r.settledAt ? (r.validation?.pending ?? 0) : r.totals.toReturn), 0)
  const vanSettled = vans.every((r) => !!r.settledAt)
  const cash = (moneyRows ?? []).filter((d) => Number(d.payment_cash) > 0)
  const cashTotal = cash.reduce((s, d) => s + Number(d.payment_cash || 0), 0)
  const cashCounted = cash.every((d) => d.contractor_cash_counted_at)
  const cashCollected = cash.every((d) => d.cash_collected)
  const juice = (moneyRows ?? []).filter((d) => Number(d.payment_juice) > 0)
  const juiceTotal = juice.reduce((s, d) => s + Number(d.payment_juice || 0), 0)
  const juiceTransferred = juice.length > 0 && juice.every((d) => d.juice_transferred_at)
  const juiceCollected = juice.length > 0 && juice.every((d) => d.juice_collected)

  const fmt = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
  const fmtShort = fmt
  const steps = [
    { key: 'results', icon: ClipboardEdit, title: 'Results of the round', done: openResults === 0, detail: openResults === 0 ? 'No rider results pending for this round.' : `${openResults} order${openResults > 1 ? 's' : ''} still without a result - update them with the rider before the van.`, href: `/dashboard/storekeeper/round/${contractorId}?date=${round}`, cta: openResults === 0 ? 'Review entries' : `Update ${openResults} result${openResults > 1 ? 's' : ''}` },
    { key: 'van', icon: PackageCheck, title: 'Van to settle', done: vans.length === 0 || (vanSettled && vanPending === 0), detail: vans.length === 0 ? 'Nothing on the van.' : `${vans.reduce((s, r) => s + r.totals.onHand, 0)} units on the van · keep ${vans.reduce((s, r) => s + r.totals.keep, 0)} · back ${toReturn}${clientItems ? ` · ${clientItems} client item${clientItems > 1 ? 's' : ''} (exchange / trade-in / refund) FIRST` : ''}${vanSettled ? ` · ${vanPending} still to tick in` : ' · not settled yet'}`, href: `/dashboard/storekeeper/stock-in?contractor=${contractorId}`, cta: vanSettled ? 'Count the returns in' : 'Settle the van' },
    { key: 'cash', icon: Banknote, title: 'Cash to collect', done: cash.length === 0 || cashCollected, detail: cash.length === 0 ? 'No cash today.' : `Rs ${cashTotal.toLocaleString()} cash from ${cash.length} deliveries · ${cashCollected ? 'collected' : cashCounted ? 'counted by the contractor - collect it' : 'not counted yet'}`, href: `/dashboard/storekeeper/cash-collection?date=${round}`, cta: cashCollected ? 'See cash' : 'Collect cash' },
    { key: 'juice', icon: Smartphone, title: 'Juice', done: juice.length === 0 || juiceCollected, detail: juice.length === 0 ? 'No juice today.' : juiceCollected ? `Rs ${juiceTotal.toLocaleString()} juice collected.` : juiceTransferred ? `Rs ${juiceTotal.toLocaleString()} transferred by the contractor - verify and collect.` : `Rs ${juiceTotal.toLocaleString()} juice NOT transferred yet - ask the rider for the MCB Juice transfer screenshot NOW, before he leaves.`, href: `/dashboard/storekeeper/juice-collection?date=${round}`, cta: juiceTransferred ? 'Verify juice' : 'Open juice', urgent: juice.length > 0 && !juiceTransferred },
    { key: 'load', icon: PackageCheck, title: `Load the next round (${fmtShort(planDay)})`, done: false, detail: vans.length && !vanSettled ? 'Opens after the van is settled: the kept units stay on, the store issues only the difference.' : 'Van settled - remove his stock for the next round.', href: `/dashboard/storekeeper/stock-out?contractor=${contractorId}`, cta: 'Open Stock Out', blockedBy: vans.length > 0 && !vanSettled ? 'van' : null },
  ]
  const current = steps.find((s) => !s.done && !('blockedBy' in s && s.blockedBy)) ?? null


  return (
    <div className="px-3 pb-24 pt-3 space-y-3">
      <div>
        <h1 className="text-xl font-bold">{contractor.name} · at the office</h1>
        <p className="text-sm text-muted-foreground">Closing the round of {fmt(round)} · {(riders ?? []).map((r) => r.name).join(', ')} · next round {fmt(planDay)}</p>
      </div>
      <p className="text-xs text-muted-foreground">Flow: results of the last round → Settle van (client items first; this is what starts his next round) → cash → juice → load the next round. The first unfinished step is highlighted; finish it, come back, continue.</p>

      <EarlierOrderChecks checks={checks} names={new Map([[contractorId, contractor.name]])} today={today} canOpen={canOpen} canDispatch={profile.role !== 'storekeeper'} />
      <ol className="space-y-2">
        {steps.map((s, i) => {
          const Icon = s.icon
          const active = current?.key === s.key
          return (
            <li key={s.key} className={cn('glass-card rounded-xl p-3', active && 'ring-2 ring-primary', s.done && 'opacity-80', 'blockedBy' in s && s.blockedBy && 'opacity-60')}>
              <div className="flex items-start gap-3">
                <div className={cn('mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full', s.done ? 'bg-emerald-500/15 text-emerald-500' : active ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground')}>
                  {s.done ? <Check className="h-4 w-4" aria-hidden="true" /> : <Icon className="h-4 w-4" aria-hidden="true" />}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{i + 1}. {s.title}{s.done && <span className="ml-2 text-[11px] font-medium text-emerald-500">done</span>}</p>
                  <p className={cn('mt-0.5 text-xs', 'urgent' in s && s.urgent ? 'font-semibold text-amber-500' : 'text-muted-foreground')}>
                    {'urgent' in s && s.urgent && <AlertTriangle className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />}{s.detail}
                  </p>
                  <Link href={s.href} className={cn('mt-2 inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium', active ? 'bg-primary text-primary-foreground' : 'border border-border text-foreground')}>
                    {s.cta}<ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </div>
              </div>
            </li>
          )
        })}
      </ol>

    </div>
  )
}
