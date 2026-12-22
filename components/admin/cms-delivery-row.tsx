import type { QuickOrderProduct } from '@/lib/orders/quick-order'
import { cmsStage } from '@/lib/cms-review'
import { MAURITIUS_TZ } from '@/lib/business-date'
import { Badge } from '@/components/ui/badge'
import { Phone, MapPin, Package, Bike, Calendar, Check } from 'lucide-react'
import { CmsEditActions } from '@/components/admin/cms-edit-actions'
import { RescheduleDialog } from '@/components/admin/reschedule-dialog'
import { CmsValidateActions } from '@/components/admin/cms-validate-actions'

/**
 * ONE CMS ORDER, rendered identically wherever it appears.
 *
 * This markup used to be a single ~130-line inline block inside the page, which
 * is why the page could only ever show ONE flat list: splitting the orders into
 * stages would have meant copying it. Extracted so the page can group by stage
 * without duplicating the row, and so a fix to the row applies everywhere.
 *
 * Scheduling and corrections use the same order revision in every stage.
 */

export interface CmsRowDelivery {
  id: string
  updated_at?: string | null
  cmsActivityAt?: number
  /** AK-1000042. Optional: only rows that have been issued a code carry one. */
  order_code?: string | null
  customer_name: string
  contact_1?: string | null
  contact_2?: string | null
  locality?: string | null
  products?: string | null
  qty?: number | null
  amount?: number | null
  status: string
  status_updated_at?: string | null
  reschedule_at?: string | null
  delivery_notes?: string | null
  delivery_date: string
  rescheduled_to?: string | null
  reschedule_requested_to?: string | null
  reschedule_reason?: string | null
  reschedule_validated_at?: string | null
  reschedule_declined_at?: string | null
  active_date?: string | null
  rider_id?: string | null
  contractor_id?: string | null
  sales_type?: string | null
}

function fmtDate(dateStr?: string | null) {
  if (!dateStr) return '-'
  return new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric',
  })
}

const TONE = {
  validate: 'border-amber-500/40 bg-amber-500/[0.07]',
  scheduled: 'border-violet-500/30 bg-violet-500/5',
  pending: 'border-border bg-muted/30',
  reviewed: 'border-emerald-500/25 bg-emerald-500/5',
} as const

