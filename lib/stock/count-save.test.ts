import { beforeEach, expect, it, vi } from 'vitest'
import { saveCountItem, getOrCreateDraftCount } from '../stock-count-actions'

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => db,
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'agent' } } }) } }),
}))

const item = { countId: 's', productId: 'p', countedQty: 12 }
const addTo = { id: 'line', countedQty: 8 }
let status: string, role: string, saved: Record<string,unknown>, filters: Record<string,unknown>, present: boolean
beforeEach(() => {
  role = 'storekeeper'; status = 'draft'; saved = {}; filters = {}; present = true
  db.from.mockReset().mockImplementation((table: string) => ({
    select() { return this }, order() { return this }, limit() { return this },
    eq(k:string,v:unknown) { if (table === 'stock_count_items') filters[k] = v; return this },
    update(o:object) { saved = { mode:'add',...o }; return this },
    insert(o:object) { saved = { mode:'create',...o }; return this },
    upsert(o:object) { saved = { mode:'replace',...o }; return this },
    maybeSingle: async () => ({ data: present && table==='stock_count_items' ? { id:'line', ...saved } : null }),
    single: async () => ({data: table==='profiles' ? {role,id:'agent'} : table==='stock_counts'
      ? {id:'s',counted_by:'agent',status} : {id:'p',quantity:0,last_counted_at:null} }),
  }))
})

it('applies the Mauritius calendar day to a new session after midnight', async () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-12-22T20:10:00Z'))
    await getOrCreateDraftCount()
    expect(saved).toMatchObject({ count_date:'2026-12-23', mode:'create', status:'draft' })
  } finally { vi.useRealTimers() }
})

it('returns the saved row and accepts a real zero without editing the catalogue', async () => {
  expect(await saveCountItem({...item,countedQty:0})).toMatchObject({ok:true,data:{id:'line',counted_qty:0,is_baseline:true}})
  expect(saved.mode).toBe('replace')
  expect(db.rpc).not.toHaveBeenCalled()
})
it('requires the same draft line and previous total to add a second shelf', async () => {
  const result=await saveCountItem({...item,addTo})
  expect(result).toMatchObject({ok:true,data:{counted_qty:12}})
  expect(filters).toEqual({id:'line',count_id:'s',product_id:'p',counted_qty:8})
  expect(saved.mode).toBe('add')
  present=false
  expect(await saveCountItem({...item,addTo})).toMatchObject({ok:false})
})
it('rejects another role, submitted counts, invalid amounts and a non-increasing addition', async () => {
  role='rider'
  expect((await saveCountItem(item)).ok).toBe(false)
  role='storekeeper'; status='submitted'
  expect((await saveCountItem(item)).ok).toBe(false)
  status='draft'
  for (const countedQty of [-1,0.5,Number.NaN,1000001]) expect((await saveCountItem({...item,countedQty})).ok).toBe(false)
  expect((await saveCountItem({...item,addTo,countedQty:8})).ok).toBe(false)
  expect(saved).toEqual({})
})
