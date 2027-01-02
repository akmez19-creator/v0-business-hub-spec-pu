import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { normalizeBusiness } from '@/lib/inbox/ride-with'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { LIVE_ORDER_STATUSES, orderProduct } from './duplicate-order'
import { parseOrderLines } from './order-lines'
import { isOurBusinessLine, localContactDigits, MAX_QUICK_ORDER_QTY, setSize, setTextFor, type QuickOrderProduct } from './quick-order'
import { quotePair } from './quick-pair'

const text = z.string().trim().min(1)
const phone = text.refine(value => !!localContactDigits(value) && !isOurBusinessLine(value), 'Check the customer phone number.')
const price = z.number().finite().positive()
const line = z.object({
  productId: z.string().uuid(),
  name: z.string().min(1),
  offer: z.string().regex(/^(?:b1g1|unit|set:[1-9]\d*)$/),
  qty: z.number().int().min(1).max(MAX_QUICK_ORDER_QTY),
  amount: price,
}).strict()

// Only a new manual sale may opt in. A malformed line, add-on, follow-up or
// automatic order context must never fall through to the legacy basket path.
export const quickPairRequest = z.object({
  quickPairId: z.string().uuid(),
  salesType: z.literal('sale'),
  customerName: text,
  contact1: phone,
  contact2: phone.or(z.literal('')).nullish(),
  region: text,
  deliveryDate: z.string().date(),
  pageCode: text.max(20),
  notes: z.string().nullish(),
  adId: z.string().nullish(),
  adProductId: z.string().nullish(),
  // Old callers use these summary fields. The pair uses only its two lines.
  products: z.string().optional(),
  qty: z.number().optional(),
  productLines: z.tuple([line, line]),
  amount: price,
}).strict()

type Pair = z.infer<typeof quickPairRequest>
type Db = Pick<SupabaseClient, 'from'>

// listNamesFor prefers the most common list label from the past 45 days.
// Keep that spelling only if it agrees with the offer being sold today.
export function quickPairLabel(product: QuickOrderProduct | undefined, historical: string | null) {
  if (!product) return null
  const name = product.name.trim()
  const size = setSize(product)
  const namedPack = name.match(/\b(?:set|pack) of (\d+)\b/i)
  const namedBonus = /\bB1G1\b/i.test(name)
  if ((namedPack && size > 0 && Number(namedPack[1]) !== size) ||
      (namedBonus && !product.is_b1g1) || /\bB1G1 FREE\b/i.test(name)) return null
  const label = [name, !namedPack && setTextFor(product), product.is_b1g1 && !namedBonus && 'B1G1']
    .filter(Boolean).join(' - ')
  return historical && orderProduct(historical) === orderProduct(label) ? historical : label
}

export async function verifyQuickPair(db: Db, pair: Pair) {
  const { data, error } = await db.from('products')
    .select('id, name, price, bundle_prices, is_b1g1, has_variants, sold_out, promo_price, product_variants(id)')
    .eq('is_active', true).in('id', pair.productLines.map(item => item.productId))
  if (error || !data) return { status: 503, error: 'Could not check both products. Refresh Quick Order and try again.' }
  const quote = quotePair(data, pair.productLines)
  if ('error' in quote) return { status: 409, error: quote.error }
  if (quote.total !== pair.amount || quote.lines.some((item, index) => {
    const selected = pair.productLines[index]
    return item.productId !== selected.productId || item.name !== selected.name || item.offer !== selected.offer ||
      item.qty !== selected.qty || item.amount !== selected.amount
  })) {
    return { status: 409, error: 'The products, offers or prices changed. Refresh Quick Order and check both items before saving.' }
  }
  return { catalogue: data, lines: quote.lines }
}

/** Verify the rows returned by the single insert in request order. The
 * additional columns stay on the server and never enter the public links. */
function matchesQuickPairReceipt(expected: Record<string, unknown>[], saved: Record<string, unknown>[] | null) {
  const same = ['id', 'reply_token', 'parent_delivery_id', 'product_id', 'products', 'list_product',
    'created_by', 'delivery_date', 'contact_1', 'contact_2', 'medium', 'locality', 'customer_name',
    'notes', 'rider_id', 'contractor_id', 'sales_type', 'status']
  return expected.length === 2 && saved?.length === 2 && expected.every((row, i) =>
    same.every(field => saved[i][field] === row[field]) &&
    Number(saved[i].qty) === row.qty && Number(saved[i].amount) === row.amount)
}

