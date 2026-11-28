import type { SupabaseClient } from '@supabase/supabase-js'

/** One line on All Deliveries answering "how did this order end up cancelled, and what took its place?" */
export interface CancelTrail {
  by: string | null
  at: string | null
  reason: string | null
  /** Seconds between entering the order and cancelling it. Small = a correction, large = a real cancellation. */
  afterEntrySeconds: number | null
  replacedBy: { code: string | null; date: string | null; sameItem: boolean } | null
}

export const CANCEL_REASON_CHIPS = [
  'Wrong colour / item - re-entered',
  'Wrong details - re-entered',
  'Duplicate of another order',
  'Client cancelled',
  'Client not reachable',
  'Out of stock',
] as const

/** "a" or "." tells nobody anything; a reason needs at least 3 letters or digits. */
export function isMeaningfulReason(reason: string | null | undefined): boolean {
  return (reason ?? '').replace(/[^\p{L}\p{N}]/gu, '').length >= 3
}

const last7 = (phone: string | null | undefined) => String(phone ?? '').replace(/\D/g, '').slice(-7)
const norm = (s: string | null | undefined) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim()

export interface TrailRow {
  id: string
  order_code: string | null
  customer_name: string | null
  contact_1: string | null
  products: string | null
  status: string
  created_at: string
  delivery_date: string | null
  rescheduled_to: string | null
  cancelled_at: string | null
  cancelled_by: string | null
  cancel_reason: string | null
}

/** The first live order of the same client entered after the cancelled one, within an hour of its entry. */
export function findReplacement(cancelled: TrailRow, candidates: TrailRow[]): TrailRow | null {
  const from = +new Date(cancelled.created_at)
  const sameClient = (r: TrailRow) =>
    (last7(r.contact_1) && last7(r.contact_1) === last7(cancelled.contact_1)) ||
    (norm(r.customer_name) && norm(r.customer_name) === norm(cancelled.customer_name))
  return (
    candidates
      .filter((r) => r.id !== cancelled.id && r.status !== 'cancelled' && sameClient(r))
      .filter((r) => {
        const t = +new Date(r.created_at)
        return t >= from && t - from <= 60 * 60 * 1000
      })
      .sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at))[0] ?? null
  )
}

/**
 * Trail for every cancelled row on the page, plus `replaces` (order code) for the live rows that took their place.
 * Candidates are read from the database because the replacement is usually not on the same page of the table.
 */
export async function loadCancelTrails(db: SupabaseClient, rows: TrailRow[]) {
  const cancelled = rows.filter((r) => r.status === 'cancelled')
  const trails = new Map<string, CancelTrail>()
  const replaces = new Map<string, string>()
  if (cancelled.length === 0) return { trails, replaces }

  const whoIds = [...new Set(cancelled.map((r) => r.cancelled_by).filter(Boolean))] as string[]
  const { data: people } = whoIds.length ? await db.from('profiles').select('id, name, email').in('id', whoIds) : { data: [] }
  const names = new Map((people ?? []).map((p) => [p.id as string, (p.name || p.email || null) as string | null]))

  await Promise.all(
    cancelled.map(async (c) => {
      const seven = last7(c.contact_1)
      const from = new Date(+new Date(c.created_at) - 1000).toISOString()
      const to = new Date(+new Date(c.created_at) + 60 * 60 * 1000).toISOString()
      const filters = [seven ? `contact_1.ilike.%${seven.slice(0, 3)}%${seven.slice(3)}%` : null, c.customer_name ? `customer_name.ilike.${c.customer_name.replace(/[,()%]/g, ' ')}` : null].filter(Boolean)
      let near: TrailRow[] = []
      if (filters.length) {
        const { data } = await db
          .from('deliveries')
          .select('id, order_code, customer_name, contact_1, products, status, created_at, delivery_date, rescheduled_to, cancelled_at, cancelled_by, cancel_reason')
          .or(filters.join(','))
          .gte('created_at', from)
          .lte('created_at', to)
          .limit(20)
        near = (data ?? []) as TrailRow[]
      }
      const next = findReplacement(c, near)
      if (next?.order_code && c.order_code) replaces.set(next.id, c.order_code)
      trails.set(c.id, {
        by: c.cancelled_by ? names.get(c.cancelled_by) ?? null : null,
        at: c.cancelled_at,
        reason: c.cancel_reason,
        afterEntrySeconds: c.cancelled_at ? Math.max(0, Math.round((+new Date(c.cancelled_at) - +new Date(c.created_at)) / 1000)) : null,
        replacedBy: next
          ? { code: next.order_code, date: next.rescheduled_to ?? next.delivery_date, sameItem: norm(next.products) === norm(c.products) }
          : null,
      })
    }),
  )
  return { trails, replaces }
}

export function describeSeconds(s: number): string {
  if (s < 90) return `${s}s`
  if (s < 5400) return `${Math.round(s / 60)} min`
  if (s < 172800) return `${Math.round(s / 3600)} h`
  return `${Math.round(s / 86400)} days`
}
