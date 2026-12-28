import type { SupabaseClient } from '@supabase/supabase-js'
import { amendmentCommitment } from '@/lib/rider-sheet-changes'

// The same rider-sheet test as the write route, scoped to one order from
// the customer's open rows. Never expose other orders or rider details.
export async function quantityDispatch(db: SupabaseClient, phone: string, id: string) {
  const { data: open, error } = await db.rpc('get_client_open_orders', { p_phone: phone })
  if (error || !Array.isArray(open) || !open.some(row => row.id === id)) return 'unknown'
  const { data: row, error: readError } = await db.from('deliveries')
    .select('id, status, active_date, rider_id, stock_out, picked_up_at')
    .eq('id', id).maybeSingle()
  if (readError || !row || !['pending', 'assigned'].includes(row.status)) return 'unknown'
  if (row.stock_out || row.picked_up_at) return 'dispatch'
  const where = await amendmentCommitment(db, [row])
  return where === 'uncommitted' ? 'open' : where ? 'dispatch' : 'unknown'
}
