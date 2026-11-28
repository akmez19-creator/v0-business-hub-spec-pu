// Usage: node --env-file=.env.development.local scripts/tmp/apply-rider.mjs data/<RIDER>.xlsx [--apply]
import * as XLSX from 'xlsx'
import fs from 'fs'
import pg from 'pg'
XLSX.set_fs(fs)

const FILE = process.argv[2]
const APPLY = process.argv.includes('--apply')
const TODAY = '2026-11-03'
const DEFAULT_POSTPONE = '2026-11-04'
const ADMIN = 'ab60f835-21c8-4b51-a8ab-da4c9e98d697'

const s = (v) => (v == null ? '' : String(v).trim())
const l7 = (v) => s(v).replace(/\D/g, '').slice(-7)
const num = (v) => { const t = s(v).replace(/[^0-9.-]/g, ''); if (!t || t === '-') return null; const n = Number(t); return Number.isFinite(n) ? n : null }
const fold = (v) => s(v).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
const ALIAS = { headband: 'bluetooth headband', 'foldable hat': 'bamboo folding hat', 'solar interaction lamp': 'solar interaction wall lamp', 'portable dumpling maker': 'portable dumpling making machine', humidifier: 'cold air humidifier' }
const np = (v) => { const n = s(v).toLowerCase().replace(/\s*-\s*(b1g1|set of \d+|small|large|medium)\s*$/i, '').replace(/\s+/g, ' ').trim(); return ALIAS[n] ?? n }
const MONTHS = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 }
const parseDay = (v) => { const m = s(v).match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/); if (!m) return null; const mo = MONTHS[m[2].toLowerCase()]; return mo ? `${m[3]}-${String(mo).padStart(2, '0')}-${m[1].padStart(2, '0')}` : null }

const wb = XLSX.readFile(FILE)
const raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: null, raw: false })
const H = raw[0].map((h) => String(h ?? '').trim())
const ci = (...names) => H.findIndex((h) => names.some((n) => h.toLowerCase() === n.toLowerCase()))
// The Status column is sometimes unnamed (last column after the rider) - detect it by content.
const STATUS_WORDS = new Set(['delivered', 'cms', 'nwd', 'postpone', 'postponed'])
const statusByContent = H.findIndex((_, i) => raw.slice(1, 20).filter((r) => r[i] != null).every((r) => STATUS_WORDS.has(String(r[i]).trim().toLowerCase())) && raw.slice(1, 20).some((r) => r[i] != null))
const I = { date: ci('Delivery Date', 'Date'), name: ci('Customer Name'), c1: ci('Contact #1'), c2: ci('Contact #2'), region: ci('Region'), qty: ci('Qty'), prod: ci('Products'), amt: ci('Amt'), pay: ci('Payment Method'), notes: ci('Notes'), rider: ci('Rider', 'Riders'), status: ci('Status') >= 0 ? ci('Status') : statusByContent }
for (const [k, v] of Object.entries(I)) if (v < 0) throw new Error('missing column ' + k)
const rows = raw.slice(1).filter((r) => r.some((v) => v != null && s(v))).map((r, i) => ({ line: i + 2, ...Object.fromEntries(Object.entries(I).map(([k, idx]) => [k, r[idx]])) }))
// A rider's sheet sometimes carries a few rows of ANOTHER rider (copied across). Process the
// dominant rider only and list the rest - they belong to that rider's own sheet.
const riderCount = rows.reduce((m, r) => m.set(fold(r.rider), (m.get(fold(r.rider)) || 0) + 1), new Map())
const mainRider = [...riderCount.entries()].sort((a, b) => b[1] - a[1])[0][0]
const foreign = rows.filter((r) => fold(r.rider) !== mainRider)
if (foreign.length) console.log(`SKIPPED - rows marked for another rider on this sheet: ${foreign.length}\n` + foreign.map((r) => `L${r.line} ${s(r.rider)}: ${s(r.name)} ${s(r.c1)} ${s(r.prod)} [${s(r.status)}]`).join('\n'))
const riderNames = [mainRider]
rows.splice(0, rows.length, ...rows.filter((r) => fold(r.rider) === mainRider))

