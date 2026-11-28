/**
 * Replays Manisha Ramkissen's two addition turns (13-14 Oct 2026) through the
 * LOCAL /api/inbox/ai-assist route, on a number that has exactly one open
 * Airfryer Paper order, and reports what the route now readies and what the
 * agent gate would do with it. Drafts only: nothing is sent or created.
 *
 * pnpm exec tsx scripts/replay-addition-live.ts [phone-with-one-open-order]
 */
import { createServerClient } from '@supabase/ssr'
import { createClient } from '@supabase/supabase-js'
import { decide } from '../lib/inbox-ai-agent/gate'
import type { AssistResponse } from '../lib/inbox-ai-agent/client'

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
const phone = process.argv[2] ?? '52579605'
const base = `http://localhost:${process.env.PORT ?? 3000}`

async function cookieHeader(email: string): Promise<string> {
  const admin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const { data: link, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  if (error || !link?.properties?.hashed_token) throw new Error(error?.message ?? 'no token')
  const anon = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
  const { data: verified, error: verifyError } = await anon.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: 'magiclink' })
  if (verifyError || !verified.session) throw new Error(verifyError?.message ?? 'no session')
  const jar = new Map<string, string>()
  const ssr = createServerClient(url, anonKey, { cookies: { getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })), setAll: (cs) => { for (const c of cs) c.value ? jar.set(c.name, c.value) : jar.delete(c.name) } } })
  await ssr.auth.setSession({ access_token: verified.session.access_token, refresh_token: verified.session.refresh_token })
  return [...jar.entries()].map(([n, v]) => `${n}=${v}`).join('; ')
}

const PITCH = 'Silicone Cleaning Gloves Rs 475. Free home delivery anywhere in Mauritius. Would you like to add a pair of these gloves to your order for delivery with your Airfryer Paper?'
const ORDER_1 = `1 x Airfryer Paper - Rs 475\n\n🎉 Order Confirmation 🎉\nYour order has been confirmed!\n\n📦 Delivery Date:\n✔️ Delivery is scheduled on Friday 16 October 2026`
const history = [
  { from: 'customer' as const, text: 'Is the offer still valid?' },
  { from: 'business' as const, text: 'Yes, the offer is still valid! You get 1 set and the second set free (total 200 pieces) for Rs 475. Contact number and delivery address please, so we can confirm your order.' },
  { from: 'customer' as const, text: `Pailles ${phone}` },
  { from: 'business' as const, text: ORDER_1 },
  { from: 'customer' as const, text: 'Silicone Cleaning Gloves price?' },
  { from: 'business' as const, text: PITCH },
]
const turn1 = [...history, { from: 'customer' as const, text: 'Add this also' }, { from: 'customer' as const, text: '1 pair' }, { from: 'customer' as const, text: 'Size available?' }]
const turn2 = [...turn1,
  { from: 'business' as const, text: "Thank you! The Silicone Cleaning Gloves are one-size-fits-all. 1 x Silicone Cleaning Gloves - Rs 475 added to your order. New total Rs 950, delivered together on Friday 16 October 2026." },
  { from: 'customer' as const, text: 'Hi add 1 more' }, { from: 'customer' as const, text: 'Please' }]

async function main() {
  const cookie = await cookieHeader('ai-agent@akmez.system')
  for (const [label, messages] of [['13 Oct: "Add this also / 1 pair / Size available?"', turn1], ['14 Oct: "Hi add 1 more / Please"', turn2]] as const) {
    const res = await fetch(`${base}/api/inbox/ai-assist`, {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ messages, customerName: 'Replay Customer', pageName: 'Destockage By Moris', pageId: '471644012696537', channel: 'messenger', productHint: 'Airfryer Paper', adName: 'Airfryer', adId: '120249007569940003', business: 'DBM', attachmentsReviewed: false }),
    })
    const assist = (await res.json()) as AssistResponse & { order?: { productName: string; qty: number; amount: number; deliveryDate: string; contact1: string; region: string } }
    console.log(`\n== ${label} (HTTP ${res.status})`)
    console.log({ readyToOrder: assist.readyToOrder, intent: assist.intent, missing: assist.missing, notice: assist.notice, specGap: Boolean(assist.specGap), order: assist.order ? { product: assist.order.productName, qty: assist.order.qty, amount: assist.order.amount, date: assist.order.deliveryDate, phone: assist.order.contact1, region: assist.order.region } : null })
    console.log('reply:\n' + (assist.reply ?? assist.error))
    const verdict = decide({ channel: 'messenger', business: 'DBM', ordersEnabled: true, assist, thread: { outsideWindow: false, canSend: true, adId: '120249007569940003' }, openOrders: 1, addOn: { id: 'open-airfryer-row', deliveryDate: '2026-10-16', sameProduct: false }, previousOutbound: null, today: '2026-10-15' })
    console.log('gate:', verdict.kind === 'send' ? { send: true, order: verdict.order && { products: verdict.order.products, qty: verdict.order.qty, amount: verdict.order.amount, deliveryDate: verdict.order.deliveryDate, parentDeliveryId: verdict.order.parentDeliveryId } } : { hold: verdict.reason, detail: verdict.detail })
  }
}
main().catch((e) => { console.error(e); process.exit(1) })
