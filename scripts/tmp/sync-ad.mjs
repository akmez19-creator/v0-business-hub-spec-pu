// Usage: node --env-file=.env.development.local scripts/tmp/sync-ad.mjs <file.xlsm> <YYYY-MM-DD> [--apply]
import * as XLSX from 'xlsx'
import fs from 'fs'
import pg from 'pg'
XLSX.set_fs(fs)

const [FILE, TODAY] = process.argv.slice(2)
const APPLY = process.argv.includes('--apply')
const ADMIN = 'ab60f835-21c8-4b51-a8ab-da4c9e98d697'
const REASON = `AD list ${TODAY} (owner sheet) - carried forward`

const s = (v) => (v == null ? '' : String(v).trim())
const num = (v) => { const t = s(v).replace(/[^0-9.-]/g, ''); if (!t || t === '-') return null; const n = Number(t); return Number.isFinite(n) ? n : null }
const digits = (v) => s(v).replace(/\D/g, '')
const last7 = (v) => digits(v).slice(-7)
const ALIAS = { headband: 'bluetooth headband', 'foldable hat': 'bamboo folding hat', 'solar interaction lamp': 'solar interaction wall lamp', 'portable dumpling maker': 'portable dumpling making machine', humidifier: 'cold air humidifier' , 'refill mini mop': 'refill - mini mop' }
const normProd = (v) => { const n = s(v).toLowerCase().replace(/\s*-\s*(b1g1|set of \d+|small|large|medium)\s*$/i, '').replace(/\s+/g, ' ').trim(); return ALIAS[n] ?? n }
const fold = (v) => s(v).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
const entryDate = (v) => { const m = s(v).match(/^(\d{1,2})-([A-Za-z]{3})/); if (!m) return null; const mo = MONTHS[m[2].toLowerCase()]; return mo ? `${TODAY.slice(0, 4)}-${String(mo).padStart(2, '0')}-${m[1].padStart(2, '0')}` : null }
const SALES = { sales: 'sale', sale: 'sale', exchange: 'exchange', 'drop off': 'drop_off', 'trade in': 'trade_in', refund: 'refund' }

const wb = XLSX.readFile(FILE, { cellDates: true })
const raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames.includes('Orders') ? 'Orders' : wb.SheetNames[0]], { header: 1, defval: null, raw: false })
const H = raw[0].map((h) => String(h ?? '').trim())
const col = (...names) => H.findIndex((h) => names.some((n) => h.toLowerCase() === n.toLowerCase()))
const I = { rte: col('RTE'), entry: col('Entry Date'), date: col('Delivery Date', 'Date'), name: col('Customer Name'), c1: col('Contact #1'), c2: col('Contact #2'), region: col('Region'), qty: col('Qty'), product: col('Products'), amt: col('Amt'), pay: col('Payment Method'), sales: col('SalesType'), notes: col('Notes'), medium: col('MEDIUM', 'Page'), rider: col('Rider', 'Riders') }
const rows = raw.slice(1).map((r, i) => ({ line: i + 2, ...Object.fromEntries(Object.entries(I).map(([k, idx]) => [k, idx >= 0 ? r[idx] : null])) })).filter((r) => s(r.name) || s(r.c1) || s(r.product))

const c = new pg.Client({ connectionString: process.env.DB_POSTGRES_URL_NON_POOLING.replace(/[?&]sslmode=[^&]*/, ''), ssl: { rejectUnauthorized: false } })
await c.connect()
const q = async (sql, p) => (await c.query(sql, p)).rows

const all = await q(`select d.*, d.active_date::text active, d.delivery_date::text ddate, d.rescheduled_to::text resch, d.entry_date::text edate from deliveries d where d.created_at >= now() - interval '60 days' and d.status <> 'delivered'`)
// Recently delivered rows: a sheet row that matches one (same phone + product, delivered in the last 7 days)
// is a stale carry-over of an order the rider already completed - never re-insert it.
const recentlyDelivered = await q(`select order_code, contact_1, contact_2, products, active_date::text active, payment_method from deliveries where status='delivered' and delivered_at >= now() - interval '7 days'`)
const products = await q(`select id, name from products where is_active`)
const prodByNorm = new Map(); for (const p of products) if (!prodByNorm.has(normProd(p.name))) prodByNorm.set(normProd(p.name), p)
const prodByExact = new Map(products.map((p) => [p.name.toLowerCase(), p]))
const localities = await q(`select name from localities where is_active`)
const locByFold = new Map(localities.map((l) => [fold(l.name), l.name]))
const resolveLocality = (rawName) => { const f = fold(rawName); if (!f) return null; if (locByFold.has(f)) return locByFold.get(f); const pref = [...locByFold.entries()].filter(([k]) => k.startsWith(f) || f.startsWith(k)); return pref.length === 1 ? pref[0][1] : undefined }
const riderRows = await q(`select r.id, r.name, r.contractor_id from riders r where r.is_active`)
const riderByName = new Map(); for (const r of riderRows) riderByName.set(fold(r.name), r)
const missingRiders = [...new Set(rows.map((r) => fold(r.rider)).filter((n) => n && !riderByName.has(n)))]
if (missingRiders.length) throw new Error('riders not found: ' + missingRiders.join(', '))