const c = new pg.Client({ connectionString: process.env.DB_POSTGRES_URL_NON_POOLING.replace(/[?&]sslmode=[^&]*/, ''), ssl: { rejectUnauthorized: false } })
await c.connect()
const q = async (sql, p) => (await c.query(sql, p)).rows
const rider = (await q(`select id, name, contractor_id from riders where is_active and lower(name)=$1`, [riderNames[0]]))[0]
if (!rider) throw new Error('rider not found ' + riderNames[0])
// The day's whole load: still due today, ticked out today, or already moved off today by an earlier sheet.
const sys = await q(`select d.*, d.delivery_date::text ddate, d.active_date::text active, d.rescheduled_to::text rescheduled_to from deliveries d where d.rider_id=$2 and d.status not in ('cancelled')
  and (d.active_date=$1 or d.stock_out_at::date=$1 or d.delivered_at::date=$1 or (d.rescheduled_to>$1 and d.reschedule_at::date>=$1 and d.delivery_date<=$1))`, [TODAY, rider.id])

const localities = await q(`select name from localities where is_active`)
const locByFold = new Map(localities.map((l) => [fold(l.name), l.name]))
const resolveLocality = (raw) => {
  const f = fold(raw)
  if (!f) return null
  if (locByFold.has(f)) return locByFold.get(f)
  const pref = [...locByFold.entries()].filter(([k]) => k.startsWith(f) || f.startsWith(k))
  return pref.length === 1 ? pref[0][1] : undefined // undefined = unknown locality
}

