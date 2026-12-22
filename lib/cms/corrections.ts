import { cmsFamily } from './family'
import { createHash } from 'node:crypto'
import type { Client } from 'pg'
import type { QuickOrderProduct } from '@/lib/orders/quick-order'
import { auditCms, CmsError } from './transaction'
import { cmsQuote } from './quote'

const stale = 'The order changed. Refresh CMS Review and check the latest result.'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const requireId = (id: string) => {
  if (typeof id !== 'string' || !uuid.test(id)) throw new CmsError(stale)
}
function reason(value: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > 400) throw new CmsError('Enter a short reason (up to 400 characters).')
  return value.trim()
}

export type ReviewTarget = { id: string; revision: string | null; notes: string | null; failedAt: string | null }
export type Correction =
  | { kind: 'locality'; locality: string }
  | { kind: 'replace' | 'add'; productId: string; qty: number; expectedAmount: number }
  | { kind: 'rider'; riderId: string }
  | { kind: 'result' }
export type CorrectionInput = { id: string; version: string; change: Correction; reason: string }

// This action intentionally has no generic order patch, reset or delete path.
// Review markers affect only the existing note prefix, never the CMS outcome.
export async function recordReview(db: Client, actor: string, target: ReviewTarget, reviewed: boolean) {
  requireId(target?.id)
  if (typeof reviewed !== 'boolean') throw new CmsError(stale)
  const { rows: [row] } = await db.query(`
    select delivery_notes, updated_at is not distinct from $2::timestamptz as current
    from public.deliveries where id=$1 and status='cms'
      and status_updated_at is not distinct from $3::timestamptz for update`,
    [target.id, target.revision, target.failedAt])
  if (!row) throw new CmsError(stale)
  const notes = row.delivery_notes ?? ''
  const was = notes.startsWith('[REVIEWED]')
  if (was === reviewed) return
  if (!row.current || row.delivery_notes !== target.notes) throw new CmsError(stale)
  // Keep machine-readable item-change segments at the start of a segment.
  const next = reviewed ? '[REVIEWED] ' + (notes.startsWith('ITEM CHANGED ') ? '| ' : '') + notes
    : notes.replace(/^\[REVIEWED\] ?(\| (?=ITEM CHANGED ))?/, '')
  await db.query('update public.deliveries set delivery_notes=$2, updated_at=now() where id=$1', [target.id, next || null])
  await auditCms(db, actor, target.id, 'cms_reviewed', was, reviewed, reviewed ? 'Marked reviewed' : 'Reopened for review')
}

type Line = {
  id: string; order_code: string | null; products: string | null; qty: number | null; amount: string | null
  status: string; sales_type: string | null; rider_id: string | null; contractor_id: string | null
  locality: string | null; delivery_date: string; active_date: string; stock_verified: boolean | null
  stock_out: boolean | null; rider: string | null; issued: boolean; closed: boolean
}

export async function correctionContext(db: Client, id: string) {
  requireId(id)
  // Follow both directions, including gifts attached to a child line. UNION
  // deduplicates a malformed cycle. Lock in stable order before comparing.
  const { rows } = await db.query<Line>(`
    ${cmsFamily}
    select d.id, d.order_code, d.products, d.product_id, d.qty, d.amount, d.status, d.sales_type,
      d.rider_id, d.contractor_id, d.locality, d.delivery_date::text, d.active_date::text,
      d.updated_at::text, d.status_updated_at::text, d.delivery_notes, d.reschedule_requested_to,
      d.stock_verified, d.stock_out, d.source_delivery_id, d.parent_delivery_id, d.pending_modification_id,
      r.name as rider,
      (d.stock_out or exists(select 1 from public.rider_sheet_issues s where s.rider_id=d.rider_id
        and s.sheet_date=d.active_date and s.orders @> jsonb_build_array(jsonb_build_object('id',d.id)))) as issued,
      (d.delivered_at is not null or d.cancelled_at is not null or d.rider_paid or d.cash_collected or d.juice_collected
        or d.payment_status='paid' or coalesce(d.payment_cash,0)<>0 or coalesce(d.payment_juice,0)<>0
        or coalesce(d.payment_bank,0)<>0) as closed
    from family f join public.deliveries d on d.id=f.id left join public.riders r on r.id=d.rider_id
    order by d.id for update of d`, [id])
  const selected = rows.find(row => row.id === id)
  if (!selected || selected.status !== 'cms') throw new CmsError(stale)
  const version = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
  const lines = rows.map(row => ({
    id: row.id,
    summary: [row.order_code, row.status.toUpperCase(), (row.qty ?? '?') + ' × ' + (row.products ?? 'Unknown product'),
      'Rs ' + (row.amount ?? '—'), row.sales_type === 'free_item' && 'Free item', row.rider, row.delivery_date,
      row.stock_verified ? 'Return verified' : row.issued ? 'Printed or loaded' : null].filter(Boolean).join(' · '),
  }))
  const canMove = rows.every(row => row.status === 'cms' && !row.closed && row.locality === selected.locality &&
    row.active_date === selected.active_date && row.rider_id === selected.rider_id && row.contractor_id === selected.contractor_id)
  return { rows, selected, preview: { version, lines, canMove, locality: selected.locality, isGift: selected.sales_type === 'free_item' } }
}

