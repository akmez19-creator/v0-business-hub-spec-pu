import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { cn } from '@/lib/utils'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Rounds | AKMEZ Business Hub' }

const fmtRs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`
const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })

/**
 * Storekeeper > Rounds (owner, 5 Dec: a storekeeper module to open the overview of any contractor's round).
 * One day, every contractor: what is still to close, delivered, cash, CMS and the store's count, each card
 * opening that contractor's Adjust round sheet on the same day.
 */
export default async function StorekeeperRoundsPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const sp = await searchParams
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) redirect('/dashboard')

  const today = muToday()
  const since = new Date(Date.now() - 21 * 86400000).toISOString().slice(0, 10)
  const { data: dayRows } = await db.from('cash_collection_sessions').select('collection_date').gte('collection_date', since).lte('collection_date', today)
  const days = [...new Set([today, ...(dayRows ?? []).map((d) => d.collection_date as string)])].sort().reverse()
  const day = sp.date && /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : days.find((d) => d < today) ?? today
  if (!days.includes(day)) days.push(day)
  days.sort().reverse()
  const i = days.indexOf(day)

  const { data: riders } = await db.from('riders').select('id, contractor_id')
  const contractorOf = new Map((riders ?? []).map((r) => [r.id as string, r.contractor_id as string | null]))
  const { data: contractors } = await db.from('contractors').select('id, name, is_active').order('name')

  const orders: { rider_id: string | null; status: string; payment_method: string | null; amount: number | string | null }[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('deliveries').select('rider_id, status, payment_method, amount').eq('active_date', day).neq('status', 'cancelled').not('rider_id', 'is', null).range(from, from + 999)
    if (error) throw new Error('Could not read the round')
    orders.push(...(data ?? []))
    if ((data?.length ?? 0) < 1000) break
  }
  const { data: counts } = await db.from('cash_collection_sessions').select('contractor_id, expected_cash, collected_cash').eq('collection_date', day)
  const countOf = new Map((counts ?? []).map((c) => [c.contractor_id as string, { expected: Number(c.expected_cash || 0), counted: Number(c.collected_cash || 0) }]))

  type Row = { id: string; name: string; total: number; open: number; delivered: number; cash: number; cms: number }
  const rows = new Map<string, Row>()
  for (const o of orders) {
    const cid = o.rider_id ? contractorOf.get(o.rider_id) : null
    if (!cid) continue
    const r = rows.get(cid) ?? { id: cid, name: '', total: 0, open: 0, delivered: 0, cash: 0, cms: 0 }
    r.total++
    if (o.status === 'pending' || o.status === 'assigned') r.open++
    else if (o.status === 'delivered') { r.delivered++; if (o.payment_method === 'cash') r.cash += Number(o.amount || 0) }
    else if (o.status === 'cms' || o.status === 'nwd') r.cms++
    rows.set(cid, r)
  }
  const list = (contractors ?? [])
    .filter((c) => rows.has(c.id) || countOf.has(c.id))
    .map((c) => ({ ...(rows.get(c.id) ?? { id: c.id, total: 0, open: 0, delivered: 0, cash: 0, cms: 0 }), name: c.name as string, count: countOf.get(c.id) ?? null }))
    .sort((a, b) => b.open - a.open || (a.count && a.count.counted < a.count.expected ? -1 : 0) - (b.count && b.count.counted < b.count.expected ? -1 : 0) || a.name.localeCompare(b.name))
  const others = (contractors ?? []).filter((c) => c.is_active && !rows.has(c.id) && !countOf.has(c.id))

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-4 px-3 py-4">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-bold">Rounds</h1>
        <p className="text-sm leading-relaxed text-muted-foreground text-pretty">Every contractor&apos;s round for one day. Open one to see its sheet in printed order, fix a result, and compare the cash with the store&apos;s count.</p>
      </header>

      <nav aria-label="Round day" className="flex items-center justify-between rounded-xl border border-border px-2 py-2">
        {i < days.length - 1 ? <Link href={`/dashboard/storekeeper/round?date=${days[i + 1]}`} className="flex size-11 items-center justify-center rounded-lg hover:bg-muted" aria-label="Earlier day"><ChevronLeft className="size-5" aria-hidden="true" /></Link> : <span className="size-11" />}
        <div className="text-center">
          <p className="font-semibold">{fmtDay(day)}</p>
          <p className="text-[11px] text-muted-foreground">{list.length} contractors · {list.reduce((s, r) => s + r.open, 0)} orders to close</p>
        </div>
        {i > 0 ? <Link href={`/dashboard/storekeeper/round?date=${days[i - 1]}`} className="flex size-11 items-center justify-center rounded-lg hover:bg-muted" aria-label="Later day"><ChevronRight className="size-5" aria-hidden="true" /></Link> : <span className="size-11" />}
      </nav>

      {list.length === 0 ? (
        <p className="rounded-xl border border-border px-4 py-8 text-center text-sm text-muted-foreground">No round on {fmtDay(day)}.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.map((r) => {
            const diff = r.count ? r.count.counted - r.count.expected : 0
            return (
              <li key={r.id}>
                <Link href={`/dashboard/storekeeper/round/${r.id}?date=${day}`} className={cn('flex flex-col gap-2 rounded-xl border px-4 py-3 transition-colors hover:bg-muted/40', r.open > 0 ? 'border-amber-500/40' : diff < 0 ? 'border-red-500/30' : 'border-border')}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-semibold">{r.name}</span>
                    <span className={cn('text-xs font-medium', r.open > 0 ? 'text-amber-500' : 'text-emerald-500')}>{r.open > 0 ? `${r.open} to close` : 'All closed'}</span>
                  </div>
                  <div className="grid grid-cols-4 gap-2 text-center text-xs">
                    <div><p className="font-semibold tabular-nums text-emerald-500">{r.delivered}/{r.total}</p><p className="text-[10px] text-muted-foreground">Delivered</p></div>
                    <div><p className="font-semibold tabular-nums text-amber-500">{fmtRs(r.cash)}</p><p className="text-[10px] text-muted-foreground">Cash</p></div>
                    <div><p className="font-semibold tabular-nums text-red-500">{r.cms}</p><p className="text-[10px] text-muted-foreground">CMS</p></div>
                    <div>
                      <p className={cn('font-semibold tabular-nums', !r.count ? 'text-muted-foreground' : diff < 0 ? 'text-red-500' : diff > 0 ? 'text-sky-500' : 'text-emerald-500')}>
                        {!r.count ? '—' : diff === 0 ? 'Matched' : `${diff < 0 ? '-' : '+'}${fmtRs(Math.abs(diff))}`}
                      </p>
                      <p className="text-[10px] text-muted-foreground">{r.count ? 'Store count' : 'Not counted'}</p>
                    </div>
                  </div>
                </Link>
              </li>
            )
          })}
        </ul>
      )}

      {others.length > 0 && (
        <section aria-labelledby="others-title" className="flex flex-col gap-2">
          <h2 id="others-title" className="px-1 text-xs font-semibold text-muted-foreground">No round on this day</h2>
          <div className="flex flex-wrap gap-1.5">
            {others.map((c) => (
              <Link key={c.id} href={`/dashboard/storekeeper/round/${c.id}`} className="flex min-h-9 items-center rounded-full border border-border px-3 text-xs text-muted-foreground hover:bg-muted">{c.name}</Link>
            ))}
          </div>
        </section>
      )}
    </main>
  )
}