const used = new Set(), plan = [], problems = [], detailChanges = [], review = [], audit = [], held = [], rechanged = []
let unchanged = 0
for (const r of rows) {
  let cands = sys.filter((d) => !used.has(d.id) && [l7(d.contact_1), l7(d.contact_2)].includes(l7(r.c1)))
  // Excel sometimes mangles a phone into "2.64816E+11": fall back to exact name + product.
  if (cands.length === 0) cands = sys.filter((d) => !used.has(d.id) && fold(d.customer_name) === fold(r.name) && np(d.products) === np(r.prod))
  const hit = cands.find((d) => np(d.products) === np(r.prod)) ?? (cands.length === 1 ? cands[0] : null)
  if (!hit) { problems.push(`L${r.line} ${s(r.name)} ${s(r.c1)} ${s(r.prod)} ${s(r.status)}: NOT FOUND among ${rider.name}'s orders today`); continue }
  used.add(hit.id)
  const st = fold(r.status), pay = fold(r.pay), amt = num(r.amt)
  // Carried-forward rows have rescheduled_to = TODAY; only a date AFTER today means a rider sheet already postponed it.
  if (hit.status !== 'assigned' || (hit.rescheduled_to && hit.rescheduled_to > TODAY)) {
    // RE-RECONCILE: this row was already written from an earlier sheet. Compare what the new
    // sheet says with what the system holds; report every difference; rewrite only with --rewrite.
    const sheetKind = st === 'delivered' ? 'delivered' : st === 'cms' ? 'cms' : st === 'nwd' ? 'nwd' : (st === 'postpone' || st === 'postponed' || (st === '' && parseDay(r.date) && parseDay(r.date) > TODAY)) ? 'postpone' : st
    const sysKind = hit.status === 'delivered' ? 'delivered' : hit.status === 'cms' ? 'cms' : hit.status === 'nwd' ? 'nwd' : hit.rescheduled_to && hit.rescheduled_to > TODAY ? 'postpone' : hit.status
    const diffs = []
    if (sheetKind !== sysKind) diffs.push(`status ${sysKind} -> ${sheetKind}`)
    if (sheetKind === 'delivered' && pay && !['paid', 'already paid'].includes(pay) && fold(hit.payment_method) !== pay) diffs.push(`payment ${hit.payment_method ?? '-'} -> ${pay}`)
    if (sheetKind === 'delivered' && amt != null && Number(hit.amount) !== amt) diffs.push(`amount ${hit.amount} -> ${amt}`)
    if (sheetKind === 'postpone') { const d = parseDay(r.date); if (d && hit.rescheduled_to !== d) diffs.push(`date ${hit.rescheduled_to} -> ${d}`) }
    if (s(r.region) && fold(hit.locality) !== fold(r.region)) diffs.push(`region ${hit.locality} -> ${s(r.region)}`)
    const note = s(r.notes); if (note && fold(hit.notes) !== fold(note) && fold(hit.delivery_notes ?? '') !== fold(note) && !fold(hit.delivery_notes ?? '').includes(fold(note))) diffs.push(`note "${note}"`)
    if (diffs.length) rechanged.push({ code: hit.order_code, name: hit.customer_name, diffs, row: r, hit })
    else unchanged++
    if (!process.argv.includes('--rewrite') || !diffs.length) continue
    // fall through: rewrite as if fresh (status/money/date/notes); the apply block handles every kind
  }
  const note = s(r.notes)
  const riderNote = note && fold(note) !== fold(hit.notes) ? note : null
  const p = { line: r.line, id: hit.id, code: hit.order_code, name: hit.customer_name, kind: null, pay: null, amount: amt ?? Number(hit.amount), riderNote, date: null, details: {} }
  if (st === 'delivered') {
    // Follow-up kinds are not sales: an exchange is settled at what was already paid (Rs 0),
    // a trade-in credits what the client paid for the item coming back (usually Rs 0 net),
    // a refund is a payout (negative). The rider sheet often carries the catalogue price here.
    // Exchange: Rs 0, no money. Trade-in: the sheet's Amt + payment method ARE what the client paid
    // (owner, 4 Nov: Aartee paid Rs 475 juice on her trade-in) - keep them, but make sure the
    // returned item is recorded so Stock in sees it coming back.
    if (hit.sales_type === 'exchange' || (hit.sales_type === 'trade_in' && !['cash', 'juice', 'bank'].includes(pay))) {
      p.kind = 'delivered'; p.pay = null; p.amount = 0
      review.push(`${hit.order_code} ${hit.customer_name} ${hit.sales_type}: sheet Amt "${s(r.amt)}" ${s(r.pay) || '-'} -> recorded Rs 0, no money.`)
      plan.push(p); continue
    }
    if (hit.sales_type === 'trade_in' && !hit.return_product) {
      const m = /IN:\s*(.+)$/i.exec(hit.notes ?? '')
      if (m) p.details.return_product = m[1].replace(/\s*-\s*B1G1\s*$/i, '').trim()
      review.push(`${hit.order_code} ${hit.customer_name} trade-in: paid Rs ${p.amount} by ${pay}; returned item ${p.details.return_product ?? 'UNKNOWN - set return_product by hand'}`)
    }
    if (!['cash', 'juice', 'bank'].includes(pay)) { problems.push(`L${r.line} ${hit.order_code} delivered but payment "${s(r.pay)}" - skipped`); continue }
    p.kind = 'delivered'; p.pay = pay
    // Refund paid out at the door: negative line in the rider's cash/juice so the hand-over nets it off.
    if (hit.sales_type === 'refund') { p.amount = -Math.abs(p.amount); review.push(`${hit.order_code} ${hit.customer_name} refund: rider paid back Rs ${Math.abs(p.amount)} in ${pay} (deducted from his ${pay})`) }
  } else if (st === 'cms') p.kind = 'cms'
  else if (st === 'nwd') p.kind = 'nwd'
  // Some riders leave Status empty and just move the date forward: that is a postponement.
  else if (st === 'postpone' || st === 'postponed' || (st === '' && parseDay(r.date) && parseDay(r.date) > TODAY)) { p.kind = 'postpone'; const d = parseDay(r.date); p.date = d && d > TODAY ? d : DEFAULT_POSTPONE }
  else { problems.push(`L${r.line} ${hit.order_code} unknown status "${s(r.status)}" - skipped`); continue }
  // AUDIT: anything on the sheet that differs from what was booked this morning is listed, never silently applied.
  if (amt != null && Number(hit.amount) !== amt) {
    p.amountChange = `${hit.amount} -> ${amt}`
    // Money is written at the BOOKED amount; the sheet figure is reported for the owner to confirm.
    audit.push(`${hit.order_code} ${hit.customer_name} [${s(r.status)}]: AMOUNT booked Rs ${Number(hit.amount)} but sheet says Rs ${amt} ${s(r.pay) ? '(' + s(r.pay) + ')' : ''} -> kept Rs ${Number(hit.amount)}`)
    p.amount = Number(hit.amount)
  }
  if (np(hit.products) !== np(r.prod)) audit.push(`${hit.order_code} ${hit.customer_name} [${s(r.status)}]: PRODUCT booked "${hit.products}" but sheet says "${s(r.prod)}" -> kept booked`)
  const sheetSales = { sales: 'sale', exchange: 'exchange', 'drop off': 'drop_off', 'trade in': 'trade_in', refund: 'refund' }[fold(r.sales)] ?? fold(r.sales)
  if (s(r.sales) && sheetSales !== (hit.sales_type ?? 'sale')) audit.push(`${hit.order_code} ${hit.customer_name} [${s(r.status)}]: SALES TYPE booked "${hit.sales_type}" but sheet says "${s(r.sales)}" -> kept booked`)
  if (st === 'delivered' && ['cash', 'juice', 'bank'].includes(pay) && hit.payment_method && hit.payment_method !== pay) audit.push(`${hit.order_code} ${hit.customer_name}: payment method on file "${hit.payment_method}" vs sheet "${pay}"`)
  // Details the rider/owner corrected on the sheet: region, second phone, qty, name
  if (s(r.region) && fold(hit.locality) !== fold(r.region)) {
    const loc = resolveLocality(r.region)
    if (loc === undefined) { p.riderNote = [p.riderNote, `Region on sheet: ${s(r.region)}`].filter(Boolean).join(' | '); detailChanges.push(`${hit.order_code} region "${s(r.region)}" is not a locality -> kept "${hit.locality}", noted`) }
    else if (loc && fold(loc) !== fold(hit.locality)) { p.details.locality = loc; detailChanges.push(`${hit.order_code} locality "${hit.locality}" -> "${loc}"`) }
  }
  if (s(r.c2) && l7(hit.contact_2) !== l7(r.c2)) { p.details.contact_2 = s(r.c2).replace(/\D/g, ''); detailChanges.push(`${hit.order_code} contact_2 -> ${p.details.contact_2}`) }
  const qty = num(r.qty); if (qty && Number(hit.qty) !== qty) { p.details.qty = qty; detailChanges.push(`${hit.order_code} qty ${hit.qty} -> ${qty}`) }
  if (s(r.name) && fold(hit.customer_name) !== fold(r.name)) { p.details.customer_name = s(r.name); detailChanges.push(`${hit.order_code} name "${hit.customer_name}" -> "${s(r.name)}"`) }
  // A row whose amount/product/sales type differs from the booking is HELD (not written) until the
  // owner rules on it - unless --write-audited is passed after he has.
  const auditedHere = audit.some((a) => a.startsWith(hit.order_code + ' '))
  if (auditedHere && !process.argv.includes('--write-audited')) { held.push(`${hit.order_code} ${hit.customer_name} (sheet: ${s(r.status)} ${s(r.qty)}x ${s(r.prod)} Rs ${s(r.amt)} ${s(r.pay)})`); continue }
  plan.push(p)
}
const notInSheet = sys.filter((d) => !used.has(d.id))
const counts = plan.reduce((a, p) => ((a[p.kind + (p.pay ? '/' + p.pay : '')] = (a[p.kind + (p.pay ? '/' + p.pay : '')] || 0) + 1), a), {})
const cash = plan.filter((p) => p.pay === 'cash').reduce((t, p) => t + p.amount, 0), juice = plan.filter((p) => p.pay === 'juice').reduce((t, p) => t + p.amount, 0)
console.log(`${rider.name}: sheet ${rows.length} | system today ${sys.length} | planned ${plan.length} | problems ${problems.length} | system rows not in sheet ${notInSheet.length}`)
console.log('plan', JSON.stringify(counts), `cash Rs ${cash} juice Rs ${juice}`)
console.log('postpone dates', JSON.stringify(plan.filter((p) => p.kind === 'postpone').reduce((a, p) => ((a[p.date] = (a[p.date] || 0) + 1), a), {})))
console.log('amount changes', plan.filter((p) => p.amountChange).map((p) => `${p.code} ${p.amountChange}`).join('; ') || 'none')
console.log('rider notes', plan.filter((p) => p.riderNote).length)
console.log('detail changes', detailChanges.length); if (detailChanges.length) console.log(detailChanges.join('\n'))
if (review.length) console.log('REVIEW (follow-up kinds)\n' + review.join('\n'))
console.log(`AUDIT - changed vs this morning's booking: ${audit.length}`); if (audit.length) console.log(audit.join('\n'))
if (held.length) console.log(`HELD (not written, awaiting owner): ${held.length}\n` + held.join('\n'))
if (unchanged || rechanged.length) console.log(`RE-RECONCILE: ${unchanged} rows identical to what is already in the system, ${rechanged.length} differ${process.argv.includes('--rewrite') ? ' (rewriting)' : ' (NOT written - run with --rewrite)'}\n` + rechanged.map((x) => `${x.code} ${x.name}: ${x.diffs.join(' | ')}`).join('\n'))
console.log('rider notes on rows:', plan.filter((p) => p.riderNote).map((p) => `${p.code} "${p.riderNote}"`).join(' ; '))
if (problems.length) console.log('PROBLEMS\n' + problems.join('\n'))
if (notInSheet.length) console.log('NOT IN SHEET\n' + notInSheet.map((d) => `${d.order_code} ${d.customer_name} ${d.products}`).join('\n'))
if (!APPLY) { await c.end(); process.exit(0) }

