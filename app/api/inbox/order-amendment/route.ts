/**
 * Change an order that already exists, from the inbox, as the reply goes out.
 *
 * This is NOT the extension's PATCH. Two rules there are wrong for this case:
 *
 * 1. PATCH allows edits only by `created_by = the signed-in user`. Open orders
 *    are spread over several agents (measured 18 Sep: 179 open future orders,
 *    5 distinct creators), and the agent answering the customer is usually not
 *    the one who typed the order. Authorisation here is the CUSTOMER instead:
 *    the row must carry the phone number of the thread being answered.
 * 2. PATCH writes `locality` and `delivery_date` as plain text. Both of those
 *    drive the rider: the route code and contractor come from the locality, and
 *    a validated day plan can override the rider for a given day. Writing them
 *    raw leaves the order routed to the OLD address's rider. This route
 *    re-resolves routing exactly the way order creation does.
 *
 * Add-ons ride with their root order (`parent_delivery_id`): they are the same
 * drop, so a date or locality change moves them too.
 */

import { createClient } from '@/lib/supabase/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'
import { MAX_QUICK_ORDER_QTY, priceFor, setSize, type QuickOrderProduct } from '@/lib/orders/quick-order'
import { cmsQuote } from '@/lib/cms/quote'
import { exactProductId, productFieldsFor } from '@/lib/orders/product-identity'
import { listNamesFor } from '@/lib/list-labels'
import { resolveRegionAllocation } from '@/lib/allocation/resolve'
import { AMEND_WINDOW_DAYS, isAmendable } from '@/lib/inbox/ride-with'
import { mauritiusNow, todayInMauritius } from '@/lib/business-date'
import { amendmentCommitment } from '@/lib/rider-sheet-changes'
import { AI_AGENT_EMAIL } from '@/lib/inbox-ai-agent/contract'

const ORDER_ROLES = ['admin', 'manager', 'marketing_agent', 'marketing_back_office', 'marketing_front_office']

/** Mauritian mobile reduced to its comparable digits (drops a +230 prefix). */
const localDigits = (value: unknown) => String(value || '').replace(/\D/g, '').replace(/^230(?=\d{8}$)/, '')

type Body = {
  id?: string
  /** The phone of the thread being answered - proves the order is this customer's. */
  contact1?: string
  /** The customer's corrected number (Sam Sam, 25 Nov: booked on another Sam Sam's number). */
  newContact1?: string
  deliveryDate?: string
  qty?: number
  region?: string
  products?: string
  /** The full new notes text (already merged with what the order carried). */
  notes?: string
  productId?: string
  expectedAmount?: number
  appendNote?: string
  source?: 'chat' | 'call' | 'call_location'
}

