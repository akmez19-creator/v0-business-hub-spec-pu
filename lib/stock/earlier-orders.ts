import type { SupabaseClient } from '@supabase/supabase-js'
import { SYSTEM_LIVE_FROM } from '../business-date'
import { fetchAll } from '../supabase/fetch-all'

export type EarlierOrder = {
  id: string
  contractor_id: string
  order_code: string | null
  active_date: string
  rider_id: string | null
  sales_type: string | null
  stock_out: boolean | null
  stock_out_at: string | null
  picked_up_at: string | null
  replacement_from_van: boolean | null
  reschedule_stock_mode: string | null
  van_qty: number | null
  van_confirmed_by: string | null
  van_confirmed_at: string | null
}

export type EarlierCheck = Pick<EarlierOrder, 'id' | 'contractor_id' | 'order_code' | 'active_date' | 'sales_type'> & {
  kind: 'result' | 'unassigned' | 'stock'
}

// Regional routing can stamp contractor_id and assigned_at before there is
// a rider. Losing a rider link after printing or pickup is a different case.
function stockEvidence(row: EarlierOrder) {
  return !!(row.stock_out || row.stock_out_at || row.picked_up_at || row.replacement_from_van ||
    row.reschedule_stock_mode === 'from_van' || Number(row.van_qty) > 0 || row.van_confirmed_by || row.van_confirmed_at)
}

export function classifyEarlierOrders(rows: EarlierOrder[], evidence: Set<string> | null): EarlierCheck[] {
  return rows.map(row => ({
    id: row.id, contractor_id: row.contractor_id, order_code: row.order_code, active_date: row.active_date, sales_type: row.sales_type,
    kind: row.rider_id ? 'result' : stockEvidence(row) || !evidence || evidence.has(row.id) ? 'stock' : 'unassigned',
  }))
}

export function earlierCheckCounts(checks: EarlierCheck[]) {
  const counts: Record<string, number> = {}
  for (const row of checks) {
    if (row.kind !== 'unassigned') counts[row.contractor_id] = (counts[row.contractor_id] ?? 0) + 1
  }
  return counts
}

export function latestRoundDate(closed: string | null, checks: EarlierCheck[], fallback: string) {
  let day = closed
  for (const row of checks) {
    if (row.kind !== 'unassigned' && (!day || row.active_date > day)) day = row.active_date
  }
  return day ?? fallback
}

// Check every issue of the sheet on the actual day, even if the old rider
// link was removed. Never send other riders' sheets to the browser.
async function handoverEvidence(db: SupabaseClient, rows: EarlierOrder[]) {
  const candidates = rows.filter(r => !r.rider_id && !stockEvidence(r))
  const days = [...new Set(candidates.map(r => r.active_date))]
  const dates = new Map(candidates.map(r => [r.id, r.active_date]))
  const evidence = new Set<string>()
  for (let i = 0; i < days.length; i += 10) {
    const batch = days.slice(i, i + 10)
    const sheets = await fetchAll((from, to) => db.from('rider_sheet_issues').select('sheet_date, orders')
      .in('sheet_date', batch).order('id').range(from, to), 100)
    for (const sheet of sheets) {
      if (!Array.isArray(sheet.orders)) throw new Error('Could not verify a rider sheet')
      for (const row of sheet.orders) if (row?.id && dates.get(row.id) === sheet.sheet_date) evidence.add(row.id)
    }
  }
  for (let i = 0; i < candidates.length; i += 100) {
    const ids = candidates.slice(i, i + 100).map(r => r.id)
    const attempts = await fetchAll((from, to) => db.from('delivery_attempts').select('delivery_id, attempt_date')
      .in('delivery_id', ids).not('rider_id', 'is', null).order('delivery_id').order('attempt_no').range(from, to))
    for (const attempt of attempts) if (dates.get(attempt.delivery_id) === attempt.attempt_date) evidence.add(attempt.delivery_id)
  }
  return evidence
}

export async function loadEarlierOrders(db: SupabaseClient, before: string, contractors: string[]): Promise<EarlierCheck[]> {
  if (!contractors.length) return []
  const rows = await fetchAll<EarlierOrder>((from, to) => db.from('deliveries')
    .select('id, contractor_id, order_code, active_date, rider_id, sales_type, stock_out, stock_out_at, picked_up_at, replacement_from_van, reschedule_stock_mode, van_qty, van_confirmed_by, van_confirmed_at')
    .in('contractor_id', contractors).in('status', ['pending', 'assigned']).gte('active_date', SYSTEM_LIVE_FROM)
    .lt('active_date', before).order('active_date', { ascending: false }).order('id').range(from, to))
  // If history is unavailable, keep the warning. A failed orders query
  // above must also never become an all-clear.
  return classifyEarlierOrders(rows, await handoverEvidence(db, rows).catch(() => null))
}

export async function loadClosingRound(db: SupabaseClient, contractor: string, before: string, fallback: string, includeNwd: boolean) {
  // Keep historical outcomes, even if the link has since been removed.
  const [{ data, error }, checks] = await Promise.all([
    db.from('deliveries').select('active_date').eq('contractor_id', contractor)
      .in('status', includeNwd ? ['delivered', 'cms', 'nwd'] : ['delivered', 'cms'])
      .lt('active_date', before).order('active_date', { ascending: false }).limit(1),
    loadEarlierOrders(db, before, [contractor]),
  ])
  if (error) throw new Error('Could not check the last delivery round')
  return { day: latestRoundDate(data?.[0]?.active_date ?? null, checks, fallback), checks }
}
