'use server'

import { muToday } from '@/lib/business-date'
import { pastAddressIntent } from './inbox/address-history'
import { revalidatePath } from 'next/cache'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { refreshDailyStockCounts } from '@/lib/daily-stock-refresh'
import { listNamesFor } from '@/lib/list-labels'
import { ITEM_CHANGE_LINE, itemChangeNote, readItemChange, withoutItemChange } from '@/lib/stock/item-change'
import { sheetPrintedBefore } from '@/lib/stock/return-check'

/**
 * A unit handed to a client FROM THE VAN (extra at the door, or the product taken in an "Other item" swap)
 * leaves the van: consume one open unit of that product on the rider - a leftover line first, then a CMS /
 * refused / postponed row - so the van table and the hand-back list do not keep counting it.
 */
async function consumeVanUnits(db: ReturnType<typeof createAdminClient>, riderId: string | null, productName: string, qty: number, note: string) {
  if (!riderId || qty <= 0) return 0
  const key = productName.trim().toLowerCase()
  let left = qty
  const now = new Date().toISOString()
  const { data: leftovers } = await db.from('return_collections').select('id, qty, product_name').eq('rider_id', riderId).eq('verified', false)
  for (const l of (leftovers ?? []).filter((x) => (x.product_name ?? '').trim().toLowerCase() === key)) {
    if (left <= 0) break
    await db.from('return_collections').update({ verified: true, verified_at: now, condition: 'sold_from_van', notes: note }).eq('id', l.id)
    left -= Math.max(1, Number(l.qty) || 1)
  }
  if (left > 0) {
    const { data: held } = await db.from('deliveries').select('id, qty, status, products, delivery_notes').eq('rider_id', riderId).not('stock_verified', 'is', true).in('status', ['cms', 'nwd'])
    for (const h of (held ?? []).filter((x) => (x.products ?? '').trim().toLowerCase() === key)) {
      if (left <= 0) break
      // SOLD FROM THE VAN marker (owner, 9 Nov): the CMS reason stays, the note is appended, so returns and the
      // day reconciliation know this unit is NOT coming back - it went to another client (Sanjiven's sealer -> Alain).
      await db.from('deliveries').update({ stock_verified: true, stock_verified_at: now, delivery_notes: [h.delivery_notes, `SOLD FROM VAN: ${note}`].filter(Boolean).join(' | ') }).eq('id', h.id)
      left -= Math.max(1, Number(h.qty) || 1)
    }
  }
  if (left > 0) {
    // 3rd source: a POSTPONED client's unit still riding on the van. That client's order loses its "on van" mark
    // (the store re-issues it on his day) and is no longer expected back.
    const { data: carried } = await db.from('deliveries').select('id, qty, products, delivery_notes').eq('rider_id', riderId).eq('stock_out', true).in('status', ['pending', 'assigned']).gte('active_date', now.slice(0, 10))
    for (const c of (carried ?? []).filter((x) => (x.products ?? '').trim().toLowerCase() === key)) {
      if (left <= 0) break
      await db.from('deliveries').update({ stock_out: false, stock_out_at: null, stock_out_by: null, van_qty: 0, replacement_from_van: false, reschedule_stock_mode: null, delivery_notes: [c.delivery_notes, `SOLD FROM VAN: ${note} - re-issue from the store on his day`].filter(Boolean).join(' | ') }).eq('id', c.id)
      left -= Math.max(1, Number(c.qty) || 1)
    }
  }
  return qty - Math.max(0, left)
}

export type RoundOutcome =
  | {
      kind: 'delivered'
      payment: 'cash' | 'juice' | 'bank'
      amount: number
      note?: string
      /** Units the client actually took (order qty > 1 and he took fewer): the rest stays on the van as a leftover. */
      qtyTaken?: number
      /** Products the client ADDED at the door (sold from the van): each becomes its own delivered order for the same client. */
      extras?: { productId: string; qty: number; amount: number }[]
    }
  /** Client took ANOTHER product than booked: the new one goes on the order, the booked units come back to stock. */
  | { kind: 'swapped'; productId: string; qty: number; payment: 'cash' | 'juice' | 'bank'; amount: number; note?: string }
  | { kind: 'cms'; note: string }
  /** The store had nothing to load: not a return, nothing on the van - the order rolls to the next day. */
  | { kind: 'no_stock'; date: string; note?: string }
  /** `locality`: the client gave a different place - the order is re-routed (and un-assigned so the storekeeper puts it on the right van). */
  /**
   * `item`: the client wants ANOTHER item (or another quantity) on the new day. The order carries the new item from
   * then on; the booked units that were on the van come back to the store. `productId` omitted = same product.
   */
  | { kind: 'postpone'; date: string; note?: string; locality?: string; item?: { productId?: string; qty: number; amount: number } }

/**
 * A contractor (or admin) records the outcome of ONE order of a finished
 * round - the in-app equivalent of the rider's result sheet.
 *
 * Writes the same columns the sheet import wrote, so money, returns and the
 * carry-over panel behave identically whichever way the result arrived:
 *  - delivered: delivered_at, payment_method, payment_cash/juice/bank = amount, payment_status;
 *  - cms: status cms + the reason in delivery_notes;
 *  - postpone: rescheduled_to + validation stamps + delivery_attempts, rider kept.
 * The stock-out tick is set (the goods were on the van).
 *
 * AUDIT: a delivered amount different from the booked amount is accepted but
 * written into delivery_notes as "CHANGED BY <who>: Rs booked -> Rs taken", so
 * the owner can see every change a contractor made.
 */
/** Earliest day a postponement may land on: same rule as a new booking (cut-off 23:30 in settings, scheme, holidays). */
async function earliestPostponeDay(db: ReturnType<typeof createAdminClient>): Promise<string> {
  const { firstDeliveryDate } = await import('@/lib/orders/quick-order')
  const { data: s } = await db.from('extension_settings').select('holidays, cutoff_time, delivery_day_scheme, pinned_delivery_date').eq('id', 1).single()
  const nowMU = new Date(new Date().toLocaleString('en-US', { timeZone: 'Indian/Mauritius' }))
  return firstDeliveryDate(nowMU, String(s?.cutoff_time ?? '20:00'), (s?.delivery_day_scheme as Record<string, string | number | null | undefined>) ?? {}, Array.isArray(s?.holidays) ? s!.holidays : [], typeof s?.pinned_delivery_date === 'string' ? s.pinned_delivery_date : null)
}

/**
 * The store's count of a round after one of its orders changed: expected cash = the cash of the round's delivered
 * orders now (same rule as recountCollectedCash), counted money untouched, shortage / surplus / status follow.
 */
