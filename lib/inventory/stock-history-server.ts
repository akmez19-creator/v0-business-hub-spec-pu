import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAll } from '../supabase/fetch-all'
import { approvalHistory } from './count-history'

export async function readApprovals(db: SupabaseClient) {
  const rows = await fetchAll<Parameters<typeof approvalHistory>[0][number]>((a,b) => db.from('stock_count_items')
    .select('id,product_id,system_qty,counted_qty,is_baseline,stock_counts!inner(count_date,reviewed_at,status)')
    .eq('stock_counts.status','approved').order('id').range(a,b))
  return approvalHistory(rows)
}
