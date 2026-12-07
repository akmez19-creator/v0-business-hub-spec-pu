import Link from 'next/link'
import { redirect } from 'next/navigation'
import { AlertTriangle } from 'lucide-react'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { ShortageCalendar } from '@/components/contractor/shortage-calendar'
import { cn } from '@/lib/utils'
import { loadContractorDues } from '@/lib/contractor-dues'
import { SettleThroughForm, type ClearedRow } from '@/components/storekeeper/settle-through-form'
import { muToday } from '@/lib/business-date'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Shortages | AKMEZ Business Hub' }

const fmtRs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`

/**
 * Storekeeper > Shortages (owner, 5 Dec: "as storekeeper need to have full visibility"). Every contractor's
 * cash shortages as counted by the store, all months, most owed first; the same calendar the contractor sees.
 * Shortages are settled from Storekeeper > Rider pay (Pay & settle); surpluses are not netted.
 */
export default async function StorekeeperShortagesPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { c } = await searchParams
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) redirect('/dashboard')

  const { data: contractors } = await db.from('contractors').select('id, name')
  const nameOf = new Map((contractors ?? []).map((k) => [k.id as string, k.name as string]))
  const today = muToday()
  // Same rule as Rider pay (lib/contractor-dues.ts): settlements made with Pay & settle are taken off the total.
  const dues = await loadContractorDues(db, today)
  const summary = [...dues.entries()].map(([id, d]) => ({ id, name: nameOf.get(id) ?? 'Unknown contractor', ...d }))
    .filter((s) => s.days > 0 || s.due > 0 || s.through.cash || s.through.juice).sort((a, b) => b.due - a.due || b.gross - a.gross)
  const total = summary.reduce((s, x) => s + x.due, 0)
  const selected = summary.find((s) => s.id === c) ?? summary[0] ?? null

  // Admin: "settled outside the app up to a day" (lib/shortage-settle-actions.ts).
  const isAdmin = ['admin', 'manager'].includes(profile.role)
  const { data: clearedRows } = isAdmin && selected
    ? await db.from('contractor_due_settlements').select('id, settles_through, settles_cash, settles_juice, cash_due, juice_due, gross_pay, note, created_at, created_by').eq('contractor_id', selected.id).eq('kind', 'cleared').order('settles_through', { ascending: false })
    : { data: [] }
  const byIds = [...new Set((clearedRows ?? []).map((r) => r.created_by).filter(Boolean))]
  const { data: byProfiles } = byIds.length ? await db.from('profiles').select('id, name').in('id', byIds) : { data: [] }
  const byName = new Map((byProfiles ?? []).map((p) => [p.id as string, p.name as string]))
  const cleared: ClearedRow[] = (clearedRows ?? []).map((r) => ({ id: r.id, through: r.settles_through, cash: r.settles_cash, juice: r.settles_juice, cashDue: Number(r.cash_due), juiceDue: Number(r.juice_due), pay: Number(r.gross_pay || 0), note: r.note, at: r.created_at, by: byName.get(r.created_by) ?? null }))
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-4 px-3 py-4">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-bold">Shortages</h1>
        <p className="text-sm leading-relaxed text-muted-foreground text-pretty">
          Every round short, per contractor, all months. Cash = the store counted less than the orders said. Juice = Juice the orders say was paid that never went into the contractor&apos;s transfer (a round has until the next day to send it). A shortage stays due until it is taken off a payout with Pay &amp; settle (Rider pay), or an admin marks it settled outside the app up to a day; rounds handed in over are not subtracted.
        </p>
      </header>

      {summary.length === 0 ? (
        <p className="rounded-xl border border-border px-4 py-8 text-center text-sm text-muted-foreground">No shortage has been counted for any contractor.</p>
      ) : (
        <>
          <section aria-labelledby="all-title" className="flex flex-col gap-2 rounded-xl border border-border p-3">
            <div className="flex items-baseline justify-between gap-2 px-1">
              <h2 id="all-title" className="flex items-center gap-1.5 text-sm font-semibold">
                <AlertTriangle className="size-4 text-red-500" aria-hidden="true" />
                All contractors
              </h2>
              <p className="text-sm font-bold tabular-nums text-red-500">
                {fmtRs(total)} <span className="font-normal text-muted-foreground">· {summary.length} contractors</span>
              </p>
            </div>
            <ul className="flex flex-col gap-1">
              {summary.map((s) => (
                <li key={s.id}>
                  <Link
                    href={`/dashboard/storekeeper/shortages?c=${s.id}`}
                    aria-current={selected?.id === s.id ? 'true' : undefined}
                    className={cn(
                      'flex min-h-11 items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm transition-colors hover:bg-muted',
                      selected?.id === s.id && 'bg-red-500/10 ring-1 ring-red-500/40',
                    )}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">{s.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {s.days} short {s.days === 1 ? 'round' : 'rounds'}{s.last ? ` · last ${s.last.slice(8)}/${s.last.slice(5, 7)}` : ''} · Cash {fmtRs(s.cash)} · Juice {fmtRs(s.juiceTotal)}{s.settled > 0 ? ` · settled from pay ${fmtRs(s.settled)}` : ''}
                      </span>
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums text-red-500">{fmtRs(s.due)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          {selected && (
            <section aria-label={`Shortages of ${selected.name}`} className="flex flex-col gap-2">
              <h2 className="px-1 text-sm font-semibold">{selected.name}</h2>
              <ShortageCalendar counts={selected.counts} juice={selected.juice} today={today} settled={selected.settled} settledThrough={selected.through} roundBase={`/dashboard/storekeeper/round/${selected.id}`} />
              {selected.days === 0 && selected.due === 0 && <p className="rounded-xl border border-emerald-500/30 px-3 py-4 text-center text-sm text-emerald-500">Nothing due: every shortage is settled.</p>}
              {isAdmin && <SettleThroughForm contractorId={selected.id} name={selected.name} maxDate={yesterday} cleared={cleared} />}
            </section>
          )}
        </>
      )}
    </main>
  )
}
