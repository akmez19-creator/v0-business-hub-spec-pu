import { expect, it } from 'vitest'
import { TEST_ACCOUNTS } from '../ads/purchase-tests'
import { countQueue } from './count-queue'
import { countIssues, stockCampaigns } from './count-sources'
import { splitLoad, type CountReferences } from './count-reference'

const day = '2026-12-23'
const now = Date.parse('2026-12-23T04:16:00+04:00')
const [mbm, dbm] = Object.keys(TEST_ACCOUNTS).map(id => 'act_' + id)
const accounts = [{ id: mbm }, { id: dbm }]
const active = { id: 'a', status: 'ACTIVE', accountId: mbm, name: 'Fan' }
const link = { campaign_id: 'a', product_id: 'fan' }
const saved = { last_refresh: new Date(now - 60000).toISOString(), accounts, campaigns: [active] }
const available = new Set(['fan','lamp','tray'])

it('reconciles four accounts with 113 configured-active rows to 67 trading products and zero missing product links', () => {
  const campaigns = Array.from({ length: 113 }, (_, i) => ({
    ...active, id: String(i), name: i === 66 ? 'MBM - Delivery Rider - 1' : 'Campaign',
    accountId: i < 67 ? mbm : i < 105 ? dbm : i < 110 ? 'act_old' : 'act_other',
  }))
  const links = campaigns.flatMap((row, i) => {
    if (i === 66 || (i >= 105 && i !== 105 && i !== 110)) return []
    const product = i < 66 ? i % 46 : i < 105 ? 46 + (i-67) % 21 : i
    return [{ campaign_id: row.id, product_id: String(product) }]
  })
  const result = stockCampaigns({ ...saved, accounts: [...accounts, { id: 'act_old', tvPartial: true }, { id: 'act_other' }], campaigns },
    links, new Set(links.map(l => l.product_id)), now)
  expect(result?.ids).toHaveLength(67)
  expect(result).toMatchObject({ partial: false, stale: false, unmapped: 0 })
  expect(result?.ids).not.toContain('105')
  expect(result?.ids).not.toContain('110')
})

it('checks actual dates, exact hiring label and active status without requiring spend or using account names', () => {
  const campaigns = [active, { ...active, id: 'b', accountId: dbm, start_time: '2026-12-23T04:16:00+0400' },
    { ...active, id: 'retired', status: 'PAUSED' }, { ...active, id: 'past', stop_time: saved.last_refresh },
    { ...active, id: 'ending', stop_time: new Date(now).toISOString() },
    { ...active, id: 'later', start_time: new Date(now+1).toISOString() },
    { ...active, id: 'job', name: 'MBM - Delivery Rider - 1' },
    { ...active, id: 'helmet', name: 'MBM - Delivery Rider Helmet - 1' },
    { ...active, id: 'other', accountId: 'act_old', name: 'MBM - Fan - 1' }]
  const result = stockCampaigns({ ...saved, campaigns }, [link, { campaign_id: 'b', product_id: 'tray' }], available, now)
  expect(result).toMatchObject({ ids: ['fan', 'tray'], unmapped: 1, stale: false, partial: false })
})

it('signals incomplete or old snapshots, never falling back to all accounts', () => {
  expect(stockCampaigns({ ...saved, accounts: [{ id: 'act_old' }] }, [link], available, now)).toBeNull()
  expect(stockCampaigns({ ...saved, accounts: [{ id: mbm }] }, [link], available, now)?.partial).toBe(true)
  expect(stockCampaigns({ ...saved, accounts: [{ id: mbm }, { id: dbm, tvPartial: true }] }, [link], available, now)?.partial).toBe(true)
  expect(stockCampaigns(saved,[link],available,now+900000)?.stale).toBe(true)
  expect(stockCampaigns({ ...saved, campaigns: [{ ...active, stop_time: 'invalid' }] }, [link], available, now))
    .toMatchObject({ ids: [], partial: true })
})

const products = ['fan','lamp','tray','plan','van','short','other'].map(id => ({ id, name: id, last_counted_at: null }))
const handover = { products: 'fan', product_id: 'fan', qty: 3, van_qty: 1, stock_out: true, status: 'assigned',
  delivery_date: day, stock_out_at: '2026-12-22T18:20:00Z', reschedule_at: null, order_confirmation_calls: null }

it('uses recorded issues even after results, excludes unissued, stale, van-only and zero stock, and reports conflicting IDs', () => {
  const result = countIssues([
    handover, { ...handover, status: 'cms' }, { ...handover, status: 'nwd' }, { ...handover, status: 'picked_up' },
    { ...handover, status: 'delivered' }, { ...handover, no_stock: true }, { ...handover, stock_out: false },
    { ...handover, qty: 0, van_qty: 0 }, { ...handover, sales_type: 'refund' },
    { ...handover, van_qty: 3 }, { ...handover, replacement_from_van: true, van_qty: 0 },
    { ...handover, reschedule_stock_mode: 'from_van' },
    { ...handover, delivery_date: '2026-12-22', rescheduled_to: day, reschedule_at: '2026-12-22T19:00:00Z' },
    { ...handover, product_id: 'lamp' },
  ], products, day)
  expect(result).toEqual({ issued: { fan: 10 }, unmatchedIssues: 1 })
  expect(splitLoad([{ product: 'fan', label: 'fan', rider: 'R', riderId: 'r', qty: 3, vanQty: 1,
    noStock: false, issued: true, issuedWithoutCall: true }], products).load.fan.priorIssue).toBe(2)
})

it('lists both first, then issued only, then advertised only, once per product, while retaining the full round', () => {
  const line = { planned: 3, issued: 0, carried: 0, stillToIssue: 3, priorIssue: 0, notLoaded: 0 }
  const refs: CountReferences = { today: day, day, next: day, history: {}, unresolved: 0, unmatchedIssues: 0,
    load: { plan: line, van: { ...line, carried: 3, stillToIssue: 0 }, short: { ...line, planned: 0, notLoaded: 3 },
      fan: { ...line, issued: 3, stillToIssue: 0 } },
    issued: { fan: 3, lamp: 10 }, campaigns: { ids: ['tray','fan','fan'], asOf: saved.last_refresh, partial: false, stale: false, unmapped: 0 } }
  const ids = (filter: Parameters<typeof countQueue>[2]) => countQueue(refs,products,filter).queue.map(p => p.id)
  expect(ids('priority')).toEqual(['fan','lamp','tray'])
  expect(ids('ads')).toEqual(['fan','tray'])
  expect(ids('round')).toEqual(['fan','plan','van','short'])
  refs.issued = {}
  expect(ids('priority')).toEqual(['fan','tray'])
  refs.campaigns = null
  expect(ids('priority')).toEqual([])
  refs.issued = { lamp: 5 }
  expect(ids('priority')).toEqual(['lamp'])
})