const byPhone = new Map()
for (const d of all) for (const ph of [d.contact_1, d.contact_2]) { const k = last7(ph); if (k.length === 7) { if (!byPhone.has(k)) byPhone.set(k, []); byPhone.get(k).push(d) } }
const cands = (r) => [...new Set([...(byPhone.get(last7(r.c1)) || []), ...(byPhone.get(last7(r.c2)) || [])])]
const rank = (d) => (d.active === TODAY ? 0 : d.status === 'cancelled' ? 2 : 1)

const used = new Set(), match = new Map()
for (const r of rows) {
  const hits = cands(r).filter((d) => !used.has(d.id) && normProd(d.products) === normProd(r.product)).sort((a, b) => rank(a) - rank(b) || (new Date(b.created_at) - new Date(a.created_at)))
  if (hits[0]) { used.add(hits[0].id); match.set(r.line, hits[0]) }
}
const sheetPhoneCount = rows.reduce((m, r) => (m.set(last7(r.c1), (m.get(last7(r.c1)) || 0) + 1), m), new Map())
for (const r of rows) {
  if (match.has(r.line)) continue
  const hits = cands(r).filter((d) => !used.has(d.id) && d.active === TODAY && d.status !== 'cancelled')
  if (hits.length === 1 && sheetPhoneCount.get(last7(r.c1)) === 1) { used.add(hits[0].id); match.set(r.line, hits[0]) }
}

const plan = { updates: [], reschedules: [], uncancel: [], inserts: [], alreadyDelivered: [], productChanges: [], unknownProducts: [], unknownLocalities: [], riderChanges: [] }
const resolveProduct = (sheetName, dbName) => {
  const n = normProd(sheetName)
  // Same product under another spelling ("Humidifier", "Foldable Hat"): write the CATALOGUE name, because the
  // opening-stock sheet and the van table group by exact text - two spellings would make two lines.
  if (dbName && normProd(dbName) === n) { const cat = prodByExact.get(dbName.toLowerCase()) || prodByNorm.get(n); return cat && cat.name !== dbName ? { name: cat.name, id: cat.id, changed: true } : { name: dbName, id: cat?.id ?? null, changed: false } }
  const cat = prodByExact.get(s(sheetName).toLowerCase()) || prodByNorm.get(n)
  if (cat) return { name: cat.name, id: cat.id, changed: true }
  return { name: s(sheetName), id: null, changed: true, unknown: true }
}