export function CmsDeliveryRow({
  delivery,
  riderMap,
  riders,
  regions,
  products,
}: {
  delivery: CmsRowDelivery
  riderMap: Record<string, string>
  riders: { id: string; name: string; role: 'rider' }[]
  regions: string[]
  products: QuickOrderProduct[]
}) {
  const stage = cmsStage(delivery)
  const revision = {
    updated_at: delivery.updated_at ?? null,
    rescheduled_to: delivery.rescheduled_to ?? null,
    reschedule_requested_to: delivery.reschedule_requested_to ?? null,
    reschedule_validated_at: delivery.reschedule_validated_at ?? null,
    status_updated_at: delivery.status_updated_at ?? null,
  }

  // The reason text, with the internal marker stripped for display only.
  let reason = delivery.delivery_notes || 'No reason given'
  if (stage.isReviewed) reason = reason.replace('[REVIEWED] ', '')

  const activity = delivery.cmsActivityAt
  const activityLabel = stage.kind === 'reviewed' ? 'Reviewed' : stage.kind === 'scheduled' ? 'Treated' : 'Reported'

  return (
    <div className={`rounded-lg border p-4 transition-colors hover:bg-muted/40 ${TONE[stage.kind]}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        {/* WHO and WHY */}
        <div className="min-w-0 flex-1">
          <div className="mb-2 flex flex-wrap items-center gap-2 [&_[data-slot=badge]]:max-w-full [&_[data-slot=badge]]:whitespace-normal">
            {stage.kind === 'reviewed' && (
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/20">
                <Check className="h-3 w-3 text-emerald-600" />
              </span>
            )}
            {(stage.kind === 'validate' || stage.kind === 'scheduled') && (
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-violet-500/20">
                <Calendar className="h-3 w-3 text-violet-500" />
              </span>
            )}
            {/* THE ORDER ID, before the name. 762 clients share a full name, so
                the name alone cannot identify an order on the phone. Rendered
                only when present - never a placeholder, because a made-up code
                would be read out loud as if it were real. */}
            {delivery.order_code && (
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                {delivery.order_code}
              </span>
            )}
            <span className={`truncate font-semibold ${stage.kind === 'reviewed' ? 'text-muted-foreground' : ''}`}>
              {delivery.customer_name}
            </span>

            {/* The reason is the badge for un-postponed rows; for postponed
                ones the DATE is the headline and the reason sits below. */}
            {stage.postponedTo ? (
              <Badge variant="outline" className="shrink-0 border-violet-500/25 bg-violet-500/10 text-[10px] text-violet-500">
                {stage.isProposal ? 'asked for' : 'moved to'} {fmtDate(stage.postponedTo)}
              </Badge>
            ) : (
              <Badge
                variant="outline"
                className={`shrink-0 text-[10px] ${
                  stage.kind === 'reviewed'
                    ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-600'
                    : 'border-amber-500/20 bg-amber-500/10 text-amber-600'
                }`}
              >
                {reason}
              </Badge>
            )}

            {activity !== undefined && (
              <time className="text-xs text-muted-foreground" dateTime={new Date(activity).toISOString()}>
                {activityLabel} {new Date(activity).toLocaleString('en-GB', {
                  timeZone: MAURITIUS_TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
                })}
              </time>
            )}
            {delivery.reschedule_declined_at && (
              <Badge variant="outline" className="shrink-0 border-destructive/25 bg-destructive/10 text-[10px] text-destructive">
                previously rejected
              </Badge>
            )}
          </div>

          {stage.postponedTo && (
            <p className="mb-2 pl-7 text-xs text-muted-foreground">{reason}</p>
          )}

          <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
            <span className="flex items-center gap-1">
              <Phone className="h-3 w-3" />
              {delivery.contact_1}
            </span>
            <span className="flex items-center gap-1">
              <MapPin className="h-3 w-3" />
              {delivery.locality}
            </span>
            <span className="flex items-center gap-1">
              <Package className="h-3 w-3" />
              {delivery.qty || 1}x {delivery.products}
            </span>
            {delivery.rider_id && riderMap[delivery.rider_id] && (
              <span className="flex items-center gap-1">
                <Bike className="h-3 w-3" />
                {riderMap[delivery.rider_id]}
              </span>
            )}
          </div>
        </div>

        {/* MONEY, DATES and CONTROLS */}
        <div className="flex flex-wrap items-center gap-3 sm:justify-end">
          <div className="text-right">
            <span className="font-mono text-sm font-medium">Rs {delivery.amount || 0}</span>
            {/* The day it went out. Still shown once moved, because this day
                owns the van stock and the storekeeper's returns for the order. */}
            <p className="text-xs text-muted-foreground">went out {fmtDate(delivery.delivery_date)}</p>
            {stage.kind === 'scheduled' && (
              <p className="text-xs font-medium text-violet-500">
                validated for {fmtDate(stage.postponedTo)}
              </p>
            )}
            {stage.kind === 'validate' && (
              <p className="text-xs font-medium text-amber-600">
                {stage.isProposal ? 'not in the flow yet' : 'already in the flow, unchecked'}
              </p>
            )}
          </div>

          <RescheduleDialog delivery={delivery} cmsRevision={revision} />
          <CmsEditActions delivery={delivery} riders={riders} regions={regions} products={products} />
        </div>
      </div>

      {/* The gate. Only the stage that needs a decision renders it. */}
      {stage.kind === 'validate' && stage.postponedTo && (
        <div className="mt-3 flex flex-col gap-2 border-t border-amber-500/20 pt-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-muted-foreground">
            {stage.isProposal
              ? 'A rider asked for this day. It does not count until you validate it.'
              : 'This date is already steering the round, but nobody validated it.'}
            {' Matching add-ons and gifts move with the main order.'}
          </p>
          <CmsValidateActions
            deliveryId={delivery.id}
            cmsRevision={revision}
            proposedDate={stage.postponedTo}
            isProposal={stage.isProposal}
          />
        </div>
      )}
    </div>
  )
}
