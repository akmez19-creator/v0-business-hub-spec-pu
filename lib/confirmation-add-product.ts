'use server'

import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { mauritiusNow, muToday } from '@/lib/business-date'
import { isAiAgent } from '@/lib/inbox-ai-agent/identity'
import { listNamesFor } from '@/lib/list-labels'
import { orderPhone, orderProduct } from '@/lib/orders/duplicate-order'
import { firstDeliveryDate, isNonWorkingDay, MAX_QUICK_ORDER_QTY, priceFor, setSize } from '@/lib/orders/quick-order'
import { createAdminClient, createClient } from '@/lib/supabase/server'

const ROLES = ['admin', 'manager', 'marketing_agent', 'marketing_back_office', 'marketing_front_office']
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const open = (row: { status: string | null; cancelled_at: string | null }) => !row.cancelled_at && (row.status === 'pending' || row.status === 'assigned')
const unavailable = { error: 'This delivery has changed or is closed. Refresh the order or check with Dispatch.' }
const couldNotCheck = { error: 'Could not check the delivery or catalogue. Try again.' }

type Input = { deliveryId: string; productId: string; quantity: number; expectedAmount: number; day: string; locality: string; requestId: string }
type Result = { error: string } | { product: string; quantity: number; amount: number; code: string | null }