for (const r of rows) {
  const rider = riderByName.get(fold(r.rider)) ?? null
  const d = match.get(r.line)
  const prod = resolveProduct(r.product, d?.products)
  if (prod.unknown) plan.unknownProducts.push(`${r.line} ${s(r.product)}`)
  const loc = resolveLocality(r.region)
  if (loc === undefined) plan.unknownLocalities.push(`${r.line} ${s(r.name)} "${s(r.region)}"`)
  const base = {
    rte: s(r.rte) || null,
    entry_date: entryDate(r.entry),
    customer_name: s(r.name) || d?.customer_name || 'Customer',
    contact_1: digits(r.c1) || null,
    contact_2: digits(r.c2) || (d?.contact_2 ?? null),
    locality: loc ?? d?.locality ?? s(r.region),
    qty: num(r.qty) ?? 1,
    products: prod.name,
    list_product: s(r.product) || null,
    product_id: d ? (prod.changed ? prod.id ?? null : d.product_id) : prod.id ?? null,
    amount: num(r.amt) ?? (d ? Number(d.amount) : 0),
    payment_method: s(r.pay) ? s(r.pay).toLowerCase() : (d?.payment_method ?? null),
    sales_type: SALES[fold(r.sales)] ?? (fold(r.sales).replace(/ /g, '_') || 'sale'),
    // "IN : Washing machine cleaner" on a TRADE IN / EXCHANGE row = what the rider collects from the client.
    return_product: (s(r.notes).match(/^\s*IN\s*:\s*([^|]+)/i) || [])[1]?.trim() || null,
    notes: s(r.notes) || (d?.notes ?? null),
    medium: s(r.medium) || null,
    rider_id: rider?.id ?? null,
    contractor_id: rider?.contractor_id ?? null,
  }
  if (!d) {
    const done = recentlyDelivered.find((x) => [last7(x.contact_1), last7(x.contact_2)].includes(last7(r.c1)) && normProd(x.products) === normProd(r.product))
    if (done) { plan.alreadyDelivered.push(`${r.line} ${s(r.name)} ${s(r.c1)} ${s(r.product)} -> delivered ${done.active} (${done.order_code}, ${done.payment_method ?? '-'})`); continue }
    plan.inserts.push({ line: r.line, ...base }); continue
  }
  if (prod.changed) plan.productChanges.push(`${r.line} ${d.order_code} "${d.products}" -> "${prod.name}"`)
  if (d.rider_id && rider && d.rider_id !== rider.id) plan.riderChanges.push(`${d.order_code} ${d.customer_name}: ${riderRows.find((x) => x.id === d.rider_id)?.name} -> ${rider.name}`)
  const changed = Object.entries(base).filter(([k, v]) => { const cur = d[k === 'entry_date' ? 'edate' : k]; if (k === 'amount' || k === 'qty') return Number(cur) !== Number(v); return (cur ?? null) !== (v ?? null) }).map(([k]) => k)
  const needsReschedule = d.active !== TODAY
  const needsUncancel = d.status === 'cancelled'
  plan.updates.push({ line: r.line, id: d.id, code: d.order_code, status: d.status, active: d.active, ddate: d.ddate, set: base, changed, needsReschedule, needsUncancel })
  if (needsReschedule) plan.reschedules.push(`${r.line} ${d.order_code} ${d.status} ${d.active} -> ${TODAY}`)
  if (needsUncancel) plan.uncancel.push(`${r.line} ${d.order_code} ${d.customer_name}`)
}
const dbOnlyToday = all.filter((d) => d.active === TODAY && d.status !== 'cancelled' && !used.has(d.id))

const fieldCounts = {}
for (const u of plan.updates) for (const k of u.changed) fieldCounts[k] = (fieldCounts[k] || 0) + 1
console.log(`rows ${rows.length} | matched ${plan.updates.length} | inserts ${plan.inserts.length} | reschedules ${plan.reschedules.length} | uncancel ${plan.uncancel.length} | system-only on ${TODAY}: ${dbOnlyToday.length}`)
console.log('fields that change', JSON.stringify(fieldCounts))
console.log('status of matched', JSON.stringify(plan.updates.reduce((a, u) => ((a[u.status] = (a[u.status] || 0) + 1), a), {})))
console.log('rider on sheet', JSON.stringify(rows.reduce((a, r) => ((a[s(r.rider) || '(none)'] = (a[s(r.rider) || '(none)'] || 0) + 1), a), {})))
console.log('reschedule by old date', JSON.stringify(plan.reschedules.reduce((a, x) => { const k = x.split(' ')[3]; a[k] = (a[k] || 0) + 1; return a }, {})))
console.log('rider changes', plan.riderChanges.length); console.log(plan.riderChanges.join('\n'))
console.log('product changes', plan.productChanges.length); console.log(plan.productChanges.join('\n'))
console.log('unknown products', JSON.stringify(plan.unknownProducts)); console.log('unknown localities', JSON.stringify(plan.unknownLocalities))
console.log('UNCANCEL', plan.uncancel.join('; '))
console.log('ALREADY DELIVERED - skipped', plan.alreadyDelivered.length); console.log(plan.alreadyDelivered.join('\n')); console.log('INSERTS'); console.log(plan.inserts.map((i) => `${i.line} ${i.entry_date} ${i.customer_name} ${i.contact_1} ${i.locality} ${i.qty}x ${i.products} Rs${i.amount} ${i.sales_type} rider=${riderRows.find((r) => r.id === i.rider_id)?.name ?? '-'}`).join('\n'))
console.log('SYSTEM-ONLY TODAY'); console.log(dbOnlyToday.map((d) => `${d.order_code} ${d.status} ${d.customer_name} ${d.contact_1} ${d.locality} ${d.products} rider=${riderRows.find((r) => r.id === d.rider_id)?.name ?? '-'} ddate=${d.ddate}`).join('\n'))
fs.mkdirSync('/tmp/ad-sync', { recursive: true })
fs.writeFileSync(`/tmp/ad-sync/plan-${TODAY}.json`, JSON.stringify({ plan, dbOnlyToday: dbOnlyToday.map((d) => d.order_code) }, null, 1))
if (!APPLY) { await c.end(); process.exit(0) }

