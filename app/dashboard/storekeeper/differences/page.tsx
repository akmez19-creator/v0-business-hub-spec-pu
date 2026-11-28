import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { DifferencesPanel } from '@/components/stock/differences-panel'

/**
 * DIFFERENCES & PATTERNS (owner, 10 Nov): every stock difference pinned on Stock Out or Returns, plus the
 * shortfalls of the returns checks, counted by product / van / kind / weekday, with an AI reading of the
 * recurring mistakes on demand.
 */
export default async function DifferencesPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) redirect('/dashboard')

  const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
  const [{ data: logs }, { data: contractors }, { data: photos }, { data: riders }] = await Promise.all([
    db.from('stock_discrepancies').select('day, stage, contractor_id, product, expected, actual, kind, note').gte('day', since).order('day'),
    db.from('contractors').select('id, name'),
    db.from('van_return_photos').select('rider_id, return_date, manual_result').gte('return_date', since).not('manual_result', 'is', null),
    db.from('riders').select('id, name, contractor_id'),
  ])
  const cname = new Map((contractors ?? []).map((c) => [c.id as string, c.name as string]))
  const riderContractor = new Map((riders ?? []).map((r) => [r.id as string, cname.get(r.contractor_id as string) ?? (r.name as string)]))
  type Line = { day: string; stage: string; van: string; product: string; kind: string; diff: number; note: string | null }
  const lines: Line[] = (logs ?? []).map((l) => ({ day: l.day as string, stage: l.stage as string, van: cname.get(l.contractor_id as string) ?? '?', product: l.product as string, kind: l.kind as string, diff: l.actual != null && l.expected != null ? Number(l.actual) - Number(l.expected) : 0, note: (l.note as string | null) ?? null }))
  for (const p of photos ?? []) {
    const mr = p.manual_result as { lines?: { product: string; expected: number; seen: number; status: string }[] } | null
    for (const l of mr?.lines ?? []) if (l.status === 'short' || l.status === 'unseen') lines.push({ day: p.return_date as string, stage: 'return', van: riderContractor.get(p.rider_id as string) ?? '?', product: l.product, kind: 'short', diff: l.seen - l.expected, note: 'returns check' })
  }
  const count = (key: (l: Line) => string): [string, number][] => { const m = new Map<string, number>(); for (const l of lines) m.set(key(l), (m.get(key(l)) ?? 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1]) }
  const weekday = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })
  const stats = { total: lines.length, since, byProduct: count((l) => l.product).slice(0, 10), byVan: count((l) => l.van).slice(0, 10), byKind: count((l) => l.kind), byStage: count((l) => l.stage), byWeekday: count((l) => weekday(l.day)), byVanProduct: count((l) => `${l.van} · ${l.product}`).slice(0, 10) }

  return (
    <div className="max-w-4xl mx-auto px-3 pt-3 pb-24 space-y-3">
      <div>
        <h1 className="text-xl font-bold">Differences &amp; patterns</h1>
        <p className="text-sm text-muted-foreground">What did not match when vans were taken out or handed back - and what keeps repeating.</p>
      </div>
      <DifferencesPanel initial={{ stats, lines: [...lines].reverse().slice(0, 100) }} />
    </div>
  )
}
