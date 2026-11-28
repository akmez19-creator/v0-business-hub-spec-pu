import 'server-only'
import { createAdminClient } from '@/lib/supabase/server'
import { todayInMauritius } from '@/lib/business-date'
import { LIVE_ORDER_STATUSES, orderDay, orderPhone, orderProduct, type ExistingOrder } from './duplicate-order'

/**
 * The duplicate orders that still matter TODAY: raised today, or going out
 * tomorrow. Everything older has either already shipped or is not urgent, and
 * listing all 170 at once would bury the ones a rider is about to deliver
 * twice.
 *
 * Read-only by design - nothing here cancels anything. Which copy to keep is a
 * judgement about a real customer, so it stays with the person who knows them.
 */
export type DuplicateGroup = {
  key: string
  customerName: string | null
  phone: string
  products: string
  deliveryDate: string
  /** Oldest first: the first row is the original, the rest are the extra copies. */
  orders: {
    id: string
    orderCode: string | null
    qty: number | null
    status: string
    createdAt: string | null
    agent: string | null
  }[]
  /** Why this group is being shown now. */
  reason: 'created_today' | 'due_tomorrow' | 'both'
}

export function tomorrowInMauritius(today: string = todayInMauritius()): string {
  const d = new Date(`${today}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

type Row = ExistingOrder & { created_at: string | null; created_by: string | null; entry_date: string | null }

export async function getUrgentDuplicates(): Promise<DuplicateGroup[]> {
  const db = createAdminClient()
  const today = todayInMauritius()
  const tomorrow = tomorrowInMauritius(today)

  // Anything live that was either entered today or is due tomorrow. The grouping
  // below decides what is actually a duplicate; this only narrows the window.
  const { data } = await db
    .from('deliveries')
    .select('id, contact_1, products, delivery_date, status, cancelled_at, qty, order_code, customer_name, created_at, created_by, entry_date')
    .in('status', [...LIVE_ORDER_STATUSES])
    .is('cancelled_at', null)
    .or(`entry_date.eq.${today},delivery_date.eq.${tomorrow}`)
    .limit(2000)

  const rows = (data || []) as Row[]
  const groups = new Map<string, Row[]>()
  for (const r of rows) {
    const phone = orderPhone(r.contact_1)
    const product = orderProduct(r.products)
    const day = orderDay(r.delivery_date)
    if (!phone || !product || !day) continue
    const key = `${phone}|${product}|${day}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }

  const names = await agentNames(db, rows)

  return [...groups.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([key, list]) => {
      const ordered = [...list].sort((a, b) => Date.parse(a.created_at || '') - Date.parse(b.created_at || ''))
      const createdToday = ordered.some((r) => r.entry_date === today)
      const dueTomorrow = orderDay(ordered[0].delivery_date) === tomorrow
      return {
        key,
        customerName: ordered[0].customer_name ?? null,
        phone: orderPhone(ordered[0].contact_1),
        products: ordered[0].products ?? '',
        deliveryDate: orderDay(ordered[0].delivery_date),
        orders: ordered.map((r) => ({
          id: r.id,
          orderCode: r.order_code ?? null,
          qty: r.qty ?? null,
          status: String(r.status || ''),
          createdAt: r.created_at ?? null,
          agent: r.created_by ? names.get(r.created_by) ?? null : null,
        })),
        reason: createdToday && dueTomorrow ? 'both' : dueTomorrow ? 'due_tomorrow' : 'created_today',
      } satisfies DuplicateGroup
    })
    .sort((a, b) => a.deliveryDate.localeCompare(b.deliveryDate) || (a.customerName ?? '').localeCompare(b.customerName ?? ''))
}

/** Who raised each row, so a duplicate made by two different people is visible as such. */
async function agentNames(db: ReturnType<typeof createAdminClient>, rows: Row[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.map((r) => r.created_by).filter((v): v is string => Boolean(v)))]
  if (!ids.length) return new Map()
  const { data } = await db.from('profiles').select('id, name, email').in('id', ids)
  const map = new Map<string, string>()
  for (const p of (data || []) as { id: string; name: string | null; email: string | null }[]) {
    map.set(p.id, p.name?.trim() || p.email || 'Someone')
  }
  return map
}