export type CorrectionPreview = Awaited<ReturnType<typeof correctionContext>>['preview']

// Never apply a stock request from the log as an order patch. The original
// row is the source for returns, van carryover, cash and rider results.
export async function saveCorrection(db: Client, actor: string, input: CorrectionInput) {
  const why = reason(input?.reason)
  const { rows, selected, preview } = await correctionContext(db, input.id)
  if (input.version !== preview.version) throw new CmsError(stale)
  const change = input.change
  if (change?.kind === 'locality') {
    if (!preview.canMove) throw new CmsError('The linked lines have different results or routes. Check them together in Results.')
    const { rows: [place] } = await db.query('select name from public.localities where is_active and name=$1 for share', [change.locality])
    if (!place || place.name === selected.locality) throw new CmsError('Choose a different active locality.')
    for (const row of rows) {
      await db.query('update public.deliveries set locality=$2, address_pin_recheck=true, updated_at=now() where id=$1', [row.id, place.name])
      await auditCms(db, actor, row.id, 'locality', row.locality, place.name, 'CMS Review · ' + why)
    }
    return 'Locality saved. Check the pin and inform the rider before the next attempt.'
  }
  const open = await db.query(`
    select 1 from public.delivery_change_log l where l.delivery_id=any($1::uuid[]) and l.field='cms_correction'
    and not exists (select 1 from public.delivery_change_log c where c.delivery_id=l.delivery_id
      and c.field='cms_correction_closed' and c.old_value=l.id::text) limit 1`, [rows.map(r => r.id)])
  if (open.rows.length) throw new CmsError('This group already has an open correction. See Corrections in CMS Review.')
  let proposal: string
  if (change?.kind === 'replace' || change?.kind === 'add') {
    if (preview.isGift) throw new CmsError('Start with the paid order so the gift stays linked.')
    requireId(change.productId)
    const { rows: [product] } = await db.query<QuickOrderProduct>(
      'select id,name,price,bundle_prices,is_b1g1,has_variants,sold_out from public.products where id=$1 and is_active for share',
      [change.productId])
    const quote = cmsQuote(product, change.qty)
    if ('error' in quote) throw new CmsError(quote.error)
    if (quote.amount !== change.expectedAmount) throw new CmsError('The catalogue price changed. Refresh and check the new total.')
    proposal = [change.kind === 'add' ? 'Add' : 'Change to', change.qty + ' × ' + quote.label, 'Rs ' + quote.amount, quote.offer].filter(Boolean).join(' · ')
  } else if (change?.kind === 'rider') {
    requireId(change.riderId)
    const { rows: [rider] } = await db.query('select name,contractor_id from public.riders where id=$1 and is_active for share', [change.riderId])
    if (!rider?.contractor_id || change.riderId === selected.rider_id) throw new CmsError('Choose a different active rider with a contractor.')
    proposal = 'Next rider · ' + rider.name + ' · Rider reference ' + change.riderId.slice(-6)
  } else if (change?.kind === 'result') {
    proposal = 'Check result, payment or return with the storekeeper'
  } else throw new CmsError('Choose a correction.')
  await auditCms(db, actor, input.id, 'cms_correction', preview.lines.map(l => l.summary).join('\n'), proposal, why)
  return 'Saved under Corrections for reconciliation. The order and stock are unchanged.'
}

export async function closeCorrection(db: Client, actor: string, id: string, resolution: string) {
  requireId(id)
  const note = reason(resolution)
  const { rows: [request] } = await db.query(`select delivery_id from public.delivery_change_log
    where id=$1 and field='cms_correction' for update`, [id])
  if (!request) throw new CmsError('Correction unavailable. Refresh CMS Review.')
  const closed = await db.query(`select 1 from public.delivery_change_log where delivery_id=$1
    and field='cms_correction_closed' and old_value=$2`, [request.delivery_id, id])
  if (!closed.rows.length) await auditCms(db, actor, request.delivery_id, 'cms_correction_closed', id, 'Closed', note)
}
