/**
 * Sends since --since that STATED an addition to an existing order ("I will add
 * 1 pair to your order ... Rs 950") but created no row, then checks whether the
 * item was booked afterwards by a human under the same number. The rest are
 * the customers still waiting for what the AI promised.
 *
 *   pnpm exec tsx scripts/unbooked-additions.ts --since 2026-10-12                       # report only
 *   pnpm exec tsx scripts/unbooked-additions.ts --since 2026-10-12 --apply --date 2026-10-16
 *
 * --apply creates each missing row through the LOCAL /api/extension route as the
 * AI agent user (order code, contractor, rider fee as any other order), riding
 * with the customer's open order (parentDeliveryId) on the given date.
 */
import { createServerClient } from '@supabase/ssr'
import { createClient } from '@supabase/supabase-js'
import { containsConfirmationTemplate, statesOrderAddition } from '../lib/inbox/assist-prompt'
import { extensionBody } from '../lib/inbox-ai-agent/client'
import type { OrderPlan, BusinessCode } from '../lib/inbox-ai-agent/contract'

const arg = (k: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : undefined }
const since = arg('--since') ?? '2026-10-12'
const apply = process.argv.includes('--apply')
const date = arg('--date') ?? '2026-10-16'
const base = `http://localhost:${process.env.PORT ?? 3000}`
const AGENT_EMAIL = 'ai-agent@akmez.system'

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })

type Audit = { id: string; created_at: string; customer_name: string | null; sent_text: string | null; order_action: string | null; ai_order: Record<string, unknown> | null; sent_order: Record<string, unknown> | null; business: string | null; thread_key: string | null; channel: string | null }
type Delivery = { id: string; contact_1: string | null; contact_2: string | null; products: string | null; qty: number | null; amount: number | null; status: string | null; delivery_date: string | null; active_date: string | null; created_at: string; parent_delivery_id: string | null; medium: string | null; customer_name: string | null; locality: string | null; product_id: string | null; ad_id: string | null }
type Row = { audit: Audit; phone: string | null; productId: string; product: string; qty: number; price: number; openOrder: Delivery | null; bookedLater: Delivery | null; reason?: string }

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()
const phoneOf = (o: Record<string, unknown> | null) => { const m = String(o?.contact1 ?? '').replace(/\D/g, '').match(/(5\d{7})$/); return m ? m[1] : null }

async function cookieHeader(email: string): Promise<string> {
  const { data: link, error } = await db.auth.admin.generateLink({ type: 'magiclink', email })
  if (error || !link?.properties?.hashed_token) throw new Error(error?.message ?? 'no token')
  const anon = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
  const { data: verified, error: verifyError } = await anon.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: 'magiclink' })
  if (verifyError || !verified.session) throw new Error(verifyError?.message ?? 'no session')
  const jar = new Map<string, string>()
  const ssr = createServerClient(url, anonKey, { cookies: { getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })), setAll: (cs) => { for (const c of cs) c.value ? jar.set(c.name, c.value) : jar.delete(c.name) } } })
  await ssr.auth.setSession({ access_token: verified.session.access_token, refresh_token: verified.session.refresh_token })
  return [...jar.entries()].map(([n, v]) => `${n}=${v}`).join('; ')
}