async function resyncStoreCount(db: ReturnType<typeof createAdminClient>, input: { contractorId: string; date: string; why: string }) {
  const { data: session } = await db.from('cash_collection_sessions').select('id, expected_cash, collected_cash, notes').eq('contractor_id', input.contractorId).eq('collection_date', input.date).order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (!session) return
  const rows: { payment_cash: number | string | null }[] = []
  for (let from = 0; ; from += 1000) {
    const { data } = await db.from('deliveries').select('payment_cash').eq('contractor_id', input.contractorId).eq('active_date', input.date).eq('status', 'delivered').neq('payment_cash', 0).order('id').range(from, from + 999)
    rows.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  const expected = rows.reduce((t, r) => t + Number(r.payment_cash || 0), 0)
  const counted = Number(session.collected_cash || 0)
  if (expected === Number(session.expected_cash)) return
  await db.from('cash_collection_sessions').update({
    expected_cash: expected,
    shortage: counted < expected ? expected - counted : 0,
    surplus: counted > expected ? counted - expected : 0,
    status: counted === expected ? 'matched' : counted > expected ? 'over' : 'short',
    notes: [session.notes, `Expected Rs ${Number(session.expected_cash).toLocaleString()} -> Rs ${expected.toLocaleString()} (${input.why})`].filter(Boolean).join(' | '),
    updated_at: new Date().toISOString(),
  }).eq('id', session.id)
}

// Results and the map use different wording. Only carry a move *to the
// current place*, never a superseded destination or a same-town change.
function regionChangeTo(text: string | null, locality: string | null) {
  const target = locality?.trim().toLowerCase()
  if (!target || !text) return null
  for (const match of text.matchAll(/\bRegion (?:changed |change: )([^|\n]+?)\s*(?:->|→)\s*([^|\n]+?)(?: by [^|\n]+)?(?=\s*(?:[|\n]|$))/gi)) {
    if (match[2].trim().toLowerCase() === target && match[1].trim().toLowerCase() !== target) return match[0].trim()
  }
  return null
}

// A later result can replace delivery_notes. Keep the move and any explicit
// address intent, without copying earlier stock or item instructions to a new attempt.
function keepRegionChange(reason: string, order: { locality: string | null; reschedule_reason: string | null; delivery_notes: string | null }) {
  const prior = [order.reschedule_reason ?? '', withoutItemChange(order.delivery_notes)]
  const marker = regionChangeTo(prior[0], order.locality) ?? regionChangeTo(prior[1], order.locality)
  if (!marker || regionChangeTo(reason, order.locality)) return reason
  const priorIntent = pastAddressIntent(prior.join(' | '))
  const intent = priorIntent && !pastAddressIntent(reason) && prior.flatMap(text => text.split(' | '))
    .find(part => pastAddressIntent(part) === priorIntent)?.replace(marker, '').replace(/^Postponed by .+? after the round: /, '').trim()
  return [reason, intent, marker].filter(Boolean).join(' | ')
}

export async function recordRoundOutcome(deliveryId: string, outcome: RoundOutcome, roundDate?: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' }
  const db = createAdminClient()

  const { data: profile } = await db.from('profiles').select('role, name, contractor_id').eq('id', user.id).single()
  if (!profile) return { error: 'Profile not found' }
  const { data: d } = await db
    .from('deliveries')
    .select('id, order_code, customer_name, status, amount, rider_id, contractor_id, delivery_date, rescheduled_to, active_date, stock_out_at, cancel_reason, locality, reschedule_reason, delivery_notes')
    .eq('id', deliveryId)
    .single()
  if (!d) return { error: 'Order not found' }
  if (d.status === 'cancelled' && d.cancel_reason === 'Permanently cancelled in Stock Out: no stock') {
    return { error: 'This no-stock order was permanently cancelled in Stock Out.' }
  }

  const round0 = roundDate && /^\d{4}-\d{2}-\d{2}$/.test(roundDate) ? roundDate : d.active_date
  // The rider who actually drove this order on the round (attempt history). If the order has since been
  // released / reassigned (e.g. "not working tomorrow" pressed before his results came in), the round result
  // still belongs to HIM: a delivered/CMS entry pulls the order back onto his name.
  const { data: attempt } = await db.from('delivery_attempts').select('rider_id, riders(contractor_id)').eq('delivery_id', deliveryId).eq('attempt_date', round0).not('rider_id', 'is', null).order('attempt_no', { ascending: false }).limit(1).maybeSingle()
  const attemptRider = (attempt?.rider_id as string | null) ?? null
  const attemptContractor = ((attempt as unknown as { riders?: { contractor_id?: string | null } | null })?.riders?.contractor_id as string | null) ?? null

  // Ownership: admin/manager/storekeeper may act on anything (the storekeeper corrects a round on the
  // contractor's behalf when the van count disagrees); a contractor only on his own riders' orders - current
  // rider OR the rider who attempted it on that round.
  if (!['admin', 'manager', 'storekeeper'].includes(profile.role)) {
    // A rider (Kheyur) records results for HIS OWN orders only: current rider or the rider of the round.
    if (profile.role === 'rider') {
      const { data: me } = await db.from('riders').select('id').eq('profile_id', user.id).maybeSingle()
      if (!me || (d.rider_id !== me.id && attemptRider !== me.id)) return { error: 'This order is not on your van' }
    } else if (profile.role !== 'contractor') return { error: 'Not allowed' }
    else {
    const { data: own } = await db.from('contractors').select('id').eq('profile_id', user.id).maybeSingle()
    const myContractor = own?.id ?? profile.contractor_id
    const { data: rider } = d.rider_id ? await db.from('riders').select('contractor_id').eq('id', d.rider_id).single() : { data: null }
    if (!myContractor || (rider?.contractor_id !== myContractor && d.contractor_id !== myContractor && attemptContractor !== myContractor)) return { error: 'This order is not on one of your vans' }
    }
  }
  const now = new Date().toISOString()
  const who = profile.name || user.email || 'contractor'
  let liftedTo: string | null = null
  // Older pending orders may have the move only in delivery_notes.
  const preservedReason = keepRegionChange(d.reschedule_reason ?? '', d)
  const preserveMove = preservedReason && preservedReason !== d.reschedule_reason ? { reschedule_reason: preservedReason } : {}

  // Delivered / swapped / CMS on a round = the attempting rider's result. If the order was moved to someone
  // else in the meantime, bring it back to him and drop the hand-back line that move created.
  if (attemptRider && d.rider_id !== attemptRider && (outcome.kind === 'delivered' || outcome.kind === 'swapped' || outcome.kind === 'cms')) {
    const { error } = await db.from('deliveries').update({ rider_id: attemptRider, contractor_id: attemptContractor, replacement_from_van: false, updated_at: now }).eq('id', deliveryId)
    if (error) return { error: error.message }
    await db.from('return_collections').delete().eq('delivery_id', deliveryId).eq('rider_id', attemptRider).eq('verified', false).or('notes.ilike.%moved to%,notes.ilike.%released%,notes.ilike.%reassigned%')
    d.rider_id = attemptRider
    d.contractor_id = attemptContractor
  }

  // REVISION of an outcome already recorded for this round. Allowed until the money or the goods have
  // been settled downstream (collected / counted / transferred / received into store) - after that
  // a change would contradict a total somebody has already signed; the admin corrects it then.
  // `active_date` = coalesce(rescheduled_to, delivery_date), so a postponement is only visible against the ROUND the
  // contractor is closing (passed in by the page); without it the row's own dates cannot tell.
  const round = roundDate && /^\d{4}-\d{2}-\d{2}$/.test(roundDate) ? roundDate : d.active_date
  const postponedOffRound = !!d.rescheduled_to && d.rescheduled_to > round
  const alreadyClosed = !['pending', 'assigned'].includes(d.status) || postponedOffRound
  let overrideNote: string | null = null
  let resyncCount: { contractorId: string; date: string; why: string } | null = null
  if (alreadyClosed) {
    const { data: lock } = await db
      .from('deliveries')
      .select('cash_collected, juice_collected, contractor_cash_counted_at, contractor_juice_counted_at, juice_transferred_at, stock_verified, van_confirmed_by, delivered_at, payment_cash, payment_juice, payment_bank, contractor_id')
      .eq('id', deliveryId)
      .single()
    const reasons: string[] = []
    if (lock?.cash_collected) reasons.push('cash already collected by the store')
    if (lock?.juice_collected) reasons.push('juice already collected')
    if (lock?.contractor_cash_counted_at) reasons.push('cash already counted')
    if (lock?.juice_transferred_at) reasons.push('juice already transferred')
    // `stock_verified` + `van_confirmed_by` = the storekeeper closed the unit as KEPT ON THE VAN for this round
    // (settle / auto-keep), not received back: the rider is delivering it today, so his result is still editable.
    if (lock?.stock_verified && !lock?.van_confirmed_by) reasons.push('goods already received by the store')
    // SAME RESULT, SAME MONEY = nothing to correct (Patrice re-saved christel AK-1017325 "Delivered, Juice Rs 475"
    // on 26 Nov, 5 Dec): it took her Rs 475 out of his Rs 7,897 transfer and wrote a -475 adjustment for nothing.
    // Only a note is kept; the counted / transferred marks and the transfer stay as they are.
    const before = { cash: Number(lock?.payment_cash) || 0, juice: Number(lock?.payment_juice) || 0, bank: Number(lock?.payment_bank) || 0 }
    const sameMoney = outcome.kind === 'delivered' && d.status === 'delivered' && !postponedOffRound
      && !outcome.qtyTaken && !outcome.extras?.length
      && before[outcome.payment] === Number(outcome.amount) && before.cash + before.juice + before.bank === Number(outcome.amount)
    if (reasons.length && sameMoney) {
      if (outcome.note?.trim()) {
        const { data: cur } = await db.from('deliveries').select('delivery_notes').eq('id', deliveryId).single()
        await db.from('deliveries').update({ delivery_notes: [cur?.delivery_notes, `${outcome.note.trim()} (${who})`].filter(Boolean).join('\n'), updated_at: now }).eq('id', deliveryId)
      }
      return { success: true, liftedTo: null, unchanged: true }
    }
    const canOverride = ['admin', 'manager', 'storekeeper'].includes(profile.role)
    // Owner, 5 Dec: the contractor must be able to correct a round after the store counted it (shortage days).
    // MONEY locks are lifted for him too - the counted/transferred amount is written as a negative adjustment
    // below, so nothing disappears. GOODS already received back into the store stay staff-only (stock counts).
    const goodsReceived = !!(lock?.stock_verified && !lock?.van_confirmed_by)
    if (goodsReceived && !canOverride) return { error: 'Cannot change: goods already received by the store - ask the storekeeper or admin' }
    if (reasons.length && !canOverride && profile.role !== 'contractor') return { error: `Cannot change: ${reasons.join(', ')} - ask your contractor or the storekeeper` }
    // Storekeeper/admin override: the collection this order sat in is reopened for this order (the
    // collected/counted/transferred marks are cleared) so the corrected money is collected again properly.
    // ANY CHANGE AFTER THE MONEY WAS COUNTED / TRANSFERRED NEEDS AN ADJUSTMENT (owner, 5 Nov). The amount that was
    // already counted or transferred for this order is written as a NEGATIVE adjustment on the round; the new
    // outcome's money comes in as fresh, uncounted money. The transfer record itself (amount, reference,
    // screenshot) is never erased - it describes a real bank transfer.
    // THE STORE ALREADY COUNTED THIS ROUND (owner, 5 Dec: storekeeper edited Al-Hussein AK-1014402 Rs 999 -> Rs 0 on
    // 10 Nov, the sheet said Rs 20,723 but every shortage still read the count's frozen Rs 21,247). The cash side is
    // then corrected ON THE COUNT: its expected cash is recomputed from the orders after the change (below), the
    // order's cash marks stay (it must not be collected a second time, and one row carries the whole day's count),
    // and no cash adjustment is written (the count itself now says it). Juice is unchanged: its shortage is read
    // live from the rows.
    const sessionContractor = (lock?.contractor_id as string | null) ?? attemptContractor ?? d.contractor_id
    const { data: storeCount } = reasons.length && sessionContractor
      ? await db.from('cash_collection_sessions').select('id').eq('contractor_id', sessionContractor).eq('collection_date', round).limit(1).maybeSingle()
      : { data: null }
    if (storeCount) resyncCount = { contractorId: sessionContractor!, date: round, why: `${d.order_code} ${d.customer_name ?? ''} changed by ${who}` }
    if (reasons.length) {
      const adj: { kind: 'cash' | 'juice' | 'bank'; amount: number }[] = []
      if (!storeCount && (lock?.contractor_cash_counted_at || lock?.cash_collected) && Number(lock?.payment_cash) > 0) adj.push({ kind: 'cash', amount: -Number(lock!.payment_cash) })
      if ((lock?.juice_transferred_at || lock?.contractor_juice_counted_at || lock?.juice_collected) && Number(lock?.payment_juice) > 0) adj.push({ kind: 'juice', amount: -Number(lock!.payment_juice) })
      for (const a of adj) await db.from('payment_adjustments').insert({ delivery_id: deliveryId, rider_id: d.rider_id, contractor_id: lock?.contractor_id ?? d.contractor_id, round_date: round, kind: a.kind, amount: a.amount, reason: `${d.order_code} ${d.customer_name ?? ''}: result changed by ${who} after the ${a.kind} was ${a.kind === 'juice' ? 'transferred' : 'counted'} (was Rs ${Math.abs(a.amount)})`, created_by: user.id })
    }
    const collectionReset = reasons.length
      ? { ...(storeCount ? {} : { cash_collected: false, cash_collected_at: null, cash_collected_by: null, contractor_cash_counted: null, contractor_cash_counted_at: null, contractor_cash_denoms: null }),
          juice_collected: false, juice_collected_at: null, juice_collected_by: null, contractor_juice_counted: null, contractor_juice_counted_at: null,
          juice_transferred_at: null,
          stock_verified: false, stock_verified_at: null, stock_verified_by: null }
      : {}
    overrideNote = reasons.length ? `Collection reset by ${who} (${reasons.join(', ')})` : null
    // Undo the previous outcome so the new one is applied on a clean row.
    // Carried-forward rows reached this round via rescheduled_to = round; fresh rows via delivery_date = round.
    const restoredReschedule = postponedOffRound ? (d.delivery_date === round ? null : round) : d.rescheduled_to
    // A previous "Other item" put the booked product on the hand-back list and the taken product on the order:
    // restore the booked product and drop that hand-back line, otherwise the stock would count both.
    const { data: swapLine } = await db.from('return_collections').select('id, product_name, qty').eq('delivery_id', deliveryId).eq('verified', false).ilike('notes', '%client took%instead%').maybeSingle()
    const productRestore = swapLine ? { products: swapLine.product_name, qty: swapLine.qty, list_product: (await listNamesFor(db, [swapLine.product_name as string])).get(swapLine.product_name as string) ?? swapLine.product_name, product_id: (await db.from('products').select('id').eq('name', swapLine.product_name).eq('is_active', true).maybeSingle()).data?.id ?? null } : {}
    if (swapLine) await db.from('return_collections').delete().eq('id', swapLine.id)
    // A previous POSTPONE WITH ANOTHER ITEM on this round: put the booked item back on the order and drop the
    // hand-back line it wrote, so the corrected result starts from what was really on the van.
    const { data: prevRow } = await db.from('deliveries').select('delivery_notes').eq('id', deliveryId).single()
    const prevChange = readItemChange(prevRow?.delivery_notes as string | null, round)
    let itemRestore: Record<string, unknown> = {}
    if (prevChange) {
      const { data: wasProduct } = await db.from('products').select('id').eq('name', prevChange.was.product).order('is_active', { ascending: false }).limit(1).maybeSingle()
      const { data: wasLines } = await db.from('return_collections').select('id, notes').eq('delivery_id', deliveryId).eq('collection_date', round).eq('verified', false)
      const changeLines = (wasLines ?? []).filter((l) => ITEM_CHANGE_LINE.test(String(l.notes ?? '')))
      if (changeLines.length) await db.from('return_collections').delete().in('id', changeLines.map((l) => l.id as string))
      itemRestore = {
        products: prevChange.was.product, qty: prevChange.was.qty, amount: prevChange.was.amount, product_id: wasProduct?.id ?? null,
        list_product: (await listNamesFor(db, [prevChange.was.product])).get(prevChange.was.product) ?? prevChange.was.product,
        // The unit was on the van until the change took it off the order.
        ...(changeLines.length ? { stock_out: true, stock_out_at: now } : {}),
      }
      d.amount = prevChange.was.amount
    }
    const { error } = await db.from('deliveries').update({
      status: 'assigned', delivered_at: null, payment_method: null, payment_cash: 0, payment_juice: 0, payment_bank: 0, payment_status: 'unpaid',
      rescheduled_to: restoredReschedule,
      delivery_notes: overrideNote, updated_at: now, ...preserveMove,
      ...productRestore,
      ...itemRestore,
      ...collectionReset,
    }).eq('id', deliveryId)
    if (error) return { error: error.message }
    if (postponedOffRound) await db.from('delivery_attempts').delete().eq('delivery_id', deliveryId).gte('attempt_date', d.rescheduled_to as string)
    // If the storekeeper had already settled this van for the next round, that settlement no longer describes
    // reality: flag it so the panel says "entries changed after settlement - re-check".
    if (d.rider_id) {
      const { data: settled } = await db.from('van_settlements').select('id, summary').eq('rider_id', d.rider_id).gt('target_date', round)
      for (const s of settled ?? []) await db.from('van_settlements').update({ summary: { ...(s.summary as Record<string, unknown>), stale: true, staleReason: `${d.order_code} changed by ${who} after settlement` } }).eq('id', s.id)
    }
    d.status = 'assigned'
  }

  // Delivered / swapped / CMS prove the unit was on the van. A POSTPONE or NO-STOCK of an order the rider never
  // loaded (re-routed to him, or on his list without stock) must not invent a stock-out tick - that is how Munsah's
  // van showed marji's Bath Mat and Nazeed's Toilet Bubble he never had (4 Nov).
  const { data: loadedNow } = await db.from('deliveries').select('stock_out').eq('id', deliveryId).single()
  const provesOnVan = outcome.kind === 'delivered' || outcome.kind === 'swapped' || outcome.kind === 'cms'
  const base = provesOnVan || loadedNow?.stock_out
    ? { stock_out: true, stock_out_at: d.stock_out_at ?? now, stock_out_by: user.id, status_updated_at: now, updated_at: now }
    : { status_updated_at: now, updated_at: now }
  // A delivered / CMS / swapped outcome belongs to the ROUND it was recorded for: active_date must land on that day
  // (an order the rider had already pushed to a later date, then delivered after all, was sitting on the future
  // day - Sun, Patrice, 3 Nov delivered but shown under 6 Nov). delivered_at = that day too when it is in the past.
  const today = muToday()
  const onRound = { rescheduled_to: round === d.delivery_date ? null : round, ...preserveMove }
  const deliveredAt = round < today ? `${round}T12:00:00+04:00` : now

  if (outcome.kind === 'swapped') {
    const { data: product } = await db.from('products').select('id, name').eq('id', outcome.productId).single()
    if (!product) return { error: 'Product not found' }
    const amt = Number(outcome.amount), qty = Math.max(1, Math.floor(Number(outcome.qty) || 1))
    if (!Number.isFinite(amt)) return { error: 'Amount missing' }
    const { data: before } = await db.from('deliveries').select('products, qty').eq('id', deliveryId).single()
    const note = [outcome.note?.trim(), `CHANGED BY ${who}: booked ${before?.qty ?? 1} x ${before?.products} Rs ${Number(d.amount)} -> took ${qty} x ${product.name} Rs ${amt}`].filter(Boolean).join(' | ')
    const { error } = await db.from('deliveries').update({
      ...base, ...onRound, status: 'delivered', delivered_at: deliveredAt, products: product.name, product_id: product.id, list_product: (await listNamesFor(db, [product.name])).get(product.name) ?? product.name, qty, amount: amt, payment_method: outcome.payment,
      payment_cash: outcome.payment === 'cash' ? amt : 0, payment_juice: outcome.payment === 'juice' ? amt : 0, payment_bank: outcome.payment === 'bank' ? amt : 0,
      payment_status: amt !== 0 ? 'paid' : 'unpaid', delivery_notes: [overrideNote, note].filter(Boolean).join(' | '),
    }).eq('id', deliveryId)
    if (error) return { error: error.message }
    const sameProduct = !!before?.products && before.products.trim().toLowerCase() === product.name.trim().toLowerCase()
    const bookedQty = Math.max(1, Number(before?.qty) || 1)
    if (sameProduct) {
      // SAME PRODUCT, DIFFERENT QUANTITY (Kheyur, 4 Nov: booked 2 hats, client took 1): his own booked units were
      // on the van - nothing is taken from another client. Fewer taken = the rest stays on the van as "not taken";
      // more taken = the extra came off the van.
      if (qty < bookedQty) {
        await db.from('return_collections').delete().eq('delivery_id', deliveryId).eq('verified', false).ilike('notes', '%not taken%')
        await db.from('return_collections').insert({ delivery_id: deliveryId, rider_id: d.rider_id, collection_date: round, product_name: product.name, qty: bookedQty - qty, condition: 'good', verified: false, notes: `${d.order_code}: client took ${qty} of ${bookedQty} - ${bookedQty - qty} not taken, still on the van` })
      } else if (qty > bookedQty) {
        await consumeVanUnits(db, d.rider_id, product.name, qty - bookedQty, `Extra ${qty - bookedQty} taken from the van for ${d.order_code}`)
      }
    } else {
      // The product TAKEN came off the van (another client's unit): it is no longer there to hand back.
      await consumeVanUnits(db, d.rider_id, product.name, qty, `Taken from the van for ${d.order_code} (client swapped to ${product.name})`)
      // The booked units went out and come back: a returns line the storekeeper ticks in.
      await db.from('return_collections').insert({ delivery_id: deliveryId, rider_id: d.rider_id, collection_date: round, product_name: before!.products, qty: bookedQty, condition: 'good', verified: false, notes: `${d.order_code}: client took ${product.name} instead (${who})` })
    }
  } else if (outcome.kind === 'delivered') {
    const amt = Number(outcome.amount)
    if (!Number.isFinite(amt)) return { error: 'Amount missing' }
    const booked = Number(d.amount)
    // THE ORIGINAL BOOKING, not the last revision: Jeffrey (Sat 7) entered "took 2" on a 1-unit order, then
    // corrected to 1 - measured against the revised 2 that produced a phantom "1 not taken" leftover and a
    // third floor-sheet on the ledger that never existed. The first "booked N x" note is the truth.
    // CLIENT TOOK FEWER UNITS (owner, 5 Nov: Varen took 1 sleeve set of 2 -> Munsah's van has one more set). The
    // order is reduced to what was taken and the rest becomes a "not taken" leftover on the rider's van, so the
    // van count, the hand-back and tomorrow's issue are right without the storekeeper guessing. Explicit
    // `qtyTaken` wins; otherwise it is inferred when the amount taken is an exact whole number of units.
    const { data: qrow } = await db.from('deliveries').select('qty, products, delivery_notes').eq('id', deliveryId).single()
    // A revised row may already carry a 'took' quantity; the booking the client made (first "booked N x" note) is the reference.
    const firstBooking = /booked (\d+) x /.exec(String(qrow?.delivery_notes ?? ''))
    const rowQty = Math.max(1, Number(qrow?.qty) || 1)
    const bookedQty = firstBooking ? Math.max(1, Number(firstBooking[1])) : rowQty
    let qtyTaken = bookedQty
    if (bookedQty > 1) {
      if (Number.isInteger(outcome.qtyTaken) && (outcome.qtyTaken as number) >= 0 && (outcome.qtyTaken as number) < bookedQty) qtyTaken = outcome.qtyTaken as number
      else if (booked > 0 && amt > 0 && amt < booked) {
        const unit = booked / bookedQty
        const k = amt / unit
        if (Number.isInteger(k) && k >= 1 && k < bookedQty) qtyTaken = k
      }
    }
    const notTaken = bookedQty - qtyTaken
    const notes = [outcome.note?.trim(), booked !== amt ? `CHANGED BY ${who}: Rs ${booked} booked -> Rs ${amt} taken` : null, notTaken > 0 ? `Client took ${qtyTaken} of ${bookedQty} - ${notTaken} back on the van` : null].filter(Boolean).join(' | ')
    const { error } = await db.from('deliveries').update({
      ...base, ...onRound, status: 'delivered', delivered_at: deliveredAt, amount: amt, payment_method: outcome.payment, ...(qtyTaken !== rowQty ? { qty: qtyTaken } : {}),
      payment_cash: outcome.payment === 'cash' ? amt : 0, payment_juice: outcome.payment === 'juice' ? amt : 0, payment_bank: outcome.payment === 'bank' ? amt : 0,
      payment_status: amt !== 0 ? 'paid' : 'unpaid',
      ...(notes || overrideNote ? { delivery_notes: [overrideNote, notes].filter(Boolean).join(' | ') } : {}),
    }).eq('id', deliveryId)
    if (error) return { error: error.message }
    if (notTaken > 0 && d.rider_id) {
      // One leftover line per order (a revision replaces the earlier one).
      await db.from('return_collections').delete().eq('delivery_id', deliveryId).eq('verified', false).ilike('notes', '%not taken%')
      await db.from('return_collections').insert({ delivery_id: deliveryId, rider_id: d.rider_id, collection_date: round, product_name: qrow?.products, qty: notTaken, condition: 'good', verified: false, notes: `${d.order_code}: client took ${qtyTaken} of ${bookedQty} - ${notTaken} not taken, still on the van` })
    }
    // Extra products bought at the door: one delivered order each, same client / rider / day, paid the same way.
    // They came off the van, so stock_out is ticked and the sheet shows them as delivered with expected 0.
    for (const x of outcome.extras ?? []) {
      const qty = Math.max(1, Math.floor(Number(x.qty) || 1)), amt = Number(x.amount)
      if (!x.productId || !Number.isFinite(amt)) continue
      const { data: product } = await db.from('products').select('id, name').eq('id', x.productId).single()
      if (!product) continue
      const { data: src } = await db.from('deliveries').select('customer_name, contact_1, contact_2, locality, medium, rte, rider_id, contractor_id').eq('id', deliveryId).single()
      if (!src) break
      await db.from('deliveries').insert({
        customer_name: src.customer_name, contact_1: src.contact_1, contact_2: src.contact_2, locality: src.locality, medium: src.medium, rte: src.rte,
        delivery_date: round, rider_id: src.rider_id, contractor_id: src.contractor_id, assigned_by: user.id, assigned_at: now,
        products: product.name, product_id: product.id, list_product: product.name, qty, amount: amt, sales_type: 'sale',
        status: 'delivered', delivered_at: deliveredAt, payment_method: outcome.payment,
        payment_cash: outcome.payment === 'cash' ? amt : 0, payment_juice: outcome.payment === 'juice' ? amt : 0, payment_bank: outcome.payment === 'bank' ? amt : 0,
        payment_status: amt !== 0 ? 'paid' : 'unpaid', stock_out: true, stock_out_at: now, stock_out_by: user.id,
        notes: `Added at the door with ${d.order_code} (${who})`, delivery_notes: `Extra item sold from the van on delivery of ${d.order_code}`,
        created_by: user.id, status_updated_at: now,
      })
      await consumeVanUnits(db, src.rider_id, product.name, qty, `Sold from the van to ${src.customer_name} as an extra with ${d.order_code}`)
    }
  } else if (outcome.kind === 'no_stock') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(outcome.date) || outcome.date <= round) return { error: 'Pick a later day' }
    { const floor = await earliestPostponeDay(db); if (outcome.date < floor) { liftedTo = floor; outcome = { ...outcome, date: floor } } }
    const reason = `Not loaded on ${round} (no stock at store)${outcome.note?.trim() ? ': ' + outcome.note.trim() : ''}`
    const { error } = await db.from('deliveries').update({
      status_updated_at: now, updated_at: now, status: d.rider_id ? 'assigned' : 'pending',
      no_stock: true, no_stock_at: now, no_stock_by: user.id, stock_out: false, stock_out_at: null, stock_out_by: null,
      rescheduled_to: outcome.date, reschedule_requested_to: null, reschedule_reason: keepRegionChange(reason, d), reschedule_by: user.id, reschedule_at: now,
      reschedule_validated_by: user.id, reschedule_validated_at: now, reschedule_declined_at: null,
      delivery_notes: [overrideNote, reason].filter(Boolean).join(' | '),
    }).eq('id', deliveryId)
    if (error) return { error: error.message }
    const { data: prior } = await db.from('delivery_attempts').select('attempt_no').eq('delivery_id', deliveryId).order('attempt_no', { ascending: false }).limit(1)
    await db.from('delivery_attempts').upsert({ delivery_id: deliveryId, attempt_no: (prior?.[0]?.attempt_no ?? 0) + 1, attempt_date: round, status: 'not_attempted', rider_id: d.rider_id, notes: reason }, { onConflict: 'delivery_id,attempt_no' })
  } else if (outcome.kind === 'cms') {
    if (!outcome.note?.trim()) return { error: 'Give the reason (no answer, cancelled, wrong address...)' }
    const { error } = await db.from('deliveries').update({ ...base, ...onRound, status: 'cms', delivery_notes: [overrideNote, outcome.note.trim()].filter(Boolean).join(' | ') }).eq('id', deliveryId)
    if (error) return { error: error.message }
  } else {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(outcome.date) || outcome.date <= round) return { error: 'Pick a later day' }
    // CUT-OFF (23:30): after it, tomorrow's lists and vans are closed - a postponement entered now cannot land on
    // tomorrow, it lands on the first day the booking rule still allows (same floor as new orders).
    const floor = await earliestPostponeDay(db)
    if (outcome.date < floor) { liftedTo = floor; outcome = { ...outcome, date: floor } }
    const typedNote = withoutItemChange(outcome.note)
    // ANOTHER ITEM FOR THE NEW DAY (owner, 12 Nov). Read against the order as it stands on this round.
    let change: { productId: string | null; product: string; listName: string; qty: number; amount: number; was: { product: string; qty: number; amount: number }; stockMoves: boolean } | null = null
    let handedBack = false
    if (outcome.item) {
      const qty = Number(outcome.item.qty), amt = Number(outcome.item.amount)
      if (!Number.isInteger(qty) || qty < 1 || qty > 500) return { error: 'Quantity must be a whole number, 1 or more' }
      if (!Number.isFinite(amt) || amt < 0) return { error: 'Give the amount for the new item' }
      const { data: was } = await db.from('deliveries').select('products, product_id, qty, amount').eq('id', deliveryId).single()
      const wasProduct = String(was?.products ?? '').trim(), wasQty = Math.max(1, Number(was?.qty) || 1), wasAmount = Number(was?.amount) || 0
      let product: { id: string | null; name: string } = { id: (was?.product_id as string | null) ?? null, name: wasProduct }
      if (outcome.item.productId) {
        const { data: picked } = await db.from('products').select('id, name').eq('id', outcome.item.productId).eq('is_active', true).maybeSingle()
        if (!picked) return { error: 'Product not found - pick it from the list' }
        product = { id: picked.id as string, name: picked.name as string }
      }
      const sameProduct = product.name.trim().toLowerCase() === wasProduct.toLowerCase()
      if (!sameProduct || qty !== wasQty || amt !== wasAmount) {
        const listName = sameProduct ? '' : (await listNamesFor(db, [product.name])).get(product.name) ?? product.name
        change = { productId: product.id, product: sameProduct ? wasProduct : product.name, listName, qty, amount: amt, was: { product: wasProduct, qty: wasQty, amount: wasAmount }, stockMoves: !sameProduct || qty !== wasQty }
      }
    }
    // New region: look it up exactly in the catalogue, take its stop code, and hand the order back to the pool -
    // another route may own it now and the goods must go back via the current rider's hand-back list.
    let regionPatch: Record<string, unknown> = {}
    let movedRegion: { from: string | null; to: string } | null = null
    if (outcome.locality?.trim()) {
      const { data: loc } = await db.from('localities').select('name, route_code').eq('is_active', true).ilike('name', outcome.locality.trim()).maybeSingle()
      if (!loc) return { error: `"${outcome.locality}" is not a known region - pick one from the list` }
      const { data: cur } = await db.from('deliveries').select('locality, products, qty, rider_id, stock_out, stock_verified').eq('id', deliveryId).single()
      if ((cur?.locality ?? '').toLowerCase() !== loc.name.toLowerCase()) {
        movedRegion = { from: cur?.locality ?? null, to: loc.name }
        // The new place belongs to whoever covers it on the new day (same rule as a new booking): that rider
        // NEEDS one more of the item - a fresh issue from the store, not a kept unit (stock-out tick cleared).
        // The unit on the original rider's van goes back through his hand-back list.
        const { resolveRegionAllocation } = await import('@/lib/allocation/resolve')
        const alloc = await resolveRegionAllocation(db, loc.name, outcome.date)
        regionPatch = {
          locality: loc.name, rte: alloc.routeCode ?? loc.route_code,
          rider_id: alloc.riderId, contractor_id: alloc.contractorId, assigned_by: alloc.riderId ? user.id : null, assigned_at: alloc.riderId ? now : null,
          status: alloc.riderId ? 'assigned' : 'pending',
          stock_out: false, stock_out_at: null, stock_out_by: null, replacement_from_van: false, reschedule_stock_mode: null,
        }
        if (cur?.rider_id && cur.stock_out && !cur.stock_verified && alloc.riderId !== cur.rider_id) {
          await db.from('return_collections').insert({ delivery_id: deliveryId, rider_id: cur.rider_id, collection_date: round, product_name: cur.products, qty: Math.max(1, Number(cur.qty) || 1), condition: 'good', verified: false, notes: `${d.order_code} moved to ${loc.name} (postponed to ${outcome.date}) - goods still on the van, to hand back` })
          handedBack = true
        }
        if (alloc.riderId === cur?.rider_id) {
          // Same rider covers the new place: he keeps the unit, nothing moves.
          regionPatch = { locality: loc.name, rte: alloc.routeCode ?? loc.route_code }
        }
      }
    }
    // Rider marked "not working" on the new day: the order cannot stay with him - back to the pool, goods on
    // his hand-back list (same as the storekeeper's release).
    if (d.rider_id && !movedRegion) {
      const { data: off } = await db.from('rider_days_off').select('rider_id').eq('rider_id', d.rider_id).eq('off_date', outcome.date).maybeSingle()
      if (off) {
        const { data: cur } = await db.from('deliveries').select('products, qty, stock_out, stock_verified').eq('id', deliveryId).single()
        regionPatch = { ...regionPatch, rider_id: null, contractor_id: null, assigned_by: null, assigned_at: null, status: 'pending', stock_out: false, stock_out_at: null, replacement_from_van: false }
        if (cur?.stock_out && !cur.stock_verified) { await db.from('return_collections').insert({ delivery_id: deliveryId, rider_id: d.rider_id, collection_date: round, product_name: cur?.products, qty: Math.max(1, Number(cur?.qty) || 1), condition: 'good', verified: false, notes: `${d.order_code} postponed to ${outcome.date} but rider not working that day - goods on his van, to hand back; order back to the pool` }); handedBack = true }
      }
    }
    // THE ITEM CHANGE ITSELF. The order becomes the new item for its new day: a fresh issue from the store, nothing
    // "kept on the van" for it. The booked units that went out today are no longer for anyone: they come back on the
    // rider's hand-back list (and if his next round needs that product, Settle van keeps them like any other unit).
    let itemPatch: Record<string, unknown> = {}
    if (change) {
      itemPatch = { qty: change.qty, amount: change.amount, ...(change.listName ? { products: change.product, product_id: change.productId, list_product: change.listName } : {}) }
      if (change.stockMoves) {
        const { data: onVan } = await db.from('deliveries').select('stock_out, stock_verified, reschedule_stock_mode, no_stock').eq('id', deliveryId).single()
        // Already taken back by the store (received before this entry was typed): nothing is on the van any more,
        // and the receipt mark stays so the unit keeps counting as returned.
        const alreadyBack = onVan?.reschedule_stock_mode === 'received_back' || !!onVan?.stock_verified
        // WAS IT ON THE VAN? The stock-out tick, or - the tick is often missing (12 Nov: none of the postponed
        // orders carried one) - the rider's printed sheet of that round: on the paper = it went out.
        let wentOut = !!onVan?.stock_out
        if (!wentOut && !alreadyBack && d.rider_id && !onVan?.no_stock) {
          const { data: sheet } = await db.from('rider_sheet_issues').select('orders').eq('sheet_date', round).eq('rider_id', d.rider_id).lt('issued_at', sheetPrintedBefore(round)).order('issue_no', { ascending: false }).limit(1).maybeSingle()
          wentOut = ((sheet?.orders ?? []) as { id: string }[]).some((o) => o.id === deliveryId)
        }
        itemPatch = { ...itemPatch, stock_out: false, stock_out_at: null, stock_out_by: null, replacement_from_van: false, van_qty: 0, ...(alreadyBack ? {} : { reschedule_stock_mode: null }) }
        if (!handedBack && !alreadyBack && d.rider_id && wentOut) {
          await db.from('return_collections').insert({ delivery_id: deliveryId, rider_id: d.rider_id, collection_date: round, product_name: change.was.product, qty: change.was.qty, condition: 'good', verified: false, notes: `${d.order_code}: client wants ${change.qty} x ${change.product} on ${outcome.date} instead - the ${change.was.qty} x ${change.was.product} booked comes back (${who})` })
        }
      }
    }
    const marker = movedRegion && !regionChangeTo(typedNote, movedRegion.to)
      ? `Region changed ${movedRegion.from ?? '?'} -> ${movedRegion.to} by ${who}` : null
    const reason = [`Postponed by ${who} after the round${typedNote ? ': ' + typedNote : ''}`, marker].filter(Boolean).join(' | ')
    const noteParts = [typedNote || null, marker, change ? itemChangeNote({ day: round, by: who, was: change.was, now: { qty: change.qty, product: change.product, amount: change.amount } }) : null].filter(Boolean)
    const { error } = await db.from('deliveries').update({
      ...base, rescheduled_to: outcome.date, reschedule_requested_to: null, reschedule_reason: movedRegion ? reason : keepRegionChange(reason, d), reschedule_by: user.id, reschedule_at: now,
      reschedule_validated_by: user.id, reschedule_validated_at: now, reschedule_declined_at: null,
      ...(noteParts.length ? { delivery_notes: noteParts.join(' | ') } : {}),
      ...regionPatch,
      ...itemPatch,
    }).eq('id', deliveryId)
    if (error) return { error: error.message }
    // One attempt row for THIS round (appended, never overwriting an earlier round's row). No future-dated row:
    // the next round writes its own, and a pre-filled one named the old rider even after a region move.
    const { data: prior } = await db.from('delivery_attempts').select('attempt_no, attempt_date').eq('delivery_id', deliveryId).order('attempt_no', { ascending: false })
    const roundRow = (prior ?? []).find((a) => a.attempt_date === round)
    await db.from('delivery_attempts').upsert({ delivery_id: deliveryId, attempt_no: roundRow?.attempt_no ?? ((prior?.[0]?.attempt_no ?? 0) + 1), attempt_date: round, status: 'not_attempted', rider_id: d.rider_id, notes: reason }, { onConflict: 'delivery_id,attempt_no' })
  }

  // Keep the day's opening-stock sheet (delivered / postponed / returning) in step with this entry.
  const contractorForStock = d.contractor_id ?? (d.rider_id ? (await db.from('riders').select('contractor_id').eq('id', d.rider_id).single()).data?.contractor_id : null)
  if (contractorForStock) await refreshDailyStockCounts(db, contractorForStock, round)
  // Any result entered on a round the store already counted moves its expected cash - also an order that was never
  // counted itself (added late, CMS -> delivered). resyncStoreCount does nothing when there is no count or it agrees.
  const countContractor = resyncCount?.contractorId ?? contractorForStock
  if (countContractor) await resyncStoreCount(db, resyncCount ?? { contractorId: countContractor, date: round, why: `${d.order_code} ${d.customer_name ?? ''} changed by ${who}` })

  for (const p of ['/dashboard/contractors/close-round', '/dashboard/storekeeper/round', '/dashboard/storekeeper/shortages', '/dashboard/contractors/stock', '/dashboard/contractors/cash-collection', '/dashboard/contractors/juice-collection', '/dashboard/storekeeper/stock-in', '/dashboard/storekeeper/cash-collection']) revalidatePath(p)
  return { success: true, liftedTo }
}

