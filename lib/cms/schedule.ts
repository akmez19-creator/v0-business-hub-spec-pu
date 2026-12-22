import { cmsFamily } from './family'
import type { Client } from 'pg'
import { todayInMauritius } from '@/lib/business-date'
import { cmsStage } from '@/lib/cms-review'
import { isNonWorkingDay, type Holiday } from '@/lib/orders/quick-order'
import { auditCms, CmsError } from './transaction'

export type CmsScheduleRevision = {
  updated_at: string | null
  status_updated_at: string | null
  reschedule_validated_at: string | null
  rescheduled_to: string | null
  reschedule_requested_to: string | null
}

export type CmsScheduleDecision =
  | { kind: 'apply'; date: string; reason: string; proposal: string | null }
  | { kind: 'validate' | 'decline'; proposedDate: string; isProposal: boolean; overrideDate?: string }
  | { kind: 'undo'; bookedDate: string | null }

type Line = {
  id: string
  status: string
  sales_type: string | null
  parent_delivery_id: string | null
  rider_id: string | null
  contractor_id: string | null
  delivery_date: string
  rescheduled_to: string | null
  reschedule_requested_to: string | null
  reschedule_reason: string | null
  reschedule_validated_at: string | null
  status_updated_at: string | null
  revision_matches: boolean
  issued_again: boolean
  committed: boolean
}

const stale = 'The order or requested date has changed. Refresh CMS Review and check again.'
const linked = 'Check the main order, add-ons and free items together with Dispatch.'
const committed = 'This retry is already on a rider’s sheet or van. Check the round with the storekeeper.'
const validDate = (value: unknown): value is string => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value + 'T00:00:00Z').toJSON()?.slice(0, 10) === value

function decide(line: Line, action: CmsScheduleDecision) {
  const proposal = line.reschedule_requested_to
  const booked = line.rescheduled_to
  // A failed retry is now a physical result in its own right. It may be
  // scheduled again, but its existing date is no longer an undoable plan.
  const previous = cmsStage({ ...line, reschedule_requested_to: null })
  const failedDay = booked && previous.postponedTo === null ? booked : line.delivery_date
  if (action.kind === 'undo') {
    if (!booked || booked !== action.bookedDate || proposal || failedDay === booked) throw new CmsError(stale)
    return { target: null, reason: 'Retry removed in CMS Review', failedDay, proposalOnly: false }
  }
  if (action.kind === 'apply') {
    if (action.proposal !== proposal) throw new CmsError(stale)
    if (typeof action.reason !== 'string' || !action.reason.trim()) throw new CmsError('Give a reason for this change.')
    return { target: action.date, reason: action.reason.trim(), failedDay, proposalOnly: false }
  }
  const pending = cmsStage(line)
  if (pending.kind !== 'validate' || action.isProposal !== pending.isProposal ||
      action.proposedDate !== pending.postponedTo) throw new CmsError(stale)
  if (action.kind === 'decline') {
    // The rider may be proposing a new day over an approved booking. Declining
    // the proposal must not cancel that booking or invalidate its confirmation.
    return { target: proposal ? booked : null, reason: 'Retry declined in CMS Review', failedDay, proposalOnly: !!proposal }
  }
  if (action.kind !== 'validate') throw new CmsError(stale)
  return { target: action.overrideDate ?? action.proposedDate, reason: line.reschedule_reason?.trim() || 'Retry validated in CMS Review', failedDay, proposalOnly: false }
}

