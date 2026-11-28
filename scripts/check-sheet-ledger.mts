// Checks the By-day table and the returns check against the printed sheets, rider by rider.
//   pnpm exec tsx --conditions=react-server --env-file=.env.development.local scripts/check-sheet-ledger.mts 2026-11-10 2026-11-11
// For each day (from SHEET_BASELINE_FROM) it verifies that:
//   1. the Loaded column equals the units on the last sheet printed before the round;
//   2. on the van = Loaded - not loaded - taken off + handled off the sheet;
//   3. left on the van = Received back + Still out (units delivered beyond the load are reported apart);
//   4. the returns check asks for exactly the units the table says were left on the van.
import { createClient } from '@supabase/supabase-js'
import * as ledgerModule from '../lib/stock/day-ledger'
import * as checkModule from '../lib/stock/return-check'

const ledger = ((ledgerModule as any).default ?? ledgerModule) as typeof import('../lib/stock/day-ledger')
const check = ((checkModule as any).default ?? checkModule) as typeof import('../lib/stock/return-check')
const db = createClient(process.env.DB_SUPABASE_URL!, process.env.DB_SUPABASE_SERVICE_ROLE_KEY!)
const today = new Date(Date.now() + 4 * 3600000).toISOString().slice(0, 10)
const days = process.argv.slice(2)
if (!days.length) { console.error('Give one or more days (YYYY-MM-DD).'); process.exit(2) }

const { data: riders } = await db.from('riders').select('id, name')
const nameOf = new Map((riders ?? []).map((r) => [r.id as string, r.name as string]))
let failures = 0
for (const day of days) {
  if (day < check.SHEET_BASELINE_FROM) { console.log(`${day}: before ${check.SHEET_BASELINE_FROM} - kept as closed, not checked`); continue }
  const { data: issues } = await db.from('rider_sheet_issues').select('rider_id, issue_no, orders').eq('sheet_date', day).lt('issued_at', check.sheetPrintedBefore(day)).order('issue_no', { ascending: false })
  const printedUnits = new Map<string, number>()
  for (const i of issues ?? []) if (!printedUnits.has(i.rider_id as string)) printedUnits.set(i.rider_id as string, ((i.orders ?? []) as { qty: number }[]).reduce((t, o) => t + Math.max(1, Number(o.qty) || 1), 0))
  const result = await ledger.computeSheetLedger(db, [...printedUnits.keys()], day, today)
  const total = { sheet: 0, loaded: 0, delivered: 0, left: 0 }
  for (const [riderId, units] of printedUnits) {
    const d = result.get(riderId)
    const lines = d ? [...d.lines.values()] : []
    const sum = (f: (l: ledgerModule.SheetLine) => number) => lines.reduce((t, l) => t + f(l), 0)
    const sheet = sum((l) => l.sheet ?? 0), loaded = sum((l) => l.loaded), delivered = sum((l) => l.delivered)
    const left = sum((l) => Math.max(0, l.loaded - l.delivered)), over = sum((l) => Math.max(0, l.delivered - l.loaded))
    const problems: string[] = []
    if (sheet !== units) problems.push(`loaded column ${sheet} != printed ${units}`)
    if (sheet - sum((l) => l.notLoaded) - sum((l) => l.removed) + sum((l) => l.added) !== loaded) problems.push('on van != loaded - not loaded - taken off + added')
    if (left !== sum((l) => l.received) + sum((l) => l.stillOut)) problems.push(`left ${left} != back ${sum((l) => l.received)} + out ${sum((l) => l.stillOut)}`)
    if (day < today) {
      const expected = await check.expectedReturns(db, riderId, day)
      const apart = (c: { status: string }) => c.status === 'client_item' || c.status === 'carried'
      const round = expected.reduce((t, l) => t + l.expected - l.clients.filter(apart).reduce((s, c) => s + c.qty, 0), 0)
      if (round !== left) problems.push(`returns check asks ${round}, table left ${left}`)
      // PRODUCT BY PRODUCT: "Left" in the By-day table (printed - delivered) = the returns list's line for that
      // product + the units the paper carried that never left the store. One line per product, never two.
      const base = (v: string) => v.toLowerCase().replace(/\s*-\s*(b1g1|set of \d+|pack of \d+)\s*$/i, '').replace(/\s+/g, ' ').trim()
      const byDay = new Map<string, { left: number; stayed: number }>()
      for (const [product, l] of d!.lines) {
        const k = base(product), cur = byDay.get(k) ?? { left: 0, stayed: 0 }
        cur.left += Math.max(0, (l.sheet ?? l.loaded) + (l.sheet === null ? 0 : l.added) - l.delivered); cur.stayed += l.notLoaded + l.removed
        byDay.set(k, cur)
      }
      const list = new Map<string, { n: number; lines: number }>()
      for (const l of expected.filter((x) => !x.apart)) { const k = base(l.product), cur = list.get(k) ?? { n: 0, lines: 0 }; cur.n += l.expected; cur.lines++; list.set(k, cur) }
      for (const k of new Set([...byDay.keys(), ...list.keys()])) {
        const t = byDay.get(k) ?? { left: 0, stayed: 0 }, c = list.get(k) ?? { n: 0, lines: 0 }
        if (c.lines > 1) problems.push(`${k}: ${c.lines} lines on the returns list for one product`)
        if (t.left !== c.n + Math.min(t.stayed, t.left)) problems.push(`${k}: By day left ${t.left}, returns list ${c.n}${t.stayed ? ` + ${t.stayed} never loaded` : ''}`)
      }
      if (expected.some((x) => !x.apart && x.clients.some(apart))) problems.push('carried / client items mixed into a product line')
    }
    total.sheet += sheet; total.loaded += loaded; total.delivered += delivered; total.left += left
    console.log(`${day} ${String(nameOf.get(riderId)).padEnd(9)} loaded(print) ${String(sheet).padStart(3)} on van ${String(loaded).padStart(3)} delivered ${String(delivered).padStart(3)} left on van ${String(left).padStart(3)}${over ? ` (+${over} delivered beyond the load)` : ''} ${problems.length ? 'FAIL: ' + problems.join('; ') : 'ok'}`)
    failures += problems.length
  }
  console.log(`${day} TOTAL    loaded(print) ${total.sheet} on van ${total.loaded} delivered ${total.delivered} left on van ${total.left}\n`)
}
console.log(failures ? `${failures} problem(s)` : 'all days balance with the printed sheets')
process.exit(failures ? 1 : 0)
