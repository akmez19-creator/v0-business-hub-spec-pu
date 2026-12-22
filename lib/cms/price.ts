import type { Client } from 'pg'
import { auditCms, CmsError } from './transaction'
import { priceReview, validPrice, type PriceDecision, type PriceOrder, type PriceRequest } from './price-policy'

const stale = 'The order or request has changed. Refresh CMS Review and check it again.'
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

// The transaction locks the order first, just like the other CMS commands.
// A printed or loaded order may still need a price decision. This path
// never changes its products, quantities, rider, status or stock history.
export async function decideCmsPrice(db: Client, actorId: string, input: PriceDecision) {
  if (!input || !uuid.test(input.deliveryId) || !uuid.test(input.modificationId) ||
      !['approve', 'reject'].includes(input.action) || !input.version ||
      (input.adjustedPrice !== undefined && (input.action !== 'approve' || !validPrice(input.adjustedPrice)))) {
    throw new CmsError('Check the request and enter a non-negative amount with at most two decimal places.')
  }
  const { deliveryId, modificationId, action } = input
  const { rows: [order] } = await db.query<PriceOrder & { settled: boolean }>(`
    select d.id, d.pending_modification_id, d.status, d.active_date::text, d.rider_id, d.contractor_id,
           d.products, d.amount, d.qty, d.updated_at,
           (d.delivered_at is not null or d.cancelled_at is not null or d.parent_delivery_id is not null or d.source_delivery_id is not null or d.no_stock or d.stock_verified or d.rider_paid or d.rider_paid_at is not null
            or d.cash_collected or d.juice_collected or d.cash_collected_at is not null or d.juice_collected_at is not null
            or d.contractor_cash_counted_at is not null or d.contractor_juice_counted_at is not null
            or d.juice_transferred_at is not null or d.payment_proof_url is not null or d.payment_ref_confirmed
            or coalesce(d.payment_status::text, 'unpaid') not in ('unpaid','pending')
            or coalesce(d.payment_cash,0) <> 0 or coalesce(d.payment_juice,0) <> 0 or coalesce(d.payment_bank,0) <> 0
            or d.reschedule_stock_mode = 'received_back' or d.sales_type::text in ('refund','trade_in','exchange','free_item','drop_off')
           ) as settled
      from public.deliveries d where d.id=$1 for update`, [deliveryId])
  if (!order || order.pending_modification_id !== modificationId) throw new CmsError(stale)
  const { rows: [request] } = await db.query<PriceRequest>(`
    select id, target_delivery_id, reason, status, qty, original_qty, original_price, new_price,
           product_name, rider_id, contractor_id, created_at
      from public.order_modifications
     where id=$1 and target_delivery_id=$2 and reason='product_cms' and status='pending'
       and source_delivery_id is null and reviewed_at is null and reviewed_by is null
     for update`, [modificationId, deliveryId])
  if (!request) throw new CmsError(stale)
  const review = priceReview(request, order)
  if ('blocked' in review) throw new CmsError(review.blocked)
  if (input.version !== review.version) throw new CmsError(stale)
  if (order.settled) throw new CmsError('Payment, stock or a result is already recorded. Review the round with the storekeeper.')
  const { rows: [links] } = await db.query<{ blocked: boolean }>(`
    select exists (
      select 1 from public.order_modifications m where m.id<>$2 and m.status='pending'
        and (m.target_delivery_id=$1 or m.source_delivery_id=$1)
    ) or exists (select 1 from public.deliveries x where x.id<>$1 and x.pending_modification_id=$2)
      or exists (select 1 from public.deliveries x where x.parent_delivery_id=$1 or
        (x.source_delivery_id=$1 and x.sales_type='free_item'))
      or exists (select 1 from public.return_collections where delivery_id=$1 and collection_date=$3)
      or exists (select 1 from public.payment_adjustments where delivery_id=$1)
      or exists (select 1 from public.cash_collection_sessions where contractor_id=$4 and collection_date=$3)
      or exists (select 1 from public.van_settlements where rider_id=$5 and target_date>$3)
      or ($6::uuid is distinct from $5::uuid and not exists
          (select 1 from public.riders where id=$5 and profile_id=$6))
      or ($7::uuid is distinct from $4::uuid and not exists
          (select 1 from public.contractors where id=$4 and profile_id=$7))
      as blocked`, [deliveryId, modificationId, order.active_date, order.contractor_id, order.rider_id, request.rider_id, request.contractor_id])
  if (!links || links.blocked) throw new CmsError('This order has other changes, returns or a settled round. Check it with the storekeeper.')
  const amount = action === 'reject' ? review.standardPrice : input.adjustedPrice ?? review.proposed
  const decision = action === 'reject' ? 'rejected' : 'approved'
  // UPDATE OF amount can run the pieces-to-sets trigger. Avoid that
  // column altogether on a straight approval. Reject *any* unexpected
  // trigger rewrite, including notes, quantity or catalogue fields.
  const changePrice = amount !== review.proposed
  const delivery = await db.query<{ intact: boolean; amount: string }>(`
    with before_order as materialized (
      select to_jsonb(d) - array['amount','pending_modification_id','updated_at'] as protected_fields
      from public.deliveries d where id=$1
    )
    update public.deliveries d set ${changePrice ? 'amount=$3,' : ''} pending_modification_id=null, updated_at=now()
      from before_order b
     where d.id=$1 and d.pending_modification_id=$2 and d.status in ('pending','assigned')
    returning d.amount, (d.pending_modification_id is null and
      (to_jsonb(d) - array['amount','pending_modification_id','updated_at']) = b.protected_fields) as intact`,
  changePrice ? [deliveryId, modificationId, amount] : [deliveryId, modificationId])
  if (delivery.rowCount !== 1) throw new CmsError(stale)
  if (!delivery.rows[0]?.intact || delivery.rows[0].amount == null || Number(delivery.rows[0].amount) !== amount) {
    throw new CmsError('The price would also change the order details. Nothing was saved. Check the round with the storekeeper.')
  }
  const modification = await db.query(`
    update public.order_modifications set status=$1, reviewed_by=$2, reviewed_at=now(), new_price=$3
     where id=$4 and target_delivery_id=$5 and status='pending' and reason='product_cms'`,
  [decision, actorId, amount, modificationId, deliveryId])
  if (modification.rowCount !== 1) throw new CmsError(stale)
  await auditCms(db, actorId, deliveryId, 'cms_price_review',
    { modificationId, amount: review.proposed, qty: review.retained, status: 'pending' },
    { modificationId, amount, qty: review.retained, status: decision },
    action === 'reject' ? 'Custom price rejected. Applied the standard price for the remaining items.' : 'Price approved for the remaining items.')
}
