import { describe, expect, it } from 'vitest'
import { buildTvReport, tvDates, type Sale, type TvFeed, type Catalogue } from './tv2-report'

const at = '2026-12-22T06:34:00Z'
const now = new Date(at)
const today = '2026-12-22'
const yesterday = '2026-12-21'
const sale = (overrides: Partial<Sale> = {}): Sale => ({
  day: today, minute: 600, status: 'pending', client: 'opaque-phone-1', booked: 475, paid: 0,
  productId: 'set', product: 'Pack of 200', ad: '90071992547409930001', rider: 'A', area: 'Beau Bassin',
  ...overrides,
})
const catalogue: Catalogue = new Map([
  ['set', { name: 'Pack of 200', image: null }], ['addon', { name: 'Add-on', image: null }],
])
const links = new Map([['1', 'set'], ['2', 'addon']])
const feed: TvFeed = { asOf: at, source: 'cache', warning: null, campaigns: [
  { id: '1', account: 'A', name: 'A1', spendRs: 215.25, messages: 12, status: 'ACTIVE', adIds: ['90071992547409930001'] },
  { id: '2', account: 'B', name: 'A2', spendRs: 50.5, messages: 2, status: 'ACTIVE', adIds: ['90071992547409930002'] },
] }
const run = (sales: Sale[], period = 'today', data: TvFeed | null = feed) =>
  buildTvReport(tvDates(period, now)!, sales, catalogue, links, data, at)

describe('Mauritius date windows', () => {
  it('switches at local midnight even on a UTC server', () => {
    expect(tvDates('today', new Date('2026-12-21T19:59:59Z'))).toMatchObject({ since: yesterday, minute: 1439 })
    expect(tvDates('today', new Date('2026-12-21T20:00:00Z'))).toMatchObject({ since: today, minute: 0, prior: yesterday })
  })
  it('uses the same inclusive history for sales and ads and an equally long comparison', () => {
    expect(tvDates('last_7d',now)).toMatchObject({ since:'2026-12-16', until:today, days:7, prior:'2026-12-09' })
    expect(tvDates('this_month',now)).toMatchObject({ since:'2026-12-01', until:today, days:22, prior:'2026-11-09' })
    expect(tvDates(yesterday,now)).toMatchObject({ since:yesterday, until:yesterday, days:1, minute:1439 })
    expect(tvDates('this_month',new Date('2026-11-09T10:00Z'))).toMatchObject({ since:'2026-11-03', days:7, prior:null })
  })
  it.each(['2026-11-02', '2026-12-23', '2026-11-31', 'all', '', '12/22/26'])('rejects %s', period => {
    expect(tvDates(period, now)).toBeNull()
  })
})

describe('Sales TV figures', () => {
  it('counts a client once across items, accounts and sale lines without expanding set names', () => {
    const r = run([sale(), sale({ productId:'addon', booked:100, ad:'90071992547409930002' }), sale({ client:null, booked:0 })])
    expect(r.totals).toMatchObject({ clients:1, lines:3, booked:575 })
    expect(r.missingPhone).toBe(1)
    expect(r.products.map(p=>p.clients)).toEqual([1,1])
    expect(r.ads?.matched).toMatchObject({ clients:1, lines:3, booked:575 })
    expect(r.ads?.campaigns.map(c=>c.booked)).toEqual([475,100])
    expect(JSON.stringify(r)).not.toContain('opaque-phone-1')
    expect(JSON.stringify(r)).not.toContain('90071992547409930001')
  })
  it('keeps bookings, delivered value and recorded payments separate and counts follow-up by locality', () => {
    const r = run([sale({ status:'delivered', paid:225 }), sale({ status:'cms', rider:null }),
      sale({ status:'nwd' }), sale({ status:'cancelled', paid:120 }), sale({ day:'2026-12-20' })])
    expect(r.totals).toMatchObject({ lines:3, booked:1425, delivered:475, deliveredLines:1, paid:225, cms:1, nwd:1 })
    expect(r.areas).toMatchObject([{ name:'Beau Bassin', lines:2, clients:1 }])
    expect(r.riders).toHaveLength(2)
    expect(r.cancelled).toBe(1)
    expect(r.ads?.matched.lines).toBe(3)
  })
  it('attributes a cross-sale to its ad but assigns spend only to the linked product', () => {
    const r = run([sale({ productId:'addon', product:'Add-on' }), sale({ productId:null, product:' pack of 200 ', ad:null })])
    expect(r.products.find(p=>p.id==='addon')).toMatchObject({ booked:475, spend:50.5 })
    expect(r.products.find(p=>p.id==='set')).toMatchObject({ booked:475, spend:215.25 })
    expect(r.ads?.campaigns[0]).toMatchObject({ booked:475, product:'Pack of 200' })
    expect(r.ads?.spend).toBe(265.75)
  })
  it('keeps missing IDs, text tags, unknown and ambiguous IDs out of advertising revenue', () => {
    const campaigns = feed.campaigns.map(c=>({...c, adIds:[...c.adIds,'444444']}))
    const r = run([null,' Organic ', '000000', '444444'].map(ad=>sale({ad})), 'today', {...feed,campaigns})
    expect(r.ads).toMatchObject({ matched:{ lines:0, booked:0 }, missing:1, labelled:1, other:2 })
    expect(r.totals.booked).toBe(1900)
  })
  it('shows unavailable links separately from unlinked campaigns or unavailable products', () => {
    const report = (map: Map<string,string> | null) => buildTvReport(tvDates('today',now)!,[sale()],catalogue,map,feed,at)
    expect(report(null).products[0].spend).toBeNull()
    expect(report(null).ads?.campaigns[0].link).toBe('unknown')
    expect(report(new Map([['2','gone']])).ads?.campaigns.map(c=>c.link)).toEqual(['unlinked','unavailable'])
    expect(run([sale()],'today',null).ads).toBeNull()
  })
  it('compares to the same local minute but charts the full earlier day', () => {
    const r = run([sale(),sale({ day:yesterday, minute:634 }),sale({ day:yesterday, minute:635 })])
    expect(r.previous?.booked).toBe(475)
    expect(r.series[10]).toMatchObject({ current:475, previous:950 })
    expect(r.series[11].current).toBeNull()
    expect(r.series[23].previous).toBe(950)
  })
  it('does not invent an entry time or show a misleading partial-day percentage', () => {
    const r = run([sale({minute:null}),sale({day:yesterday,minute:null})])
    expect(r.totals.booked).toBe(475)
    expect(r.series[10].current).toBe(0)
    expect([r.noTime,r.previousNoTime]).toEqual([1,1])
    expect(r.previous).toBeNull()
    expect(run([sale({day:yesterday,minute:null}),sale({day:'2026-12-20',minute:null})],'yesterday').previous?.booked).toBe(475)
  })
  it('keeps cents exact and compares the final day of multi-day periods through the local minute', () => {
    const r = run([sale({booked:.1}),sale({booked:.2}),sale({day:'2026-12-09',minute:null}),
      sale({day:'2026-12-15',minute:636})], 'last_7d')
    expect(r.series).toHaveLength(7)
    expect(r.series[6]).toMatchObject({ current:.3, previous:950 })
    expect(r.previous?.booked).toBe(475)
  })
})
