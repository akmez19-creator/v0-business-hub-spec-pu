import { beforeEach, expect, it, vi } from 'vitest'
import { confirmCaptureMatch, createCapture, getOrCreateDraftCount, saveCountItem } from '../stock-count-actions'

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => db,
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'agent' } } }) } }),
}))

const item = { countId: 's', productId: 'p', countedQty: 12 }
const addTo = { id: 'line', countedQty: 8 }
const photo = { countId: 's', photoUrl: 'photo', countedQty: 0 }
const match = { captureId: 'capture', productId: 'p' }
type Row = Record<string, unknown>
let status: string, role: string, saved: Row, filters: Row, line: Row | null
let product: { id: string; quantity: number; last_counted_at: string | null }
const writes: string[] = []

beforeEach(() => {
  role = 'storekeeper'
  status = 'draft'
  saved = {}
  filters = {}
  line = null
  product = { id: 'p', quantity: 0, last_counted_at: null }
  writes.length = 0
  db.from.mockReset().mockImplementation((table: string) => {
    let op = ''
    const where: Row = {}
    return {
      select() { return this }, order() { return this }, limit() { return this },
      eq(k: string, v: unknown) { where[k] = v; return this },
      update(o: Row) { writes.push(table); op = 'update'; saved = o; return this },
      insert(o: Row) { writes.push(table); op = 'insert'; saved = o; return this },
      maybeSingle: async () => {
        if (table !== 'stock_count_items') return { data: null }
        filters = where
        // Simulate the unique key and a conditional write returning no rows
        // when another tab has changed, removed or recreated this line.
        if (op === 'insert' && line) return { data: null, error: { code: '23505' } }
        if (op === 'update' && (!line || Object.entries(where).some(([k,v]) => line?.[k] !== v))) return { data: null }
        line = { id: 'line', ...line, ...saved }
        return { data: { ...line } }
      },
      single: async () => ({ data: table === 'profiles' ? { role, id: 'agent' }
        : table === 'stock_counts' ? { id: 's', counted_by: 'agent', status }
        : table === 'stock_count_captures' ? { id: 'capture', count_id: 's', counted_qty: 3, shelf_code: 'B2', status: 'suggested' }
        : product }),
    }
  })
})

it('applies the Mauritius calendar day to a new session after midnight', async () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-12-22T20:10:00Z'))
    await getOrCreateDraftCount()
    expect(saved).toMatchObject({ count_date: '2026-12-23', status: 'draft' })
  } finally { vi.useRealTimers() }
})

it('accepts a real zero and distinguishes a first count from a verified zero', async () => {
  expect(await saveCountItem({ ...item, countedQty: 0 })).toMatchObject({ ok: true, data: { counted_qty: 0, is_baseline: true } })
  line = null
  product.last_counted_at = '2026-12-20T10:30:00Z'
  expect(await saveCountItem({ ...item, countedQty: 0 })).toMatchObject({ ok: true, data: { counted_qty: 0, is_baseline: false } })
  expect(writes).toEqual(['stock_count_items', 'stock_count_items'])
  expect(db.rpc).not.toHaveBeenCalled()
})

it('refuses a second first entry, even when the count already saved is zero', async () => {
  await saveCountItem({ ...item, countedQty: 0 })
  expect(await saveCountItem(item)).toMatchObject({ ok: false, error: expect.stringContaining('already counted') })
  expect(line).toMatchObject({ counted_qty: 0 })
})

it('adds once and requires a fresh total after a competing addition', async () => {
  await saveCountItem({ ...item, countedQty: 8 })
  const result = await saveCountItem({ ...item, addTo })
  expect(result).toMatchObject({ ok: true, data: { counted_qty: 12 } })
  expect(filters).toEqual({ id: 'line', count_id: 's', product_id: 'p', counted_qty: 8 })
  expect(saved).toEqual({ counted_qty: 12 })
  expect((await saveCountItem({ ...item, addTo, countedQty: 14 })).ok).toBe(false)
  expect(line).toMatchObject({ counted_qty: 12 })
})

it('replaces with zero only against the observed line, preserving original comparisons and notes', async () => {
  product.quantity = 5
  await saveCountItem({ ...item, countedQty: 8, notes: 'Counted from photo' })
  product.quantity = 0
  const result = await saveCountItem({ ...item, countedQty: 0, replace: addTo })
  expect(result).toMatchObject({ ok: true, data: { counted_qty: 0, system_qty: 5, is_baseline: false, notes: 'Counted from photo' } })
  expect(filters).toEqual({ id: 'line', count_id: 's', product_id: 'p', counted_qty: 8 })
  expect(saved).toEqual({ counted_qty: 0 })
  expect((await saveCountItem({ ...item, replace: addTo })).ok).toBe(false)
  expect(line).toMatchObject({ counted_qty: 0 })
})

it.each(['addTo', 'replace'])('cannot recreate a deleted line or edit a new line with the old ID via %s', async mode => {
  expect((await saveCountItem({ ...item, [mode]: addTo })).ok).toBe(false)
  expect(line).toBeNull()
  await saveCountItem({ ...item, countedQty: 8 })
  expect((await saveCountItem({ ...item, [mode]: { ...addTo, id: 'removed' } })).ok).toBe(false)
  expect(line).toMatchObject({ counted_qty: 8 })
})

it.each(['draft', 'submitted'])('keeps a conflicting photo unresolved and leaves existing counts and shelves intact (%s)', async state => {
  await saveCountItem({ ...item, countedQty: 8 })
  status = state
  if (state === 'submitted') role = 'admin'
  expect(await confirmCaptureMatch(match)).toMatchObject({ ok: false, error: expect.stringMatching(/already counted.*photo remains saved/i) })
  expect(line).toMatchObject({ counted_qty: 8 })
  expect(writes).toEqual(['stock_count_items', 'stock_count_items'])
})

it('still allows a matched photo to insert a new line', async () => {
  expect(await confirmCaptureMatch(match)).toMatchObject({ ok: true })
  expect(line).toMatchObject({ counted_qty: 3, notes: 'Counted from photo' })
  expect(writes.at(-1)).toBe('stock_count_captures')
})

it('a blank photo quantity never becomes zero, while a recorded zero is saved', async () => {
  for (const value of [null, '', '0', false, -1, 1.25, 1_000_001]) {
    expect((await createCapture({ ...photo, countedQty: value as number })).ok).toBe(false)
  }
  expect(writes).toEqual([])
  expect((await createCapture(photo)).ok).toBe(true)
  expect(saved).toMatchObject({ counted_qty: 0 })
})

it('rejects another role, submitted counts, invalid amounts and conflicting edit modes', async () => {
  role = 'rider'
  expect((await saveCountItem(item)).ok).toBe(false)
  role = 'storekeeper'
  status = 'submitted'
  expect((await saveCountItem(item)).ok).toBe(false)
  role = 'admin'
  expect((await saveCountItem({ ...item, allowSubmitted: true, replace: addTo })).ok).toBe(false)
  status = 'draft'
  for (const countedQty of [-1, 0.5, Number.NaN, 1000001]) expect((await saveCountItem({ ...item, countedQty })).ok).toBe(false)
  expect((await saveCountItem({ ...item, addTo, countedQty: 8 })).ok).toBe(false)
  expect((await saveCountItem({ ...item, addTo, replace: addTo })).ok).toBe(false)
  expect(writes).toEqual([])
})