/**
 * THE MAP USES THE SAME LOGIC AS THE RESULTS PAGE (owner, 4 Nov). Before, a tap on a map pin only flipped
 * `status`: no round anchoring, no attempt history, no postpone date, no region re-route, no stock-out tick,
 * no van units for a swap. Every pin action is now an outcome recorded through recordRoundOutcome, so money,
 * returns, the carry-over panel and the storekeeper's screens see exactly what the Results page would write.
 *
 *  - delivered + cash/juice/bank/paid(=bank)/none(=Rs 0, exchange or trade-in without balance)
 *  - cms + reason
 *  - nwd = postpone to the next working day (region change re-routes the order)
 *  - postpone + date = postpone to the day the rider picked (same re-route rule)
 */
export async function recordMapOutcome(
  deliveryIds: string[],
  input:
    | { kind: 'delivered'; method: 'cash' | 'juice' | 'bank' | 'paid' | 'none'; proofUrl?: string | null; note?: string }
    | { kind: 'cms'; reason: string }
    | { kind: 'nwd'; reason?: string; newLocality?: string | null }
    /** The rider picked a day in the "Postponed" popup: a real postponement to that day (never before the first day the cut-off allows). */
    | { kind: 'postpone'; date: string; reason?: string; newLocality?: string | null },
) {
  const db = createAdminClient()
  const { data: rows } = await db.from('deliveries').select('id, amount, active_date').in('id', deliveryIds)
  if (!rows?.length) return { error: 'Order not found' }
  const today = muToday()
  const errors: string[] = []
  for (const r of rows) {
    const round = (r.active_date as string) > today ? today : (r.active_date as string)
    let outcome: RoundOutcome
    if (input.kind === 'delivered') {
      const amount = input.method === 'none' ? 0 : Number(r.amount ?? 0)
      const payment: 'cash' | 'juice' | 'bank' = input.method === 'juice' ? 'juice' : input.method === 'bank' || input.method === 'paid' ? 'bank' : 'cash'
      outcome = { kind: 'delivered', payment, amount, note: input.note }
    } else if (input.kind === 'cms') {
      outcome = { kind: 'cms', note: input.reason || 'CMS' }
    } else {
      // NWD = the first day the cut-off allows. "Postponed" with a chosen day = that day, lifted to the same floor.
      // Until 10 Nov the chosen day was thrown away and the order saved as CMS (Hishaam's 33 orders, Sharmila Marooty):
      // a client the rider promised a day was closed as "cancelled" and appeared on no list at all.
      const floor = await earliestPostponeDay(db)
      const date = input.kind === 'postpone' && /^\d{4}-\d{2}-\d{2}$/.test(input.date) && input.date > floor ? input.date : floor
      outcome = { kind: 'postpone', date, note: input.reason, locality: input.newLocality ?? undefined }
    }
    const res = await recordRoundOutcome(r.id as string, outcome, round)
    if (res?.error) errors.push(res.error)
    else if (input.kind === 'delivered' && input.proofUrl) await db.from('deliveries').update({ payment_proof_url: input.proofUrl }).eq('id', r.id)
  }
  for (const p of ['/dashboard/contractors/map', '/dashboard/contractors/close-round', '/dashboard/contractors/deliveries', '/dashboard/riders/deliveries']) revalidatePath(p)
  return errors.length ? { error: errors.join('; ') } : { success: true }
}