async function main() {
  const audits: Audit[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('inbox_reply_audits').select('id,created_at,customer_name,sent_text,order_action,ai_order,sent_order,business,thread_key,channel').gte('created_at', `${since}T00:00:00Z`).order('created_at').range(from, from + 999)
    if (error) throw error
    audits.push(...(data as Audit[]))
    if (!data || data.length < 1000) break
  }
  const additions = audits.filter((a) => a.sent_text && !containsConfirmationTemplate(a.sent_text) && statesOrderAddition(a.sent_text))
  const unbooked = additions.filter((a) => (a.order_action ?? 'none') === 'none')
  console.log(`sends since ${since}: ${audits.length}; stated an addition: ${additions.length}; of which created nothing: ${unbooked.length}`)

  const productIds = [...new Set(unbooked.map((a) => String((a.ai_order ?? a.sent_order)?.productId ?? '')).filter(Boolean))]
  const { data: prods } = await db.from('products').select('id,name,price').in('id', productIds)
  const catalogue = new Map((prods ?? []).map((p: { id: string; name: string; price: number | null }) => [p.id, p]))

  const rows: Row[] = []
  for (const a of unbooked) {
    const o = a.ai_order ?? a.sent_order
    const phone = phoneOf(o)
    const productId = String(o?.productId ?? '')
    const cat = catalogue.get(productId)
    const product = cat?.name ?? ''
    const qty = Number(o?.qty ?? 1) || 1
    const price = qty * (Number(cat?.price ?? 0) || 0)
    if (!phone) { rows.push({ audit: a, phone, productId, product, qty, price, openOrder: null, bookedLater: null, reason: 'no phone on the draft' }); continue }
    const { data: dels, error } = await db.from('deliveries').select('id,contact_1,contact_2,products,qty,amount,status,delivery_date,active_date,created_at,parent_delivery_id,medium,customer_name,locality,product_id,ad_id').or(`contact_1.eq.${phone},contact_2.eq.${phone}`).gte('created_at', '2026-09-15').order('created_at')
    if (error) throw error
    const list = (dels ?? []) as Delivery[]
    const sameItem = (d: Delivery) => (productId && d.product_id === productId) || norm(d.products) === norm(product)
    const bookedLater = list.find((d) => new Date(d.created_at) >= new Date(new Date(a.created_at).getTime() - 2 * 60000) && sameItem(d) && d.status !== 'cancelled') ?? null
    const openOrder = list.filter((d) => ['pending', 'assigned'].includes(d.status ?? '') && !d.parent_delivery_id && new Date(d.created_at) <= new Date(a.created_at)).at(-1) ?? null
    rows.push({ audit: a, phone, productId, product, qty, price, openOrder, bookedLater, reason: !product ? 'no product on the draft' : !openOrder ? 'no open order on this number to ride with' : undefined })
  }

  // One line per customer+item: the AI often repeated the promise. Keep the LAST send (the final quantity).
  const seen = new Map<string, Row>()
  for (const r of rows) seen.set(`${r.phone}|${r.productId || norm(r.product)}`, r)
  const distinct = [...seen.values()]
  const bookedByHuman = distinct.filter((r) => r.bookedLater)
  const toCreate = distinct.filter((r) => !r.bookedLater && !r.reason && r.openOrder && r.price > 0)
  const cannot = distinct.filter((r) => !r.bookedLater && !toCreate.includes(r))

  console.log(`\ndistinct customer+item promises: ${distinct.length}`)
  console.log(`  booked afterwards by a human: ${bookedByHuman.length}`)
  console.log(`  still missing, can be created: ${toCreate.length}  (Rs ${toCreate.reduce((s, r) => s + r.price, 0).toLocaleString('en-GB')})`)
  console.log(`  still missing, cannot: ${cannot.length}`)
  console.log('\nTO CREATE')
  for (const r of toCreate) console.log(`  ${r.audit.created_at.slice(0, 16)} ${r.audit.customer_name} ${r.phone} | ${r.qty} x ${r.product} Rs ${r.price} | rides with ${r.openOrder!.qty} x ${r.openOrder!.products} (${r.openOrder!.active_date ?? r.openOrder!.delivery_date}, ${r.openOrder!.status}, ${r.openOrder!.medium}) ${r.openOrder!.locality ?? ''}`)
  console.log('\nBOOKED AFTERWARDS BY A HUMAN')
  for (const r of bookedByHuman) console.log(`  ${r.audit.created_at.slice(0, 16)} ${r.audit.customer_name} ${r.phone} | ${r.product} -> row ${r.bookedLater!.created_at.slice(0, 16)} (${r.bookedLater!.qty} x, ${r.bookedLater!.active_date ?? r.bookedLater!.delivery_date})`)
  console.log('\nCANNOT')
  for (const r of cannot) console.log(`  ${r.audit.created_at.slice(0, 16)} ${r.audit.customer_name} ${r.phone} | ${r.qty} x ${r.product} Rs ${r.price} | ${r.reason ?? 'Rs 0 price'}`)

  if (!apply) return
  // --only 57800760,57288363:1  = these phones only; ":n" overrides the quantity (the AI's qty was the new TOTAL for Doger).
  const only = new Map((arg('--only') ?? '').split(',').filter(Boolean).map((s) => { const [ph, q] = s.split(':'); return [ph, q ? Number(q) : null] as const }))
  const chosen = only.size ? toCreate.filter((r) => only.has(r.phone!)) : toCreate
  const cookie = await cookieHeader(AGENT_EMAIL)
  console.log(`\nCREATING ${chosen.length} rows for ${date} through ${base}/api/extension`)
  for (const r0 of chosen) {
    const q = only.get(r0.phone!)
    const r = q ? { ...r0, qty: q, price: (r0.price / r0.qty) * q } : r0
    const p = r.openOrder!
    const plan: OrderPlan = {
      customerName: p.customer_name ?? r.audit.customer_name ?? '', contact1: p.contact_1 ?? r.phone!, contact2: p.contact_2 ?? '',
      region: p.locality ?? '', productId: r.productId, products: r.product, qty: r.qty, amount: r.price,
      deliveryDate: date, notes: `Added from chat ${r.audit.created_at.slice(0, 10)} - AI promised the addition, booked 15 Oct`,
      pageCode: (p.medium ?? r.audit.business ?? 'DBM') as BusinessCode, adId: p.ad_id, parentDeliveryId: p.id,
    }
    const res = await fetch(`${base}/api/extension`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(extensionBody(plan, { adId: p.ad_id })) })
    const body = await res.json().catch(() => ({}))
    console.log(res.ok && body.success ? `  created ${body.orderId} ${r.audit.customer_name} ${r.qty} x ${r.product} Rs ${r.price}` : `  FAILED ${r.audit.customer_name}: ${res.status} ${body.error ?? JSON.stringify(body).slice(0, 200)}`)
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}
main().catch((e) => { console.error(e); process.exit(1) })
