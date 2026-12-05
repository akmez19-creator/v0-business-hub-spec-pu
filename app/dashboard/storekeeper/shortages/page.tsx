import Link from 'next/link'
import { redirect } from 'next/navigation'
import { AlertTriangle } from 'lucide-react'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { ShortageCalendar } from '@/components/contractor/shortage-calendar'
import { cn } from '@/lib/utils'
import { loadContractorDues } from '@/lib/contractor-dues'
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
    .filter((s) => s.days > 0 || s.due > 0).sort((a, b) => b.due - a.due || b.gross - a.gross)
  const total = summary.reduce((s, x) => s + x.due, 0)
  const selected = summary.find((s) => s.id === c) ?? summary[0] ?? null

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-4 px-3 py-4">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-bold">Shortages</h1>
        <p className="text-sm leading-relaxed text-muted-foreground text-pretty">
          Every round short, per contractor, all months. Cash = the store counted less than the orders said. Juice = Juice the orders say was paid that never went into the contractor&apos;s transfer (a round has until the next day to send it). A shortage stays due until it is taken off a payout with Pay &amp; settle (Rider pay); rounds handed in over are not subtracted.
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
              <ShortageCalendar counts={selected.counts} juice={selected.juice} today={today} settled={selected.settled} roundBase={`/dashboard/storekeeper/round/${selected.id}`} />
            </section>
          )}
        </>
      )}
    </main>
  )
}
