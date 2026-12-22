import type { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/extension/route'
import { creationSetQuantity } from './creation-set-quantity'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => db }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db }))
vi.mock('@/lib/allocation/resolve', () => ({ resolveRegionAllocation: async () => ({}) }))
vi.mock('@/lib/whatsapp/draft-context', () => ({ loadWhatsAppDraftContext: vi.fn() }))
vi.mock('@/lib/whatsapp/number-scope', () => ({ WhatsAppScopeError: class extends Error {} }))

const tray = { id: 'tray', name: 'Ice Tray Mold', price: 0, bundle_prices: { 3: '475.00' } }
const line = { name: tray.name, quantity: 2, amount: 475, salesType: 'sale' }
const saved: Record<string, unknown>[] = []
const db = {
  auth: { getUser: async () => ({ data: { user: { id: 'agent' } } }) },
  from(table: string) {
    return {
      data: table === 'products' ? [tray] : [],
      select() { return this }, in() { return this }, eq() { return this }, or() { return this }, not() { return this },
      gte() { return this }, limit() { return this }, is() { return this },
      single: async () => ({ data: table === 'profiles' ? { role: 'marketing_agent' } : {} }),
      insert(rows: Record<string, unknown>[]) {
        expect(table).toBe('deliveries')
        saved.push(...rows)
        return this
      },
    }
  },
}

const post = (changes: object) => POST({
  headers: new Headers(),
  json: async () => ({ customerName: 'Client', contact1: '50000000', region: 'Ebene', deliveryDate: '2099-01-05',
    products: tray.name, amount: 475, qty: 2, ...changes }),
} as NextRequest)

describe('whole packs at order creation', () => {
  beforeEach(() => { saved.length = 0 })

  it('stops the two-set entry at a single-set price before saving anything', async () => {
    const response = await post({})
    expect(response.status).toBe(409)
    expect((await response.json()).error).toContain('sets of 3 at Rs 475')
    expect(saved).toEqual([])
  })

  it.each([[1, 475, 1], [3, 475, 1], [2, 950, 2], [6, 950, 2], [3, 1425, 3]])(
    'accepts quantity %i for Rs %i as %i paid sets without changing the charge', async (qty, amount, sets) => {
      expect((await post({ qty, amount })).status).toBe(200)
      expect(saved).toMatchObject([{ qty: sets, amount, product_id: tray.id }])
    })

  it('checks every Chrome basket line and rejects the entire basket on a mismatch', async () => {
    const ordinary = { name: 'Lamp', qty: 2, amount: 1500 }
    const pack = { name: tray.name + ' - 2 x Set of 3', productId: tray.id, qty: 6, amount: 950 }
    expect((await post({ productLines: [ordinary, { ...pack, amount: 475 }] })).status).toBe(409)
    expect(saved).toEqual([])
    expect((await post({ productLines: [ordinary, pack] })).status).toBe(200)
    expect(saved).toMatchObject([{ qty: 2, amount: 1500 }, { qty: 2, amount: 950 }])
  })

  it('handles large packs and exact cents without treating pieces as paid sets', () => {
    const product = { ...tray, bundle_prices: { 200: '10.10' } }
    expect(creationSetQuantity(product, { ...line, quantity: '600', amount: 30.3 })).toEqual({ qty: 3 })
    expect(creationSetQuantity(product, { ...line, quantity: 50, amount: 10.1 })).toMatchObject({ error: expect.stringContaining('Ask Dispatch') })
    for (const changes of [{ quantity: 1.2 }, { quantity: 0 }, { quantity: 3, amount: 475.01 },
      { name: tray.name + ' - 2 x Set of 3', quantity: 3 }, { name: tray.name + ' - Set of 4', quantity: 3 }]) {
      expect(creationSetQuantity(tray, { ...line, ...changes })).toHaveProperty('error')
    }
  })

  it('leaves ordinary sales, variants, promos, B1G1, mixed tiers and non-sales on their existing paths', () => {
    for (const item of [undefined, { ...tray, price: 475 }, { ...tray, has_variants: true }, { ...tray, is_b1g1: true },
      { ...tray, promo_price: 300 }, { ...tray, bundle_prices: { 3: 475, 6: 800 } }]) {
      expect(creationSetQuantity(item, line)).toBeNull()
    }
    for (const salesType of ['exchange', 'trade_in', 'refund', 'drop_off']) {
      expect(creationSetQuantity(tray, { ...line, salesType })).toBeNull()
    }
  })
})
