import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { detectAmendments } from '@/lib/inbox/order-amendment'
import { quantityDispatch } from '@/lib/inbox/quantity-dispatch'
import { quantityReview } from './quantity-review'

function changedQuantity(text: string) {
  return detectAmendments({
    open: { deliveryDate: '2026-12-28', qty: 2, locality: 'Rose Hill', products: 'Humidifier' },
    next: { deliveryDate: '2026-12-28', qty: 1, region: 'Rose Hill', productName: 'Humidifier' },
    customerText: 'Make it 1 only\nI will not take 2',
    text,
  }).find(a => a.field === 'qty')
}
const promised = changedQuantity('I’ve updated your order to 1 x Humidifier.')
const db = (overrides = {}, orders: unknown = []) => {
  const row = { id: 'sale', status: 'assigned', active_date: '2026-12-28', rider_id: 'rider', stock_out: false, picked_up_at: null, ...overrides }
  return {
    rpc: vi.fn(async () => ({ data: [{ id: row.id }] })),
    from(name: string) {
      if (name === 'deliveries') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row }) }) }) }
      if (name !== 'rider_sheet_issues') throw new Error('Unexpected table')
      return { select: () => ({ eq: () => ({ eq: async () => ({ data: [{ orders }] }) }) }) }
    },
  } as unknown as SupabaseClient
}

describe('quantity promise for the existing order', () => {
  it('allows the usual same-day update before a rider sheet or handover', async () => {
    const state = await quantityDispatch(db({}, [{ id: 'another' }]), '50000000', 'sale')
    expect(state).toBe('open')
    expect(promised).toMatchObject({ from: '2', to: '1', confirmed: true })
    expect(quantityReview(promised, state, false)).toEqual({ warning: null, block: null })
    expect(quantityReview(promised, state, false, false).block).toContain('edit the reply')
    expect(quantityReview(promised, state, true).block).toContain('Checking')
  })
  it.each([
    [db({}, [{ id: 'sale' }]), 'dispatch'],
    [db({ stock_out: true }), 'dispatch'],
    [db({ picked_up_at: '2026-12-28T06:00:00Z' }), 'dispatch'],
    [db({ status: 'delivered' }), 'unknown'],
    [db({}, null), 'unknown'],
  ] as const)('blocks confirmation independently of the tick but still permits a neutral message · %#', async (client, expected) => {
    const state = await quantityDispatch(client, '50000000', 'sale')
    expect(state).toBe(expected)
    expect(quantityReview(promised, state, false).block).toContain('Dispatch')
    const neutral = changedQuantity('Let me check with Dispatch first.')
    expect(quantityReview(neutral, state, false)).toMatchObject({ warning: expect.any(String), block: null })
  })
  it('does not trust another order and waits for the check before confirmation', async () => {
    expect(await quantityDispatch(db(), '50000000', 'other')).toBe('unknown')
    expect(quantityReview(promised, undefined, true).block).toContain('Checking')
    expect(quantityReview(undefined, undefined, false).block).toBeNull()
  })
})

it('blocks a false promise of one unit on a shared number even without an amendable row', () => {
  const proposed = changedQuantity('Noted, your order is now for 1 x Humidifier.')
  expect(proposed?.confirmed).toBe(true)
  expect(quantityReview(proposed, 'different_customer', false).block).toContain('recipient')
})