fs.mkdirSync('/vercel/share/artifacts/backups', { recursive: true })
fs.writeFileSync(`/vercel/share/artifacts/backups/deliveries-before-ad-sync-${TODAY}.json`, JSON.stringify(await q(`select * from deliveries where id = any($1)`, [plan.updates.map((u) => u.id)])))
const now = new Date().toISOString()
await c.query('begin')
try {
  for (const u of plan.updates) {
    const b = u.set
    const newStatus = ['pending', 'cancelled', 'cms', 'nwd'].includes(u.status) ? (b.rider_id ? 'assigned' : 'pending') : u.status
    await c.query(
      `update deliveries set rte=$2, list_product=coalesce($21::text, list_product), entry_date=least(coalesce($3::date, entry_date), entry_date), customer_name=$4, contact_1=$5, contact_2=$6, locality=$7, qty=$8, products=$9, product_id=$10,
         amount=$11, payment_method=$12, sales_type=$13, notes=$14, medium=$15, return_product=coalesce($22::text, return_product), rider_id=coalesce($16::uuid, rider_id), contractor_id=coalesce($17::uuid, contractor_id),
         assigned_by=case when $16::uuid is not null then $18::uuid else assigned_by end, assigned_at=case when $16::uuid is not null then $19::timestamptz else assigned_at end,
         status=$20, status_updated_at=case when status<>$20 then $19::timestamptz else status_updated_at end, updated_at=$19::timestamptz
       where id=$1`,
      [u.id, b.rte, b.entry_date, b.customer_name, b.contact_1, b.contact_2, b.locality, b.qty, b.products, b.product_id, b.amount, b.payment_method, b.sales_type, b.notes, b.medium, b.rider_id, b.contractor_id, ADMIN, now, newStatus, b.list_product, b.return_product],
    )
    if (u.needsReschedule) {
      await c.query(`update deliveries set rescheduled_to=$2, reschedule_requested_to=null, reschedule_reason=$3, reschedule_by=$4, reschedule_at=$5, reschedule_validated_by=$4, reschedule_validated_at=$5, reschedule_declined_at=null where id=$1`, [u.id, TODAY, REASON, ADMIN, now])
      await c.query(`insert into delivery_attempts (delivery_id, attempt_no, attempt_date, status, rider_id, notes) values ($1, 1, $2, $3, null, $4) on conflict (delivery_id, attempt_no) do nothing`, [u.id, u.ddate, ['cms', 'nwd'].includes(u.status) ? u.status : 'not_attempted', REASON])
      const prior = await q(`select coalesce(max(attempt_no),1) m from delivery_attempts where delivery_id=$1`, [u.id])
      await c.query(`insert into delivery_attempts (delivery_id, attempt_no, attempt_date, status, rider_id, notes) values ($1, $2, $3, 'assigned', $4, $5) on conflict (delivery_id, attempt_no) do update set attempt_date = excluded.attempt_date, status = excluded.status, rider_id = excluded.rider_id`, [u.id, Math.max(2, Number(prior[0].m) + 1), TODAY, b.rider_id, REASON])
    }
    if (u.needsUncancel) await c.query(`update deliveries set notes = concat_ws(' | ', notes, $2::text) where id=$1`, [u.id, `Reinstated from cancelled by AD list ${TODAY}`])
  }
  const inserted = []
  for (const i of plan.inserts) {
    const r = await q(
      `insert into deliveries (return_product, list_product, rte, entry_date, delivery_date, customer_name, contact_1, contact_2, locality, qty, products, product_id, amount, payment_method, sales_type, notes, medium, rider_id, contractor_id, status, assigned_at, assigned_by, created_by, status_updated_at)
       values ($22, $21, $1, coalesce($2::date, $3::date), $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, case when $16::uuid is null then null else $19::timestamptz end, case when $16::uuid is null then null else $20::uuid end, $20, $19) returning order_code`,
      [i.rte, i.entry_date, TODAY, i.customer_name, i.contact_1, i.contact_2, i.locality, i.qty, i.products, i.product_id, i.amount, i.payment_method, i.sales_type, i.notes, i.medium, i.rider_id, i.contractor_id, i.rider_id ? 'assigned' : 'pending', now, ADMIN, i.list_product, i.return_product],
    )
    inserted.push(`${i.line} ${i.customer_name} -> ${r[0].order_code}`)
  }
  await c.query('commit')
  console.log(`APPLIED: ${plan.updates.length} updated, ${inserted.length} inserted`); console.log(inserted.join('\n'))
  console.table(await q(`select coalesce(r.name,'(unassigned)') rider, count(*) n, sum(d.amount) rs from deliveries d left join riders r on r.id=d.rider_id where d.active_date=$1 and d.status<>'cancelled' group by 1 order by 2 desc`, [TODAY]))
} catch (e) { await c.query('rollback'); console.error('ROLLED BACK', e); process.exitCode = 1 }
await c.end()