export async function POST(request: Request) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user?.id) return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 })

    const { data: profile, error: profileError } = await supabase.from('profiles').select('role, approved').eq('id', user.id).single()
    if (profileError) return NextResponse.json({ success: false, error: 'Could not verify the editor. Try again.' }, { status: 503 })
    if (!profile || !ORDER_ROLES.includes(profile.role)) {
      return NextResponse.json({ success: false, error: 'Not authorized to change orders' }, { status: 403 })
    }

    const body = (await request.json()) as Body
    const id = typeof body.id === 'string' && /^[0-9a-f-]{36}$/i.test(body.id) ? body.id : ''
    if (!id) return NextResponse.json({ success: false, error: 'Missing order id' }, { status: 400 })

    const admin = createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

    const { data: order } = await admin
      .from('deliveries')
      .select('id, status, contact_1, contact_2, delivery_date, locality, products, qty, amount, sales_type, parent_delivery_id, notes, stock_out, active_date, rider_id, rescheduled_to, reschedule_requested_to, reschedule_validated_at, product_id, payment_method, payment_status, payment_cash, payment_juice, payment_bank, payment_proof_url, payment_ref_confirmed, picked_up_at, updated_at')
      .eq('id', id)
      .maybeSingle()
    if (!order) return NextResponse.json({ success: false, error: 'Order not found' }, { status: 404 })

    // The customer, not the author, is what makes this edit allowed.
    const thread = localDigits(body.contact1)
    if (!thread || ![order.contact_1, order.contact_2].some((c) => c && localDigits(c) === thread)) {
      return NextResponse.json(
        { success: false, error: 'That order is not on this customer\'s number, so it cannot be changed from this chat.' },
        { status: 403 },
      )
    }
    if (!['pending', 'assigned'].includes(order.status || 'pending')) {
      return NextResponse.json(
        { success: false, error: `This order is already ${order.status || 'processed'} and can no longer be changed. Tell the customer before promising anything.` },
        { status: 409 },
      )
    }
    // Weeks past its day, a pending row is a parcel the rider never marked,
    // not the order this chat is about. The panel no longer offers it as the
    // target; a tab opened before that must not rewrite it either.
    const callLocation = body.source === 'call_location'
    const forCall = body.source === 'call' || callLocation
    if (callLocation && (typeof body.region !== 'string' || !body.region.trim() || body.region.length > 160 || body.deliveryDate !== undefined || body.qty !== undefined || body.productId !== undefined || body.appendNote !== undefined)) {
      return NextResponse.json({ success: false, error: 'Choose only the corrected delivery locality.' }, { status: 400 })
    }
    const amendmentDay = order.active_date ?? order.rescheduled_to ?? order.delivery_date
    if (!forCall && (order.reschedule_requested_to || (order.rescheduled_to && !order.reschedule_validated_at))) {
      return NextResponse.json({ success: false, error: 'Check the pending delivery date with Dispatch before changing this order.' }, { status: 409 })
    }
    const oldLocality = (order.locality || '').trim()
    const requestedLocality = typeof body.region === 'string' ? body.region.split('/')[0].trim() : ''
    const changesRegion = !!requestedLocality && requestedLocality.toLowerCase() !== oldLocality.toLowerCase()
    const changesDay = typeof body.deliveryDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.deliveryDate) && body.deliveryDate !== (amendmentDay || '').slice(0, 10)
    const changesContact = typeof body.newContact1 === 'string' && !!body.newContact1.trim()
    const changesSaleItem = !forCall && (order.sales_type || 'sale') === 'sale' && (
      (typeof body.products === 'string' && !!body.products.trim() && body.products.trim().toLowerCase() !== (order.products || '').trim().toLowerCase()) ||
      (typeof body.qty === 'number' && Number.isInteger(body.qty) && body.qty > 0 && body.qty !== (Number(order.qty) || 1))
    )
    // An unreadable AI profile must never turn an automated editor into staff.
    // Check once, before any postponement, history entry or other write.
    let byAi = false
    if (forCall || changesDay || changesRegion || changesContact) {
      if (!profile.approved && profile.role !== 'admin') return NextResponse.json({ success: false, error: 'Only approved staff can change delivery details.' }, { status: 403 })
      const { data: agent, error } = await admin.from('profiles').select('id').eq('email', AI_AGENT_EMAIL).maybeSingle()
      if (error || !agent?.id) return NextResponse.json({ success: false, error: 'Could not verify the editor against the AI account. Try again.' }, { status: 503 })
      byAi = agent.id === user.id || user.email?.toLowerCase() === AI_AGENT_EMAIL
      if (forCall && byAi) return NextResponse.json({ success: false, error: 'Only approved staff can change an order from a confirmation call.' }, { status: 403 })
    }
    if (!isAmendable({ deliveryDate: amendmentDay }, todayInMauritius())) {
      const due = (amendmentDay || '').slice(0, 10) || 'an unknown day'
      return NextResponse.json(
        { success: false, error: `This order was due on ${due}, more than ${AMEND_WINDOW_DAYS} days ago, so it is not the one this chat is about. Create a new order instead, and mark the old one delivered in Deliveries if it was.` },
        { status: 409 },
      )
    }

    const updates: Record<string, unknown> = {}
    /** Date and locality belong to the whole drop, so add-ons follow. */
    const dropUpdates: Record<string, unknown> = {}
    const changed: string[] = []
    let recordCallPostponement: (() => Promise<void>) | undefined

    // ON THE RIDER'S PAPER OR VAN = THE RIDER'S ORDER FOR THAT DAY. Checked once, used by the date AND the address.
    const round = String((order as { active_date?: string | null }).active_date ?? '')
    const riderOnRound = (order as { rider_id?: string | null }).rider_id ?? null
    // Only update linked rows that passed the same checks as the requested row.
    let siblings: { id: string; rider_id: string | null; active_date: string | null; stock_out: boolean | null }[] = []
    if (changesRegion || changesDay || changesContact) {
      const root = order.parent_delivery_id || order.id
      const { data, error } = await admin.from('deliveries')
        .select('id, rider_id, active_date, stock_out, rescheduled_to, reschedule_requested_to')
        .or(`id.eq.${root},parent_delivery_id.eq.${root}`)
        .in('status', ['pending', 'assigned']).neq('id', id)
      if (error || !data) return NextResponse.json({ success: false, error: 'Could not check the linked orders. Try again.' }, { status: 503 })
      // Never rewrite the dispatch date of a moved drop, including linked items.
      if (!forCall && changesDay && [order, ...data].some(row => row.rescheduled_to || row.reschedule_requested_to)) {
        return NextResponse.json({ success: false, error: 'This drop has a reschedule. Use confirmation calls or Dispatch to change the delivery day.' }, { status: 409 })
      }
      siblings = data
    }
    const where = changesRegion || changesDay || (forCall && body.productId) || changesSaleItem
      ? await amendmentCommitment(admin, [order, ...siblings])
      : 'uncommitted'
    if (!where) return NextResponse.json({ success: false, error: 'Could not verify the rider’s sheet. Please try again before changing the order.' }, { status: 503 })
    const committed = where !== 'uncommitted'
    if ((changesSaleItem || (forCall && body.productId)) && (
      committed || order.stock_out || order.picked_up_at || order.payment_method === 'already_paid' ||
      !['unpaid', 'pending'].includes(order.payment_status ?? 'unpaid') || order.payment_proof_url || order.payment_ref_confirmed ||
      [order.payment_cash, order.payment_juice, order.payment_bank].some(value => Number(value ?? 0) !== 0)
    )) {
      return NextResponse.json({ success: false, error: 'This order has a rider sheet, a handover or a payment record. Ask Dispatch to check it before changing the item or quantity.' }, { status: 409 })
    }
    if (committed && siblings.some(row => row.rider_id !== riderOnRound || row.active_date !== round)) {
      return NextResponse.json({ success: false, error: 'Linked items are on different rounds. Ask dispatch to check them before changing the drop.' }, { status: 409 })
    }

    if (forCall) {
      const { data: call, error: callError } = await admin.from('order_confirmation_calls').select('outcome').eq('delivery_id', id).maybeSingle()
      if (callError) return NextResponse.json({ success: false, error: 'Could not verify the call outcome. Try again.' }, { status: 503 })
      if (call?.outcome === 'cancelled') return NextResponse.json({ success: false, error: 'The client cancelled on the call. Ask dispatch to review this order.' }, { status: 409 })
      if (body.products !== undefined || body.notes !== undefined || (!callLocation && body.region !== undefined)) return NextResponse.json({ success: false, error: 'Use the catalogue picker or rider note field.' }, { status: 400 })
      if ((body.productId !== undefined || body.qty !== undefined) && (
        typeof body.productId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.productId) ||
        typeof body.qty !== 'number' || !Number.isInteger(body.qty) || body.qty < 1 || body.qty > MAX_QUICK_ORDER_QTY ||
        typeof body.expectedAmount !== 'number' || !Number.isFinite(body.expectedAmount)
      )) return NextResponse.json({ success: false, error: 'Choose a catalogue product and a valid quantity.' }, { status: 400 })
      if (body.productId && (order.sales_type || 'sale') !== 'sale') {
        return NextResponse.json({ success: false, error: 'Ask Dispatch to change the item or quantity on this non-sale order.' }, { status: 409 })
      }
      if (body.deliveryDate !== undefined && (typeof body.deliveryDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.deliveryDate) || body.deliveryDate < todayInMauritius() || new Date(`${body.deliveryDate}T00:00:00Z`).toJSON()?.slice(0, 10) !== body.deliveryDate)) {
        return NextResponse.json({ success: false, error: 'Choose a valid upcoming delivery date.' }, { status: 400 })
      }
      if (body.deliveryDate && committed && body.deliveryDate < round) return NextResponse.json({ success: false, error: 'The order is on the rider’s round. Choose a later day or contact dispatch.' }, { status: 409 })
      if (body.productId || body.deliveryDate) {
        const { data: bonus, error: bonusError } = await admin.from('deliveries').select('id').eq('source_delivery_id', id).eq('sales_type', 'free_item').neq('status', 'cancelled').limit(1)
        if (bonusError) return NextResponse.json({ success: false, error: 'Could not verify linked stock. Try again.' }, { status: 503 })
        if (bonus?.length) return NextResponse.json({ success: false, error: 'This order has a linked free item. Ask dispatch to change both lines together.' }, { status: 409 })
      }
    }

    // --- Delivery date -----------------------------------------------------
    let deliveryDate = amendmentDay as string | null
    if (changesDay && body.deliveryDate) {
      const { data: settings, error: calendarError } = await admin.from('extension_settings').select('holidays, cutoff_time, delivery_day_scheme, pinned_delivery_date').eq('id', 1).single()
      if (forCall && calendarError) return NextResponse.json({ success: false, error: 'Could not verify available delivery days. Try again.' }, { status: 503 })
      const holidays: Array<{ start: string; end: string; label?: string }> = Array.isArray(settings?.holidays) ? settings.holidays : []
      const day = new Date(body.deliveryDate + 'T00:00:00Z')
      const holiday = holidays.find((h) => h.start && body.deliveryDate! >= h.start && body.deliveryDate! <= (h.end || h.start))
      if (day.getUTCDay() === 0 || holiday) {
        // Same rule as creation: a day the agent chose is refused with the
        // reason, never moved behind their back after it was promised.
        const reason = day.getUTCDay() === 0 ? 'a Sunday' : holiday?.label ? `a holiday (${holiday.label})` : 'a closed day'
        return NextResponse.json(
          { success: false, error: `${body.deliveryDate} is ${reason} - no deliveries that day. Pick another date before promising it.` },
          { status: 409 },
        )
      }
      // ON THE RIDER'S PAPER = THE RIDER'S ORDER FOR THAT DAY (owner, 12 Nov: Gaetan Melisse was on Hishaam's sheet
      // for the 12th; he asked on WhatsApp when the rider would come, the AI read a change of day and re-dated the
      // order to the 13th: it left the rider's list with no trace and no stock_out tick to trigger the van rule).
      // 1. The AI never changes the day of such an order: the reply is held for a person (order_amend_failed).
      // 2. A person's change is a POSTPONEMENT: the rider keeps the order and sees it on his Results as postponed.
      if (committed && byAi) {
        return NextResponse.json(
          { success: false, error: `This order is on the rider's ${where} for ${round}. The AI does not change its day: a person decides with the customer and the rider.` },
          { status: 409 },
        )
      }
      deliveryDate = body.deliveryDate
      // Same cut-off floor as new bookings and contractor postponements (23:30): never earlier than the first open day.
      {
        const { firstDeliveryDate } = await import('@/lib/orders/quick-order')
        const st = settings
        const nowMU = mauritiusNow()
        const floor = firstDeliveryDate(nowMU, String(st?.cutoff_time ?? '20:00'), (st?.delivery_day_scheme as Record<string, string | number | null | undefined>) ?? {}, Array.isArray(st?.holidays) ? st!.holidays : [], typeof st?.pinned_delivery_date === 'string' ? st.pinned_delivery_date : null)
        if (forCall && deliveryDate < floor) return NextResponse.json({ success: false, error: `The earliest available delivery date is ${floor}. Choose another day before confirming with the customer.` }, { status: 409 })
        if (deliveryDate && deliveryDate < floor) { changed.push(`(${deliveryDate} is closed after the cut-off - moved to ${floor})`); deliveryDate = floor; body.deliveryDate = floor }
      }
      // AN ORDER ALREADY LOADED ON A VAN IS POSTPONED, NOT RE-DATED. Rewriting delivery_date re-routed it and
      // dropped the rider (Khatyjah Malik, 4 Nov: on Munsah's printed sheet and van, then vanished from his list
      // when the client asked for the 5th). Keep the rider and the goods; the sheet logic sees a postponement.
      // Loaded = stock_out ticked, whether or not the van has left yet (Sylvie, Madhs: loaded 5 Nov evening for 6 Nov,
      // re-dated before the round and lost from the sheet logic). A DB trigger enforces the same rule for every writer.
      const loadedOnVan = committed && body.deliveryDate > round
      if (loadedOnVan) {
        const now = new Date().toISOString()
        dropUpdates.rescheduled_to = body.deliveryDate
        dropUpdates.reschedule_requested_to = null
        dropUpdates.reschedule_reason = `Client asked for ${body.deliveryDate} (changed from the inbox while the order was on the rider's ${where})`
        dropUpdates.reschedule_by = user.id
        dropUpdates.reschedule_at = now
        dropUpdates.reschedule_validated_by = user.id
        dropUpdates.reschedule_validated_at = now
        dropUpdates.reschedule_declined_at = null
        const recordPostponement = async () => {
          const { data: prior } = await admin.from('delivery_attempts').select('attempt_no').eq('delivery_id', id).order('attempt_no', { ascending: false }).limit(1)
          await admin.from('delivery_attempts').upsert({ delivery_id: id, attempt_no: (prior?.[0]?.attempt_no ?? 0) + 1, attempt_date: round, status: 'not_attempted', rider_id: riderOnRound, notes: `Client asked for ${body.deliveryDate}` }, { onConflict: 'delivery_id,attempt_no', ignoreDuplicates: forCall })
        }
        if (forCall) recordCallPostponement = recordPostponement
        else await recordPostponement()
        changed.push(`postponed to ${body.deliveryDate} (stays with the rider, shown as postponed on his round)`)
      } else if (forCall && order.rescheduled_to) {
        const now = new Date().toISOString()
        Object.assign(dropUpdates, { rescheduled_to: body.deliveryDate, reschedule_requested_to: null, reschedule_reason: 'Delivery day changed on confirmation call', reschedule_by: user.id, reschedule_at: now, reschedule_validated_by: user.id, reschedule_validated_at: now, reschedule_declined_at: null })
        changed.push(`delivery date to ${body.deliveryDate}`)
      } else {
        dropUpdates.delivery_date = body.deliveryDate
        changed.push(`delivery date to ${body.deliveryDate}`)
      }
    }

    // --- Locality ----------------------------------------------------------
    // ADDRESS CHANGE ON A PRINTED / LOADED ORDER (owner, 15 Nov: Dana Gangoosirdar was on Jeffrey's printed sheet
    // and van for the 14th; at 10:52 she wrote "my address: ... Wooton", the AI changed the locality and the
    // re-routing silently moved her to Thierry, who had no parcel). Same rule as the day:
    // 1. The AI never changes it: the reply is held for a person (order_amend_failed).
    // 2. A person may change it, but the order STAYS with the rider who has the parcel, with a note on the order.
    let locality = oldLocality
    let keepRider = false
    let addressNote: string | null = null
    if (changesRegion) {
      if (committed && byAi) {
        return NextResponse.json(
          { success: false, error: `This order is on the rider's ${where} for ${round}. The AI does not change its address: a person checks with the rider before moving it.` },
          { status: 409 },
        )
      }
      locality = requestedLocality
      dropUpdates.locality = locality
      if (committed) {
        keepRider = true
        const stampMU = new Date().toLocaleString('en-GB', { timeZone: 'Indian/Mauritius', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
        addressNote = `ADDRESS CHANGED ${stampMU}: was ${oldLocality || '-'}, now ${locality} - kept with the rider (on his ${where} for ${round})`
        changed.push(`locality to ${locality} (stays with the same rider: already on his ${where} for ${round} - tell him the new address, or move it in Assign day)`)
      } else {
        changed.push(`locality to ${locality}`)
      }
    }

    // Routing follows the address AND the day, so re-resolve whenever either
    // moved - otherwise the order keeps the old address's rider.
    // A postponed loaded order keeps its rider: only a locality change or a true re-date re-resolves routing.
    // An address change on a printed / loaded order keeps its rider too (keepRider).
    if (!keepRider && (dropUpdates.locality !== undefined || dropUpdates.delivery_date !== undefined)) {
      const allocation = await resolveRegionAllocation(admin, locality, deliveryDate || null)
      dropUpdates.rte = allocation.routeCode
      dropUpdates.contractor_id = allocation.contractorId
      dropUpdates.rider_id = allocation.riderId
      dropUpdates.assigned_at = allocation.contractorId ? new Date().toISOString() : null
    }

    // --- Product and quantity (this row only) ------------------------------
    let products = (order.products || '').trim()
    let qty = Number(order.qty ?? 1) || 1
    let repriced = false
    if (forCall && body.productId) {
      const { data: picked, error: productError } = await admin.from('products').select('id, name, price, bundle_prices, is_b1g1, has_variants, sold_out, product_variants(attribute_value)').eq('id', body.productId).eq('is_active', true).maybeSingle()
      if (productError) return NextResponse.json({ success: false, error: 'Could not check catalogue pricing. Try again.' }, { status: 503 })
      if (!picked || picked.sold_out) return NextResponse.json({ success: false, error: 'Choose an available product from the catalogue.' }, { status: 409 })
      const nextQty = body.qty!
      // The call form starts from the stored quantity of paid packs. The
      // catalogue prices pieces, so use the same pack calculation as CMS.
      const packSize = setSize(picked)
      const quote = packSize ? cmsQuote(picked, nextQty) : null
      if (quote && 'error' in quote) return NextResponse.json({ success: false, error: quote.error }, { status: 409 })
      const amount = quote?.amount ?? priceFor(picked as QuickOrderProduct, nextQty)
      if (quote && Math.abs(amount - body.expectedAmount!) > 0.005) {
        return NextResponse.json({ success: false, error: `Check the number of sets. The catalogue total for ${quote.offer} is Rs ${amount.toLocaleString('en-GB')}. Refresh and verify the total with the customer.` }, { status: 409 })
      }
      if (amount <= 0 || Math.abs(amount - body.expectedAmount!) > 0.005) return NextResponse.json({ success: false, error: 'The catalogue price is missing or has changed. Refresh before quoting the order.' }, { status: 409 })
      const same = !!exactProductId(products, [picked]) && (!order.product_id || order.product_id === picked.id)
      if (!same && order.product_id === picked.id) {
        return NextResponse.json({ success: false, error: 'The saved product link disagrees with this order. Check the item in Deliveries before changing its quantity.' }, { status: 409 })
      }
      if (!same) {
        const names = await listNamesFor(admin, [picked.name])
        Object.assign(updates, { products: picked.name, product_id: picked.id, list_product: names.get(picked.name) ?? picked.name })
        changed.push(`product to ${picked.name}`)
      }
      if (nextQty !== qty) changed.push(`quantity to ${nextQty}`)
      if (changed.length && (!same || nextQty !== qty)) Object.assign(updates, { qty: nextQty, amount, product_id: picked.id })
    }
    if (!forCall && typeof body.products === 'string' && body.products.trim() && body.products.trim().toLowerCase() !== products.toLowerCase()) {
      products = body.products.trim().slice(0, 500)
      Object.assign(updates, { products }, await productFieldsFor(admin, products))
      repriced = true
      changed.push(`product to ${products}`)
    }
    if (!forCall && Number.isInteger(body.qty) && (body.qty as number) > 0 && body.qty !== qty) {
      qty = body.qty as number
      updates.qty = qty
      repriced = true
      changed.push(`quantity to ${qty}`)
    }

    // The money is never the browser's to decide: a changed item or count is
    // repriced from the catalogue, with the same tiers the panel quotes.
    // An exchange stays free and a trade-in's settlement is not recomputed here.
    if (repriced && (order.sales_type || 'sale') === 'sale') {
      const { data: catalogue } = await admin
        .from('products')
        .select('id, name, price, bundle_prices, is_b1g1, has_variants')
        .ilike('name', products)
        .limit(1)
        .maybeSingle()
      if (!catalogue) {
        return NextResponse.json(
          { success: false, error: `"${products}" is not in the catalogue, so the order cannot be repriced. Change it in Deliveries instead.` },
          { status: 409 },
        )
      }
      // A chat count and a matching draft can both mean six pieces, while
      // the booking needs three paid offers. Require a verified pack quote.
      if (catalogue.is_b1g1 && (updates.qty !== undefined || qty > 1)) {
        return NextResponse.json({ success: false, error: 'For Buy 1 Get 1 Free, use Change order in Confirmation calls to enter paid offers and check the total including free pieces.' }, { status: 409 })
      }
      // Chat amendments can describe loose pieces OR sets and do not carry
      // a verified pack count or total. Never persist that number as packs.
      if (setSize(catalogue) > 0) {
        if (qty > 1) {
          return NextResponse.json({ success: false, error: 'This item is sold in sets. Confirm how many complete sets the customer wants. Use Change order in Confirmation calls to check the total before saving.' }, { status: 409 })
        }
        const quote = cmsQuote(catalogue, qty)
        if ('error' in quote) return NextResponse.json({ success: false, error: quote.error }, { status: 409 })
        updates.amount = quote.amount
      } else {
        updates.amount = priceFor(catalogue as QuickOrderProduct, qty)
      }
    }

    // --- Notes (this row only) ----------------------------------------------
    // The colour chosen after the confirmation, a rider instruction given later.
    // The browser sends the merged text; an empty string never wipes notes.
    if (typeof body.notes === 'string' && body.notes.trim() && body.notes.trim() !== (order.notes || '').trim()) {
      updates.notes = body.notes.trim().slice(0, 1000)
      changed.push(`notes to "${body.notes.trim().slice(0, 80)}"`)
    }

    if (forCall && typeof body.appendNote === 'string' && body.appendNote.trim()) {
      const note = [(order.notes ?? '').trim(), `CALL: ${body.appendNote.trim().slice(0, 300)}`].filter(Boolean).join(' | ')
      if (note.length > 1000) return NextResponse.json({ success: false, error: 'The rider note is too long. Shorten it before saving.' }, { status: 400 })
      updates.notes = note
      changed.push('rider note added')
    }

    if (addressNote) {
      updates.notes = [String(updates.notes ?? order.notes ?? '').trim(), addressNote].filter(Boolean).join(' | ').slice(0, 1000)
    }

    // --- Contact number (this row and its add-ons) ----------------------------
    // A corrected number moves no parcel, so it is allowed even on today's round:
    // the rider's app reads it live and he can finally call. Only a person may do
    // it - the AI reports the new number and the team confirms who gave it.
    let newContact: string | null = null
    if (typeof body.newContact1 === 'string' && body.newContact1.trim()) {
      const digits = body.newContact1.replace(/\D/g, '').replace(/^230(?=\d{7,8}$)/, '')
      if (!/^(?:5\d{7}|[2-4]\d{6}|[2-4]\d{7})$/.test(digits)) return NextResponse.json({ success: false, error: 'That is not a Mauritian mobile or fixed line.' }, { status: 400 })
      if (byAi) return NextResponse.json({ success: false, error: `The customer gave a new number (${digits}). A person must confirm it on the order - the AI does not change contact numbers.` }, { status: 409 })
      if (digits !== localDigits(order.contact_1)) {
        newContact = digits
        updates.contact_1 = digits
        dropUpdates.contact_1 = digits
        changed.push(`contact number to ${digits}`)
      }
    }

    if (!changed.length) return NextResponse.json({ success: true, changed: [], amount: Number(order.amount ?? 0) })

    const stamp = { updated_at: new Date().toISOString() }
    const write = admin.from('deliveries').update({ ...updates, ...dropUpdates, ...stamp }).eq('id', id)
    if (forCall || changesSaleItem) {
      write.in('status', ['pending', 'assigned'])
      if (order.updated_at) write.eq('updated_at', order.updated_at)
      else write.is('updated_at', null)
    }
    const { error, data: saved } = await (forCall || changesSaleItem ? write.select('id').maybeSingle() : write)
    if ((forCall || changesSaleItem) && !error && !saved) return NextResponse.json({ success: false, error: 'The order changed while it was open. Refresh before saving.' }, { status: 409 })
    if (error) {
      console.log('[v0] order amendment failed:', error.message)
      return NextResponse.json({ success: false, error: 'The order could not be changed, so nothing was sent.' }, { status: 500 })
    }

    await recordCallPostponement?.()

    // Address and rider changes leave a trace in the order's history (they used to change silently).
    const trail: Array<{ field: string; old_value: string | null; new_value: string | null }> = []
    if (updates.products !== undefined) trail.push({ field: 'products', old_value: (order.products as string | null) ?? null, new_value: String(updates.products) })
    if (updates.qty !== undefined && Number(updates.qty) !== Number(order.qty)) trail.push({ field: 'qty', old_value: String(order.qty ?? ''), new_value: String(updates.qty) })
    if (forCall && updates.notes !== undefined) trail.push({ field: 'notes', old_value: order.notes ?? null, new_value: String(updates.notes) })
    if (updates.amount !== undefined && Number(updates.amount) !== Number(order.amount ?? 0)) trail.push({ field: 'amount', old_value: String(order.amount ?? ''), new_value: String(updates.amount) })
    if (dropUpdates.delivery_date !== undefined) trail.push({ field: 'delivery_date', old_value: (order.delivery_date as string | null) ?? null, new_value: String(dropUpdates.delivery_date) })
    if (dropUpdates.rescheduled_to !== undefined && String(dropUpdates.rescheduled_to) !== (order.rescheduled_to ?? null)) trail.push({ field: 'rescheduled_to', old_value: (order.rescheduled_to as string | null) ?? null, new_value: String(dropUpdates.rescheduled_to) })
    if (dropUpdates.locality !== undefined) trail.push({ field: 'locality', old_value: oldLocality || null, new_value: locality })
    if (newContact) {
      trail.push({ field: 'contact_1', old_value: (order.contact_1 as string | null) ?? null, new_value: newContact })
      // The call that found the wrong number is reopened: the team calls the right one now.
      await admin.from('order_confirmation_calls').update({ outcome: 'callback', retry_at: new Date().toISOString(), result_reason: null, note: `New number ${newContact} given by the customer in the chat (was ${order.contact_1 ?? '-'})` })
        .eq('delivery_id', id).in('outcome', ['wrong_number', 'no_answer'])
    }
    if (dropUpdates.rider_id !== undefined && (dropUpdates.rider_id ?? null) !== riderOnRound) {
      trail.push({ field: 'rider_id', old_value: riderOnRound, new_value: (dropUpdates.rider_id as string | null) ?? null })
    }
    if (trail.length) {
      const { error: logError } = await admin.from('delivery_change_log').insert(
        trail.map((t) => ({ delivery_id: id, changed_by: user.id, ...t, reason: forCall ? 'Changed on the confirmation call' : 'Changed from the inbox (customer message)' })),
      )
      if (logError) console.log('[v0] amendment not logged:', logError.message)
    }

    // Items added to this drop share its day and address.
    let movedAddOns = 0
    if (Object.keys(dropUpdates).length && siblings.length) {
      const ids = siblings.map((s) => s.id)
      const { error: sibError } = await admin.from('deliveries').update({ ...dropUpdates, ...stamp }).in('id', ids).in('status', ['pending', 'assigned'])
      // The order itself is already correct; a failure here is reported, not fatal.
      if (sibError) console.log('[v0] add-ons not moved with the order:', sibError.message)
      else movedAddOns = ids.length
    }

    return NextResponse.json({ success: true, changed, movedAddOns, amount: Number(updates.amount ?? order.amount ?? 0) })
  } catch (e) {
    const message = e instanceof Error ? e.message : 'The order could not be changed'
    console.log('[v0] order amendment error:', message)
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