export async function scheduleCms(db: Client, actorId: string, id: string, revision: CmsScheduleRevision, action: CmsScheduleDecision) {
  if (typeof id !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ||
      !revision || revision.updated_at === undefined || revision.status_updated_at === undefined ||
      revision.rescheduled_to === undefined || revision.reschedule_requested_to === undefined ||
      revision.reschedule_validated_at === undefined || !action) throw new CmsError(stale)
  // PostgreSQL compares the original timestamptz, including microseconds.
  // Lock the parcel in a deterministic order before making any decision.
  const { rows } = await db.query<Line>(`
    ${cmsFamily}
    select d.id, d.status, d.sales_type, d.parent_delivery_id, d.rider_id, d.contractor_id,
           d.delivery_date::text, d.rescheduled_to::text, d.reschedule_requested_to::text,
           d.reschedule_reason, d.reschedule_validated_at::text, d.status_updated_at::text,
           (d.updated_at is not distinct from $2::timestamptz
            and d.status_updated_at is not distinct from $3::timestamptz
            and d.rescheduled_to is not distinct from $4::date
            and d.reschedule_requested_to is not distinct from $5::date
            and d.reschedule_validated_at is not distinct from $6::timestamptz) as revision_matches,
           (d.stock_out and d.stock_out_at > d.status_updated_at) as issued_again,
           (d.delivered_at is not null or d.rider_paid or d.cash_collected or d.juice_collected
            or d.contractor_cash_counted_at is not null or d.juice_transferred_at is not null
            or coalesce(d.payment_cash,0) <> 0 or coalesce(d.payment_juice,0) <> 0
            or coalesce(d.payment_bank,0) <> 0) as committed
      from family f join public.deliveries d on d.id=f.id
     where d.status is distinct from 'cancelled'
     order by d.id for update of d`, [id, revision.updated_at, revision.status_updated_at,
       revision.rescheduled_to, revision.reschedule_requested_to, revision.reschedule_validated_at])
  const owner = rows.find(row => row.id === id.toLowerCase())
  if (!owner || owner.status !== 'cms' || !owner.revision_matches || !owner.delivery_date) throw new CmsError(stale)
  if (owner.sales_type === 'free_item' || owner.parent_delivery_id) throw new CmsError(linked)
  const { target, reason, failedDay, proposalOnly } = decide(owner, action)
  const approving = action.kind === 'validate' || action.kind === 'apply'
  if (approving) {
    if (!validDate(target) || target < todayInMauritius() || target <= failedDay || target <= owner.delivery_date) {
      throw new CmsError('Choose today or a later day in Mauritius, after the failed round.')
    }
    const { rows: [settings] } = await db.query<{ holidays: Holiday[] | null }>(
      'select holidays from public.extension_settings where id=1')
    if (isNonWorkingDay(new Date(target + 'T12:00:00'), settings?.holidays ?? [])) {
      throw new CmsError('Choose a working delivery day.')
    }
  }
  const changedDay = owner.rescheduled_to !== target
  // Rejecting just a proposal is a decision on the parent. No line moves.
  const parcel = proposalOnly ? [owner] : rows
  for (const line of parcel) {
    if (line.id !== owner.id && ((line.sales_type !== 'free_item' && line.status !== 'cms') ||
        !['pending', 'assigned', 'cms'].includes(line.status) ||
        line.delivery_date !== owner.delivery_date || line.rescheduled_to !== owner.rescheduled_to ||
        line.rider_id !== owner.rider_id || line.contractor_id !== owner.contractor_id ||
        (line.reschedule_requested_to && line.reschedule_requested_to !== owner.reschedule_requested_to))) {
      throw new CmsError(linked)
    }
    if (line.committed) throw new CmsError('This order has a payment or delivery result. Check it with the storekeeper.')
    if (changedDay && line.issued_again) throw new CmsError(committed)
  }
  if (!changedDay && approving && !owner.reschedule_requested_to && owner.reschedule_validated_at &&
      owner.reschedule_reason === reason) return
  if (changedDay) {
    const { rows: [guard] } = await db.query<{ printed: boolean; off: boolean }>(`
      select exists (
        select 1 from public.rider_sheet_issues s
         where s.sheet_date = $2::date and s.sheet_date > $3::date
           and exists (select 1 from unnest($1::uuid[]) r(id)
             where s.orders @> jsonb_build_array(jsonb_build_object('id',r.id)))
      ) as printed, exists (
        select 1 from public.rider_days_off where rider_id=$4 and off_date=$5::date
      ) as off`, [parcel.map(d => d.id), owner.rescheduled_to, failedDay, owner.rider_id, target])
    if (guard.printed) throw new CmsError(committed)
    if (guard.off) throw new CmsError('This rider is off that day. Choose another day or contact Dispatch.')
  }

  for (const line of parcel) {
    if (approving && line.status === 'cms') {
      // Never overwrite attempt 1 or invent a future physical attempt. The
      // next round creates its own history when the rider actually goes out.
      await db.query(`
        insert into public.delivery_attempts (delivery_id, attempt_no, attempt_date, status, rider_id, notes)
        select d.id, (select coalesce(max(a.attempt_no),0)+1 from public.delivery_attempts a where a.delivery_id=d.id),
               $2::date, 'cms', d.rider_id, d.delivery_notes
          from public.deliveries d where d.id=$1 and not exists (
            select 1 from public.delivery_attempts a where a.delivery_id=d.id and a.attempt_date=$2::date
          )`, [line.id, failedDay])
    }
    const saved = proposalOnly
      ? await db.query(`
          update public.deliveries set reschedule_requested_to=null,
                 reschedule_declined_at=now(), updated_at=now() where id=$1`, [line.id])
      : await db.query(`
          update public.deliveries set rescheduled_to=$2::date, reschedule_requested_to=null,
                 reschedule_by=$3, reschedule_reason=$4, reschedule_validated_by=$3,
                 reschedule_at=case when rescheduled_to is distinct from $2::date then now() else reschedule_at end,
                 reschedule_validated_at=case when $2::date is null then null else now() end,
                 reschedule_declined_at=case when $5::boolean then now() else null end, updated_at=now()
           where id=$1`, [line.id, target, actorId, approving ? reason : null, action.kind === 'decline'])
    if (saved.rowCount !== 1) throw new CmsError(stale)
    if (line.status === 'cms') {
      await db.query(`
        insert into public.cms_log (delivery_id, event, old_status, new_status, reason_text,
          is_postponed, postponed_to, rider_id, contractor_id, delivery_date, amount, changed_by, note)
        select id,$2,status,status,$3,rescheduled_to is not null,rescheduled_to,rider_id,contractor_id,
               delivery_date,amount,$4,$5 from public.deliveries where id=$1`,
      [line.id, approving ? 'rescheduled' : 'reschedule_declined', reason, actorId,
        proposalOnly ? 'Declined the requested day. Current booking retained.' : reason])
    }
    await auditCms(db, actorId, line.id, 'cms_schedule',
      { day: line.rescheduled_to, request: line.reschedule_requested_to, approved: line.reschedule_validated_at, reason: line.reschedule_reason },
      { day: target, request: null, decision: action.kind }, reason)
  }
}
