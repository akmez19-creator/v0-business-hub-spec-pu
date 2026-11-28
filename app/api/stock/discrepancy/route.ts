import { NextResponse } from 'next/server'
import { generateText } from 'ai'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { openaiDirect } from '@/lib/ai/openai-direct'

const WRITE_ROLES = ['storekeeper', 'admin', 'manager', 'contractor']
const KINDS = ['short', 'over', 'wrong_box', 'wrong_product', 'damaged', 'other'] as const

async function caller() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { user: null, role: null as string | null, db: null }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, name').eq('id', user.id).single()
  return { user, role: profile?.role ?? null, name: profile?.name ?? null, db }
}

/**
 * DIFFERENCES LOG (owner, 10 Nov): after a van is taken out, anything that did not match - a unit short, one
 * too many, put in the wrong contractor's box, wrong product, damaged - is logged in a few taps against the van,
 * the product and the day. The log, together with the returns-check shortfalls, feeds the pattern analysis.
 */
export async function POST(request: Request) {
  const { user, role, db } = await caller()
  if (!user || !db) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  if (!role || !WRITE_ROLES.includes(role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const b = (await request.json().catch(() => ({}))) as { day?: string; stage?: string; contractorId?: string | null; product?: string; expected?: number | null; actual?: number | null; kind?: string; note?: string }
  if (!b.day || !/^\d{4}-\d{2}-\d{2}$/.test(b.day)) return NextResponse.json({ error: 'Day is required' }, { status: 400 })
  if (b.stage !== 'issue' && b.stage !== 'return') return NextResponse.json({ error: 'Stage is required' }, { status: 400 })
  if (!b.product?.trim()) return NextResponse.json({ error: 'Product is required' }, { status: 400 })
  if (!KINDS.includes((b.kind ?? '') as typeof KINDS[number])) return NextResponse.json({ error: 'What kind of difference?' }, { status: 400 })
  const row = {
    day: b.day, stage: b.stage, contractor_id: b.contractorId && /^[0-9a-f-]{36}$/i.test(b.contractorId) ? b.contractorId : null,
    product: b.product.trim().slice(0, 120), expected: b.expected == null ? null : Math.max(0, Math.floor(Number(b.expected))), actual: b.actual == null ? null : Math.max(0, Math.floor(Number(b.actual))),
    kind: b.kind, note: (b.note ?? '').trim().slice(0, 400) || null, logged_by: user.id,
  }
  const { data, error } = await db.from('stock_discrepancies').insert(row).select('id').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, id: data.id })
}

export async function DELETE(request: Request) {
  const { user, role, db } = await caller()
  if (!user || !db) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  if (!role || !['storekeeper', 'admin', 'manager'].includes(role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const { id } = (await request.json().catch(() => ({}))) as { id?: string }
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Missing id' }, { status: 400 })
  const { error } = await db.from('stock_discrepancies').delete().eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}

/**
 * PATTERNS (owner: "an AI integration that finds the pattern and points at the relevant mistake"). Deterministic
 * counts first - by product, by van, by weekday, by stage and kind - then the model is asked to read those counts
 * plus the raw lines of the last 30 days and name the recurring mistakes and the most likely cause of each, in
 * plain words. The counts are returned too, so the page never depends on the model to show the facts.
 */
export async function PUT(request: Request) {
  const { user, db } = await caller()
  if (!user || !db) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const { days = 30 } = (await request.json().catch(() => ({}))) as { days?: number }
  const since = new Date(Date.now() - Math.min(120, Math.max(7, Number(days) || 30)) * 86400000).toISOString().slice(0, 10)
  const [{ data: logs }, { data: contractors }, { data: photos }] = await Promise.all([
    db.from('stock_discrepancies').select('day, stage, contractor_id, product, expected, actual, kind, note').gte('day', since).order('day'),
    db.from('contractors').select('id, name'),
    db.from('van_return_photos').select('rider_id, return_date, manual_result').gte('return_date', since).not('manual_result', 'is', null),
  ])
  const { data: riders } = await db.from('riders').select('id, name, contractor_id')
  const cname = new Map((contractors ?? []).map((c) => [c.id as string, c.name as string]))
  const riderContractor = new Map((riders ?? []).map((r) => [r.id as string, cname.get(r.contractor_id as string) ?? (r.name as string)]))
  // Returns-check shortfalls count as "return" differences too (short = units due back that were not in the boxes).
  type Line = { day: string; stage: string; van: string; product: string; kind: string; diff: number; note: string | null }
  const lines: Line[] = (logs ?? []).map((l) => ({ day: l.day as string, stage: l.stage as string, van: cname.get(l.contractor_id as string) ?? '?', product: l.product as string, kind: l.kind as string, diff: l.actual != null && l.expected != null ? Number(l.actual) - Number(l.expected) : 0, note: (l.note as string | null) ?? null }))
  for (const p of photos ?? []) {
    const mr = p.manual_result as { lines?: { product: string; expected: number; seen: number; status: string }[] } | null
    for (const l of mr?.lines ?? []) if (l.status === 'short' || l.status === 'unseen') lines.push({ day: p.return_date as string, stage: 'return', van: riderContractor.get(p.rider_id as string) ?? '?', product: l.product, kind: 'short', diff: l.seen - l.expected, note: 'returns check' })
  }
  const count = (key: (l: Line) => string) => { const m = new Map<string, number>(); for (const l of lines) m.set(key(l), (m.get(key(l)) ?? 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1]) }
  const weekday = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })
  const stats = {
    total: lines.length, since,
    byProduct: count((l) => l.product).slice(0, 10), byVan: count((l) => l.van).slice(0, 10), byKind: count((l) => l.kind), byStage: count((l) => l.stage), byWeekday: count((l) => weekday(l.day)),
    byVanProduct: count((l) => `${l.van} · ${l.product}`).slice(0, 10),
  }
  let summary = ''
  if (lines.length) {
    try {
      const { text } = await generateText({
        model: openaiDirect('gpt-4o'),
        prompt: [
          'You are helping the storekeeper of a home-delivery business in Mauritius find the PATTERN behind stock differences. Each line is one difference: the day, the stage (issue = morning stock out into the contractor\'s boxes; return = evening hand-back), the van (contractor), the product, the kind (short / over / wrong_box / wrong_product / damaged / other), the signed difference in units (actual minus expected) and a note.',
          'Write at most 6 short bullet points in plain English, no headings: name each recurring mistake precisely (which product, which van, which stage, which day of the week), say how often it happened, give the single most likely cause (for example: units put in the wrong contractor\'s box, two look-alike products confused, bundles counted as one unit, a product that comes back often), and the one check that would catch it next time. If two vans show mirror-image differences on the same product and day (one short, one over), say they were swapped between boxes. End with one line: the first thing to fix tomorrow morning.',
          '',
          'COUNTS: ' + JSON.stringify(stats),
          'LINES (last ' + lines.length + '): ' + JSON.stringify(lines.slice(-200)),
        ].join('\n'),
      })
      summary = text.trim()
    } catch (e) {
      summary = `Pattern analysis unavailable right now (${e instanceof Error ? e.message : 'model error'}). The counts below are exact.`
    }
  }
  return NextResponse.json({ ok: true, stats, lines: lines.slice(-100).reverse(), summary })
}
