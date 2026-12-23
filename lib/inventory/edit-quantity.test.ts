import { describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import {
  importProductFields, importQuantity, parseVariantLabel, protectQuantity, quantityPatch, variantKey,
} from './edit-quantity'

class ConditionalUpdate {
  filters: [string, string, string | number | null][] = []
  is(column: string, value: null) { this.filters.push(['is', column, value]); return this }
  eq(column: string, value: number | string) { this.filters.push(['eq', column, value]); return this }
  matches(row: Record<string, string | number | null>) {
    return this.filters.every(([operator, column, value]) => operator === 'is' ? row[column] === null : value != null && row[column] === value)
  }
}

describe('Inventory quantity edits', () => {
  it('omits unchanged, blank and hidden stock without blocking a metadata save after a recount', () => {
    for (const input of ['12', '012', '', '  ', null, undefined]) {
      const patch = quantityPatch(12, input)
      expect(patch).toEqual({})
      const query = protectQuantity(new ConditionalUpdate(), { quantity: 12, last_counted_at: 'prior' }, patch)
      expect(query.filters).toEqual([])
    }
    expect(quantityPatch(null, '')).toEqual({})
    expect(quantityPatch(0, '0')).toEqual({})
    expect(quantityPatch(-2, '-2')).toEqual({}) // legacy book figures do not block unrelated edits
  })

  it('accepts an intentional zero but rejects truncation, negative stock, non-numbers and overflow', () => {
    expect(quantityPatch(12, '0')).toEqual({ quantity: 0 })
    expect(quantityPatch(null, 0)).toEqual({ quantity: 0 })
    expect(quantityPatch(0, ' 2147483647 ')).toEqual({ quantity: 2147483647 })
    for (const input of ['2 boxes', '2.5', '3,5', -1, '1e4', Infinity, NaN, '2147483648']) {
      expect(() => quantityPatch(null, input)).toThrow('whole stock quantity')
    }
  })

  it('does a compare-and-set on both values, catching a same-quantity approval and a manual edit', () => {
    const before = { quantity: 11, last_counted_at: '2026-12-23T01:22:33.000001Z' }
    const query = protectQuantity(new ConditionalUpdate(), before, { quantity: 0 })
    expect(query.matches(before)).toBe(true)
    expect(query.matches({ ...before, quantity: 12 })).toBe(false)
    expect(query.matches({ ...before, last_counted_at: '2026-12-23T01:22:33.000002Z' })).toBe(false)
    expect(query.matches({ ...before, last_counted_at: null })).toBe(false)
  })

  it('uses IS NULL for either nullable original value and recognizes a new approval at zero', () => {
    const query = protectQuantity(new ConditionalUpdate(), { quantity: null, last_counted_at: null }, { quantity: 12 })
    expect(query.filters).toEqual([['is', 'quantity', null], ['is', 'last_counted_at', null]])
    expect(query.matches({ quantity: null, last_counted_at: null })).toBe(true)
    expect(query.matches({ quantity: 0, last_counted_at: null })).toBe(false)
    const zero = protectQuantity(new ConditionalUpdate(), { quantity: 0 }, { quantity: 3 })
    expect(zero.filters).toEqual([['eq', 'quantity', 0], ['is', 'last_counted_at', null]])
    expect(zero.matches({ quantity: 0, last_counted_at: 'today' })).toBe(false)
  })

  it('only guards stock on a variant row, which has no approval timestamp', () => {
    const query = protectQuantity(new ConditionalUpdate(), { quantity: 4 }, { quantity: 0 }, 'variant')
    expect(query.filters).toEqual([['eq', 'quantity', 4]])
    expect(query.matches({ quantity: 3 })).toBe(false)
    expect(query.matches({ quantity: 4 })).toBe(true)
  })
})

describe('Inventory Excel imports', () => {
  it('preserves existing stock by default and distinguishes a blank cell from an explicit zero', () => {
    const before = { quantity: 5, last_counted_at: null }
    expect(importQuantity(before, 0, false)).toEqual({ patch: {}, skipped: true })
    expect(importQuantity(before, 0, true)).toEqual({ patch: { quantity: 0 }, skipped: false })
    expect(importQuantity(before, undefined, true)).toEqual({ patch: {}, skipped: false })
    expect(importQuantity(before, 5, true)).toEqual({ patch: {}, skipped: false })
  })

  it('keeps approved totals even with opt-in, including approved zero and older imports', () => {
    const before = { quantity: 0, last_counted_at: '2026-12-23' }
    expect(importQuantity(before, 60, true)).toEqual({ patch: {}, skipped: true })
    expect(importQuantity({ ...before, quantity: 60 }, 0, true)).toEqual({ patch: {}, skipped: true })
    expect(importQuantity(before, 0, true)).toEqual({ patch: {}, skipped: false })
  })

  it('does not clear price, bundles, active status, B1G1, images or variant settings in a quantity-only upload', () => {
    expect(importProductFields({}, {}, false, false)).toEqual({})
    expect(importProductFields({ category: 'Bags' }, {}, false, false)).toEqual({ category: 'Bags' })
    expect(importProductFields({ price: 0, is_b1g1: 'No' }, { 4: 799 }, false, true))
      .toEqual({ price: 0, is_b1g1: false, bundle_prices: { 4: 799 }, has_variants: true })
  })

  it('keeps exact model and attribute identity, including values containing a colon', () => {
    expect(parseVariantLabel(' Model : Red  V2 : 15 ').key).toBe(variantKey('model', 'red v2 : 15'))
    expect(parseVariantLabel('Size: L').key).not.toBe(variantKey('Model', 'L'))
    expect(parseVariantLabel('Size: L').key).not.toBe(variantKey('Size', 'XL'))
    for (const label of ['', 'Size', ': Red', 'Size:  ']) expect(() => parseVariantLabel(label)).toThrow('variant')
  })
})

it('puts the ID and both compare-and-set checks on the actual Supabase PATCH and surfaces a conflict', async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json([]))
  const client = createClient('https://offline.invalid', 'test', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: transport },
  })
  const before = { quantity: null, last_counted_at: '2026-12-23T01:02:03.000004+04:00' }
  const patch = quantityPatch(before.quantity, 0)
  const query = client.from('products').update(patch).eq('id', 'fan')
  const { data, error } = await protectQuantity(query, before, patch).select('id')
  expect(error).toBeNull()
  expect(data).toHaveLength(0)
  expect(transport).toHaveBeenCalledOnce()
  const [input, init] = transport.mock.calls[0]
  const search = new URL(String(input)).searchParams
  expect(init?.method).toBe('PATCH')
  expect(JSON.parse(String(init?.body))).toEqual({ quantity: 0 })
  expect(search.get('id')).toBe('eq.fan')
  expect(search.get('quantity')).toBe('is.null')
  expect(search.get('last_counted_at')).toBe('eq.' + before.last_counted_at)
})