fs.mkdirSync('/vercel/share/artifacts/backups', { recursive: true })
fs.writeFileSync(`/vercel/share/artifacts/backups/${rider.name}-before-results-1103.json`, JSON.stringify(await q(`select * from deliveries where id = any($1)`, [plan.map((p) => p.id)])))
const now = new Date().toISOString()
const REASON = `Rider sheet ${rider.name} 03 Nov - postponed by rider`
await c.query('begin')
try {
  for (const p of plan) {
    await c.query(`update deliveries set stock_out=true, stock_out_at=coalesce(stock_out_at,$2), stock_out_by=coalesce(stock_out_by,$3), updated_at=$2 where id=$1`, [p.id, now, ADMIN])
    for (const [col, val] of Object.entries(p.details)) await c.query(`update deliveries set ${col}=$2 where id=$1`, [p.id, val])
    if (p.kind === 'delivered' && p.pay === null) {
      await c.query(`update deliveries set status='delivered', delivered_at=$2::timestamptz, status_updated_at=$2::timestamptz, amount=0, payment_method=null, payment_cash=0, payment_juice=0, payment_bank=0, payment_status='unpaid', delivery_notes=coalesce($3::text, delivery_notes) where id=$1`, [p.id, now, p.riderNote])
    } else if (p.kind === 'delivered') {
      await c.query(
        `update deliveries set status='delivered', delivered_at=$2::timestamptz, status_updated_at=$2::timestamptz, amount=$3::numeric, payment_method=$4::text,
           payment_cash=case when $4::text='cash' then $3::numeric else 0 end, payment_juice=case when $4::text='juice' then $3::numeric else 0 end, payment_bank=case when $4::text='bank' then $3::numeric else 0 end,
           payment_status=case when $3::numeric<>0 then 'paid' else 'unpaid' end, delivery_notes=coalesce($5::text, delivery_notes) where id=$1`,
        [p.id, now, p.amount, p.pay, p.riderNote],
      )
    } else if (p.kind === 'cms' || p.kind === 'nwd') {
      await c.query(`update deliveries set status=$2::text, status_updated_at=$3::timestamptz, delivery_notes=coalesce($4::text, delivery_notes, $2::text) where id=$1`, [p.id, p.kind, now, p.riderNote])
    } else if (p.kind === 'postpone') {
      await c.query(
        `update deliveries set rescheduled_to=$2, reschedule_requested_to=null, reschedule_reason=$3, reschedule_by=$4, reschedule_at=$5, reschedule_validated_by=$4, reschedule_validated_at=$5, reschedule_declined_at=null, delivery_notes=coalesce($6::text, delivery_notes) where id=$1`,
        [p.id, p.date, p.riderNote ? `${REASON}: ${p.riderNote}` : REASON, ADMIN, now, p.riderNote],
      )
      const cur = (await q(`select delivery_date::text ddate from deliveries where id=$1`, [p.id]))[0]
      await c.query(`insert into delivery_attempts (delivery_id, attempt_no, attempt_date, status, rider_id, notes) values ($1,1,$2,'not_attempted',$3,$4) on conflict (delivery_id, attempt_no) do update set status=excluded.status, rider_id=excluded.rider_id, notes=excluded.notes`, [p.id, TODAY, rider.id, p.riderNote ?? REASON])
      const m = await q(`select coalesce(max(attempt_no),1) m from delivery_attempts where delivery_id=$1`, [p.id])
      await c.query(`insert into delivery_attempts (delivery_id, attempt_no, attempt_date, status, rider_id, notes) values ($1,$2,$3,'assigned',$4,$5) on conflict (delivery_id, attempt_no) do update set attempt_date=excluded.attempt_date, status=excluded.status, rider_id=excluded.rider_id`, [p.id, Math.max(2, Number(m[0].m) + 1), p.date, rider.id, REASON])
      void cur
    }
  }
  await c.query('commit')
  console.log(`APPLIED ${plan.length} rows for ${rider.name}`)
  console.log(JSON.stringify(await q(`select status, coalesce(payment_method,'-') pm, count(*) n, sum(payment_cash) cash, sum(payment_juice) juice from deliveries where rider_id=$1 and (active_date=$2 or delivered_at::date=$2 or (rescheduled_to is not null and reschedule_at::date=$2)) group by 1,2 order by 1,2`, [rider.id, TODAY])))
} catch (e) {
  await c.query('rollback'); console.error('ROLLED BACK', e); process.exitCode = 1
}
await c.end()
