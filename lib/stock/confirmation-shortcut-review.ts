import type { SupabaseClient } from '@supabase/supabase-js'
import { loadDispatchReview } from './dispatch-review'

const READ_SIZE = 120
const MAX_CODES = 12

/** Check only the selected shortcuts. Keep the original call and order untouched
 * so staff can resolve a shared chat or a new agreement on a real call. */
export async function checkConfirmationShortcuts(db: SupabaseClient, ids: readonly string[], mode: 'batch' | 'single') {
  const selected = [...new Set(ids.map(id => id.toLowerCase()))]
  const unavailable = new Set<string>()
  const codes = new Map<string, string>()
  const orders: Parameters<typeof loadDispatchReview>[1] = []
  for (let i = 0; i < selected.length; i += READ_SIZE) {
    const batch = selected.slice(i, i + READ_SIZE)
    try {
      const { data, error } = await db.from('deliveries')
        .select('id, order_code, status, sales_type, created_at, qty, list_product, products, amount, product_id').in('id', batch)
      if (error || !data) throw new Error('Could not read orders')
      for (const row of data) {
        // The RPC still owns revision checks and skips orders no longer open.
        if (!['pending', 'assigned'].includes(row.status) || row.sales_type === 'refund') continue
        if (row.order_code) codes.set(row.id, row.order_code)
        // No phone matching or message contents are needed by the caller.
        orders.push({ ...row, contact_1: null, wrongNumberAt: null })
      }
    } catch {
      for (const id of batch) unavailable.add(id)
    }
  }

  // A later bulk “already called” mark does not resolve a customer's request.
  // Only a full confirmation can proceed without using this shortcut.
  const { flags } = await loadDispatchReview(db, orders, unavailable)
  const conflicts = selected.filter(id => flags.get(id) === 'cancellation')
  const quantity = selected.filter(id => flags.get(id) === 'quantity' || flags.get(id) === 'pack')
  const unchecked = selected.filter(id => unavailable.has(id) && !flags.has(id))
  const blockedIds = [...conflicts, ...quantity, ...unchecked]
  if (!blockedIds.length) return null

  const describe = (group: string[], limit: number) => {
    const shown = group.map(id => codes.get(id)).filter(Boolean).slice(0, limit)
    if (group.length === 1 && shown.length) return shown[0]
    const count = `${group.length} ${group.length === 1 ? 'order' : 'orders'}`
    return shown.length ? `${count} (${shown.join(', ')}${group.length > shown.length ? ', …' : ''})` : count
  }
  const error = [
    conflicts.length && `Possible cancellation in chat for ${describe(conflicts, MAX_CODES)}. Check the exact order with Lead Desk.`,
    quantity.length && `Check the revised quantity and price for ${describe(quantity, Math.max(0, MAX_CODES - conflicts.length))}.`,
    unchecked.length && `Could not check linked messages or packs for ${describe(unchecked, Math.max(0, MAX_CODES - conflicts.length - quantity.length))}. Try again or review each call.`,
    mode === 'single' ? 'Use the full confirmation call after checking with the client.'
      : blockedIds.length < selected.length ? 'Nothing was saved. Exclude these orders to confirm the rest.' : 'Nothing was saved.',
  ].filter(Boolean).join(' ')
  return { error, blockedIds }
}