type SavedRow = { id: string; reply_token: string; products: string } & Record<string, unknown>

// Static column names only. Unspecified columns (including the order code)
// keep their database defaults, just as with the original Supabase insert.
const columns = `id, customer_name, contact_1, contact_2, locality, rte, contractor_id, rider_id, assigned_at,
  sales_type, notes, return_product, source_delivery_id, ad_id, parent_delivery_id, status, entry_date,
  delivery_date, created_by, medium, products, qty, amount, reply_token, reply_token_created_at,
  product_id, list_product`

/** Use the same connection for the locks, latest-order check, insert and
 * verification. READ COMMITTED gives the check a fresh snapshot after the
 * locks. Only manual pairs take these locks. No legacy sale is redirected. */
export async function saveQuickPair(pair: Pair, catalogue: QuickOrderProduct[], rows: Record<string, unknown>[]) {
  const phones = [...new Set([pair.contact1, pair.contact2].map(value => localContactDigits(value ?? ''))
    .filter((phone): phone is string => !!phone))].sort()
  const failed = { status: 503, error: 'Could not verify both products. Check the customer’s orders before trying again.' }
  if (!phones.length || rows.length !== 2) return failed
  let db: Awaited<ReturnType<typeof connectInboxDatabase>> | undefined
  let committed = false
  try {
    db = await connectInboxDatabase()
    await db.query('begin isolation level read committed')
    await db.query("set local lock_timeout='2s'")
    await db.query("set local statement_timeout='6s'")
    for (const phone of phones) {
      const lock = await db.query<{ acquired: boolean }>(
        'select pg_try_advisory_xact_lock(hashtextextended($1::text, 0)) as acquired',
        ['quick-pair:' + pair.deliveryDate + ':' + phone],
      )
      if (lock.rows[0]?.acquired !== true) {
        return { status: 409, error: 'Another agent is saving an order for this phone and date. Refresh and check the existing order.' }
      }
    }
    const open = await db.query(`select contact_1, contact_2, product_id, products, medium
      from public.deliveries where active_date = $1::date and status::text = any($2::text[]) and cancelled_at is null
      and (regexp_replace(contact_1, '[^0-9]', '', 'g') = any($3::text[])
        or regexp_replace(contact_2, '[^0-9]', '', 'g') = any($3::text[]))`,
      [pair.deliveryDate, LIVE_ORDER_STATUSES, phones.flatMap(phone => [phone, '230' + phone])])
    for (const existing of open.rows) {
      // Older rows can have offer labels, counts or several products in one
      // line. Keep a known catalogue ID authoritative over inferred models.
      const legacy = existing.product_id ? [] : parseOrderLines(existing.products, catalogue)
      const item = pair.productLines.find(line => existing.product_id === line.productId ||
        orderProduct(existing.products) === orderProduct(line.name) ||
        legacy.some(part => part.product?.id === line.productId || orderProduct(part.rawText) === orderProduct(line.name)))
      if (item) return {
        status: 409,
        error: item.name + ' is already on an open order for this phone and date. Check the existing order before saving.',
      }
      // An agent may have created the drop while this panel was open.
      if (localContactDigits(existing.contact_1 ?? '') === localContactDigits(pair.contact1) &&
          (!existing.medium || normalizeBusiness(existing.medium) === normalizeBusiness(pair.pageCode))) {
        return { status: 409, error: 'An order is already open for this delivery. Refresh and check the add-on option.' }
      }
    }
    const result = await db.query<SavedRow>(`insert into public.deliveries (${columns})
      select ${columns} from jsonb_populate_recordset(null::public.deliveries, $1::jsonb)
      returning id, reply_token, parent_delivery_id, product_id, products, list_product, qty, amount,
        created_by, delivery_date::text, contact_1, contact_2, medium, locality, customer_name,
        notes, rider_id, contractor_id, sales_type, status`, [JSON.stringify(rows)])
    const saved = rows.flatMap(row => result.rows.filter(item => item.reply_token === row.reply_token))
    if (result.rows.length !== 2 || !matchesQuickPairReceipt(rows, saved)) return failed
    await db.query('commit')
    committed = true
    return { data: saved }
  } catch (cause) {
    if ((cause as { code?: string })?.code === '23505') {
      return { status: 409, error: 'This order may already exist. Refresh and check the customer’s orders before trying again.' }
    }
    return failed
  } finally {
    if (!committed) await db?.query('rollback').catch(() => {})
    await db?.end().catch(() => {})
  }
}