/**
 * NEW CLIENT BOUGHT FROM THE VAN (owner, 9 Nov): a sale with no prior order - someone stops the rider and buys.
 * One delivered order for that rider and day, ticked as gone out, and the unit is taken off the van: a leftover,
 * a CMS unit, or a postponed client's carried unit, so the returns and the day's stock reconcile. Retrospective
 * entries typed as plain "delivered" rows (Kheyur, Hishaam 5 Nov) never did this and the stock did not close.
 */
export async function recordVanSale(input: { riderId: string; roundDate: string; customerName: string; phone?: string; locality?: string; productId: string; qty: number; amount: number; payment: 'cash' | 'juice' | 'bank'; note?: string }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not authenticated' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, name').eq('id', user.id).single()
  if (!profile || !['contractor', 'storekeeper', 'admin', 'manager'].includes(profile.role)) return { error: 'Not allowed' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.roundDate)) return { error: 'Pick the day' }
  if (!input.customerName.trim()) return { error: 'Client name is required' }
  const qty = Math.max(1, Math.floor(Number(input.qty) || 1)), amt = Number(input.amount)
  if (!Number.isFinite(amt)) return { error: 'Amount missing' }
  const [{ data: rider }, { data: product }] = await Promise.all([
    db.from('riders').select('id, name, contractor_id').eq('id', input.riderId).single(),
    db.from('products').select('id, name').eq('id', input.productId).single(),
  ])
  if (!rider) return { error: 'Rider not found' }
  if (!product) return { error: 'Product not found' }
  if (profile.role === 'contractor') {
    const { data: own } = await db.from('contractors').select('id').eq('profile_id', user.id).maybeSingle()
    if (!own || own.id !== rider.contractor_id) return { error: 'Not your rider' }
  }
  const now = new Date().toISOString()
  const today = new Date(Date.now() + 4 * 3600 * 1000).toISOString().slice(0, 10)
  const deliveredAt = input.roundDate < today ? `${input.roundDate}T12:00:00+04:00` : now
  const { data: row, error } = await db.from('deliveries').insert({
    customer_name: input.customerName.trim(), contact_1: input.phone?.trim() || null, locality: input.locality?.trim() || null,
    delivery_date: input.roundDate, rider_id: rider.id, contractor_id: rider.contractor_id, assigned_by: user.id, assigned_at: now,
    products: product.name, product_id: product.id, list_product: product.name, qty, amount: amt, sales_type: 'sale',
    status: 'delivered', delivered_at: deliveredAt, payment_method: input.payment,
    payment_cash: input.payment === 'cash' ? amt : 0, payment_juice: input.payment === 'juice' ? amt : 0, payment_bank: input.payment === 'bank' ? amt : 0,
    payment_status: amt !== 0 ? 'paid' : 'unpaid', stock_out: true, stock_out_at: `${input.roundDate}T04:00:00+04:00`, stock_out_by: user.id,
    notes: [`New client - bought from ${rider.name}'s van on ${input.roundDate} (${profile.name ?? 'team'})`, input.note?.trim() || null].filter(Boolean).join(' | '),
    created_by: user.id, status_updated_at: now,
  }).select('id, order_code').single()
  if (error || !row) return { error: error?.message ?? 'Could not save' }
  const taken = await consumeVanUnits(db, rider.id, product.name, qty, `Sold from the van to new client ${input.customerName.trim()} (${row.order_code})`)
  // Nothing left to match on the van (a past day whose returns were already ticked in): the unit still came off that
  // day's load, so the returns check for that day lowers this product by the unmatched units (marker read there).
  if (qty - taken > 0) await db.from('deliveries').update({ delivery_notes: `VAN SALE UNMATCHED ${qty - taken}: unit(s) of ${product.name} sold on ${input.roundDate} not found among leftovers / CMS / postponed units - counted against that day's returns` }).eq('id', row.id)
  if (rider.contractor_id) await refreshDailyStockCounts(db, rider.contractor_id, input.roundDate)
  for (const p of ['/dashboard/contractors/close-round', '/dashboard/storekeeper/round', '/dashboard/contractors/stock', '/dashboard/storekeeper/stock-in', '/dashboard/contractors/cash-collection', '/dashboard/storekeeper/cash-collection']) revalidatePath(p)
  return { success: true, orderCode: row.order_code, unitsTakenFromVan: taken, unitsUnmatched: qty - taken }
}
