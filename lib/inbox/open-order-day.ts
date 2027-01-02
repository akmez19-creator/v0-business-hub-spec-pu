import { dateStatedIn } from './order-amendment'

/** Open-order RPCs expose the original dispatch date. Enrich their exact
 * IDs from deliveries before using them for future drops or amendments. */
export type OrderDates = {
  id: string
  status: string
  delivery_date: string | null
  active_date: string | null
  rescheduled_to: string | null
  reschedule_requested_to: string | null
  reschedule_validated_at: string | null
}

export function openOrderDays(ids: readonly string[], rows: readonly OrderDates[] | null) {
  const byId = new Map(rows?.map(row => [row.id, row]))
  const days = new Map<string, {
    deliveryDate: string | null
    originalDeliveryDate: string | null
    requestedDeliveryDate: string | null
    awaitingDateValidation: boolean
    status: string
  }>()
  for (const id of ids) {
    const row = byId.get(id)
    // A concurrent closure or an incomplete read must not turn a pending
    // reschedule into a past delivery or an invitation to order twice.
    if (!row || !['pending', 'assigned'].includes(row.status) ||
        row.active_date === undefined || row.active_date !== (row.rescheduled_to ?? row.delivery_date)) return null
    days.set(id, {
      deliveryDate: row.active_date,
      status: row.status,
      originalDeliveryDate: row.delivery_date,
      requestedDeliveryDate: row.reschedule_requested_to ?? null,
      awaitingDateValidation: Boolean(row.rescheduled_to && !row.reschedule_validated_at),
    })
  }
  return days
}

/** Only the approved day can be promised on a rescheduled drop. A change
 * requires Dispatch or confirmation calls, including when the rider asked. */
export function conflictsWithDropDay(reply: string, approved: string, original: string | null, options: string[]) {
  const days = new Set([...options, ...(original ? [original] : [])])
  days.delete(approved)
  return [...days].some(day => dateStatedIn(reply, [approved, day]) === day)
}
