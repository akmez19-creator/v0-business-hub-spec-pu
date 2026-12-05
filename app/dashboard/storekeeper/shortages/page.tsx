import Link from 'next/link'
import { redirect } from 'next/navigation'
import { AlertTriangle } from 'lucide-react'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { ShortageCalendar, type StoreCount } from '@/components/contractor/shortage-calendar'
import { cn } from '@/lib/utils'
import { loadJuiceDays, juiceIsDue, juiceShort } from '@/lib/juice-shortage'
import { muToday } from '@/lib/business-date'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Shortages | AKMEZ Business Hub' }

const fmtRs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`

/**
 * Storekeeper > Shortages (owner, 5 Dec: "as storekeeper need to have full visibility"). Every contractor's
 * cash shortages as counted by the store, all months, most owed first; the same calendar the contractor sees.
 * Nothing records a shortage being repaid, so every short round is still due; surpluses are not netted.
 */
export default async function StorekeeperShortagesPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { c } = await searchParams
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) redirect('/dashboard')

  const rows: { contractor_id: string | null; collection_date: string; expected_cash: number | string | null; collected_cash: number | string | null; notes: string | null }[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('cash_collection_sessions').select('contractor_id, collection_date, expected_cash, collected_cash, notes').order('collection_date').range(from, from + 999)
    if (error) throw new Error('Could not read the store cash counts')
    rows.push(...(data ?? []))
    if ((data?.length ?? 0) < 1000) break
  }
  const { data: contractors } = await db.from('contractors').select('id, name')
  const nameOf = new Map((contractors ?? []).map((k) => [k.id as string, k.name as string]))

  const byContractor = new Map<string, StoreCount[]>()
  for (const r of rows) {
    if (!r.contractor_id) continue
    const list = byContractor.get(r.contractor_id) ?? []
    list.push({ date: r.collection_date, expected: Number(r.expected_cash || 0), counted: Number(r.collected_cash || 0), note: r.notes })
    byContractor.set(r.contractor_id, list)
  }
  const juiceOf = await loadJuiceDays(db)
  const today = muToday()
  const summary = [...new Set([...byContractor.keys(), ...juiceOf.keys()])].map((id) => {
    const counts = byContractor.get(id) ?? []
    const juice = juiceOf.get(id) ?? []
    const cashShort = new Map(counts.filter((x) => x.counted < x.expected).map((x) => [x.date, x.expected - x.counted]))
    const juiceDue = new Map(juice.filter((j) => juiceIsDue(j.date, today) && juiceShort(j) > 0).map((j) => [j.date, juiceShort(j)]))
    const shortDays = [...new Set([...cashShort.keys(), ...juiceDue.keys()])].sort()
    const cash = [...cashShort.values()].reduce((s, n) => s + n, 0)
    const juiceTotal = [...juiceDue.values()].reduce((s, n) => s + n, 0)
    return { id, name: nameOf.get(id) ?? 'Unknown contractor', counts, juice, cash, juiceTotal, due: cash + juiceTotal, days: shortDays.length, last: shortDays.at(-1) ?? null }
  }).filter((s) => s.days > 0).sort((a, b) => b.due - a.due)
  const total = summary.reduce((s, x) => s + x.due, 0)
  const selected = summary.find((s) => s.id === c) ?? summary[0] ?? null

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-4 px-3 py-4">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-bold">Shortages</h1>
        <p className="text-sm leading-relaxed text-muted-foreground text-pretty">
          Every round short, per contractor, all months. Cash = the store counted less than the orders said. Juice = Juice the orders say was paid that never went into the contractor&apos;s transfer (a round has until the next day to send it). A shortage stays due until it is repaid; rounds handed in over are not subtracted.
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
                        {s.days} short {s.days === 1 ? 'round' : 'rounds'}{s.last ? ` · last ${s.last.slice(8)}/${s.last.slice(5, 7)}` : ''} · Cash {fmtRs(s.cash)} · Juice {fmtRs(s.juiceTotal)}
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
              <ShortageCalendar counts={selected.counts} juice={selected.juice} today={today} roundBase={`/dashboard/storekeeper/round/${selected.id}`} />
            </section>
          )}
        </>
      )}
    </main>
  )
}