export async function addConfirmationProduct(input: Input): Promise<Result> {
  if (!input || typeof input.deliveryId !== 'string' || !uuid.test(input.deliveryId) || typeof input.productId !== 'string' || !uuid.test(input.productId) ||
    typeof input.requestId !== 'string' || !uuid.test(input.requestId) || !Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > MAX_QUICK_ORDER_QTY ||
    !Number.isFinite(input.expectedAmount) || input.expectedAmount <= 0) return { error: 'Choose a catalogue product and a valid quantity.' }

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Sign in before adding a product.' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, approved').eq('id', user.id).maybeSingle()
  if (!profile || !ROLES.includes(profile.role) || (!profile.approved && profile.role !== 'admin') || await isAiAgent(user.id)) return { error: 'Only approved staff can add products from a confirmation call.' }

  const columns = 'id, parent_delivery_id, active_date, locality, status, cancelled_at, sales_type, stock_out, rider_id, contractor_id, rte, medium, customer_name, contact_1, contact_2, ad_id, updated_at'
  const { data: selected, error: orderError } = await db.from('deliveries').select(columns).eq('id', input.deliveryId).maybeSingle()
  if (orderError) return couldNotCheck
  if (!selected) return unavailable
  const rootId = selected.parent_delivery_id ?? selected.id
  const [{ data: root, error: rootError }, { data: existing, error: existingError }] = await Promise.all([
    rootId === selected.id ? Promise.resolve({ data: selected, error: null }) : db.from('deliveries').select(columns).eq('id', rootId).maybeSingle(),
    db.from('deliveries').select('created_by, parent_delivery_id, product_id, products, qty, amount, order_code').eq('id', input.requestId).maybeSingle(),
  ])
  const booked = (row: { products: string; qty: number; amount: number; order_code: string | null }) => ({ product: row.products, quantity: Number(row.qty), amount: Number(row.amount), code: row.order_code })
  const replay = () => existing && existing.created_by === user.id && existing.parent_delivery_id === rootId && existing.product_id === input.productId && Number(existing.qty) === input.quantity && Number(existing.amount) === input.expectedAmount
  if (rootError || existingError) return couldNotCheck
  if (existing) return replay() ? booked(existing) : unavailable
  if (!root || !open(root) || !open(selected) || !root.active_date || root.active_date < muToday() || root.active_date !== input.day ||
    root.active_date !== selected.active_date || !root.locality?.trim() || root.locality !== input.locality || root.locality !== selected.locality ||
    root.rider_id !== selected.rider_id || root.medium !== selected.medium || !orderPhone(root.contact_1 || root.contact_2) ||
    orderPhone(root.contact_1 || root.contact_2) !== orderPhone(selected.contact_1 || selected.contact_2) || !root.customer_name?.trim()) return unavailable
  if ((root.sales_type ?? 'sale') !== 'sale' || (selected.sales_type ?? 'sale') !== 'sale') return { error: 'Ask Dispatch to add products to an exchange or other non-sale delivery.' }

  const day = root.active_date
  const [{ data: lines, error: linesError }, { data: product, error: productError }, { data: settings, error: settingsError }] = await Promise.all([
    db.from('deliveries').select('id, product_id, products, stock_out, rider_id, contact_1, contact_2')
      .or(`id.eq.${rootId},parent_delivery_id.eq.${rootId}`).eq('active_date', day).eq('locality', root.locality).in('status', ['pending', 'assigned']).is('cancelled_at', null),
    db.from('products').select('id, name, price, bundle_prices, sold_out').eq('id', input.productId).eq('is_active', true).maybeSingle(),
    db.from('extension_settings').select('cutoff_time, delivery_day_scheme, holidays, pinned_delivery_date').eq('id', 1).maybeSingle(),
  ])
  if (linesError || productError || settingsError || !settings || !lines?.some((line) => line.id === rootId) || !lines.some((line) => line.id === selected.id)) return couldNotCheck
  if (lines.some((line) => line.stock_out)) return { error: 'This delivery is already loaded. Ask Dispatch to add the product.' }
  const lineIds = lines.map((line) => line.id)
  const riders = [...new Set(lines.flatMap((line) => line.rider_id ? [line.rider_id] : []))]
  const [calls, sheets] = await Promise.all([
    db.from('order_confirmation_calls').select('delivery_id').in('delivery_id', lineIds).eq('outcome', 'cancelled').limit(1),
    riders.length ? db.from('rider_sheet_issues').select('orders').eq('sheet_date', day).in('rider_id', riders) : Promise.resolve({ data: [], error: null }),
  ])
  if (calls.error || sheets.error) return couldNotCheck
  if (calls.data?.length) return { error: 'The client cancelled this delivery. Ask Dispatch to review it.' }
  const ids = new Set(lineIds)
  if (sheets.data?.some((sheet) => Array.isArray(sheet.orders) && sheet.orders.some((line: { id?: string } | null) => line?.id && ids.has(line.id)))) return { error: 'This delivery is already on a printed rider sheet. Ask Dispatch to add the product.' }
  const holidays = Array.isArray(settings.holidays) ? settings.holidays : []
  if (day < firstDeliveryDate(mauritiusNow(), settings.cutoff_time ?? '20:00', settings.delivery_day_scheme ?? {}, holidays, settings.pinned_delivery_date) || isNonWorkingDay(new Date(`${day}T00:00:00`), holidays)) {
    return { error: 'New items can no longer be booked for this delivery date. Check with Dispatch.' }
  }
  if (!product || product.sold_out) return { error: 'This product is no longer available. Refresh the catalogue and choose another.' }
  const pricedQuantity = input.quantity * (setSize(product) || 1)
  if (pricedQuantity > MAX_QUICK_ORDER_QTY) return { error: 'The quantity exceeds the catalogue limit.' }
  const amount = priceFor(product, pricedQuantity)
  if (!Number.isFinite(amount) || amount <= 0 || amount !== input.expectedAmount) return { error: 'The catalogue price changed or is unavailable. Refresh before adding the product.' }
  if (lines.some((line) => line.product_id === product.id || orderProduct(line.products) === orderProduct(product.name))) return { error: 'This product is already on the delivery. Use Change order on that product line to increase its quantity.' }
  const { data: matching, error: matchingError } = await db.from('deliveries').select('contact_1, contact_2').eq('active_date', day).eq('product_id', product.id).in('status', ['pending', 'assigned']).is('cancelled_at', null)
  if (matchingError) return couldNotCheck
  const phone = orderPhone(root.contact_1 || root.contact_2)
  if (matching?.some((line) => orderPhone(line.contact_1 || line.contact_2) === phone)) return { error: 'This customer already has this product booked for that day. Check the existing product line before adding it again.' }

  const listName = (await listNamesFor(db, [product.name])).get(product.name.trim())
  const { data: confirmed, error: reconfirmError } = await db.from('deliveries').select(columns).eq('id', rootId).maybeSingle()
  if (reconfirmError) return couldNotCheck
  if (!confirmed || (Object.keys(root) as (keyof typeof root)[]).some((key) => confirmed[key] !== root[key])) return unavailable
  const now = new Date().toISOString()
  const { data, error } = await db.from('deliveries').upsert({
    id: input.requestId, parent_delivery_id: root.id, customer_name: root.customer_name,
    contact_1: root.contact_1 || root.contact_2, contact_2: root.contact_1 ? root.contact_2 : null,
    locality: root.locality, delivery_date: day, status: root.rider_id ? 'assigned' : 'pending', sales_type: 'sale',
    rider_id: root.rider_id, contractor_id: root.contractor_id, rte: root.rte, assigned_at: root.rider_id || root.contractor_id ? now : null,
    products: product.name, product_id: product.id, list_product: listName ?? null, qty: input.quantity, amount,
    medium: root.medium, ad_id: root.ad_id, entry_date: muToday(), created_by: user.id,
    reply_token: randomUUID(), reply_token_created_at: now,
  }, { onConflict: 'id', ignoreDuplicates: true }).select('products, qty, amount, order_code').maybeSingle()
  if (error || !data) return { error: 'Could not confirm the new line. Check the order or retry this same submission.' }
  revalidatePath('/dashboard/inbox/confirmations')
  revalidatePath('/dashboard/deliveries/all')
  return booked(data)
}
