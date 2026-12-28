import type { Amendment } from '@/lib/inbox/order-amendment'

// Keep a promise blocked even if the quantity box is cleared. A neutral
// reply can still be sent without touching the order.
export function quantityReview(change: Amendment | undefined, state: string | undefined, loading: boolean, selected?: boolean) {
  if (!change) return { warning: null, block: null }
  if (state === 'different_customer') {
    const warning = 'The open order is under another name. Check the recipient before confirming a new quantity.'
    return {warning, block: change.confirmed ? warning : null}
  }
  if (!loading && state === 'open') {
    const block = change.confirmed && selected === false
      ? 'This reply confirms a different quantity. Select the quantity change or edit the reply.' : null
    return { warning: null, block }
  }
  const warning = loading ? 'Checking the rider’s sheet…'
    : state === 'dispatch' ? 'This order is on a rider sheet or has been handed over. Ask Dispatch before confirming a new quantity.'
    : 'The order’s dispatch status could not be verified. Check with Dispatch before confirming a new quantity.'
  return { warning, block: change.confirmed ? warning : null }
}
