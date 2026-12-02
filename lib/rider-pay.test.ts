import { describe, expect, it } from 'vitest'
import { monthPay, STANDARD_RATE, summariseRiderPay, type PayOrder } from './rider-pay'

const contractors = [
  { id: 'c-jeff', name: 'Jeffrey', rate_per_delivery: 90, monthly_salary: 0 },
  { id: 'c-pat', name: 'Patrice', rate_per_delivery: '90', monthly_salary: '52775' },
  { id: 'c-tarik', name: 'Tarik', rate_per_delivery: 0, monthly_salary: 0 },
]
const riders = [
  { id: 'r-jeff', name: 'JEFFREY', contractor_id: 'c-jeff' },
  { id: 'r-pat', name: 'PATRICE', contractor_id: 'c-pat' },
  { id: 'r-tarik', name: 'TARIK', contractor_id: 'c-tarik' },
]
let n = 0
const order = (o: Partial<PayOrder> & { day?: string }): PayOrder => ({
  id: `o${++n}`, rider_id: 'r-jeff', contractor_id: 'c-jeff', customer_name: `Client ${n}`, contact_1: `5700${n}`, active_date: o.day ?? '2026-11-10', sales_type: 'sale', ...o,
})
const pay = (orders: PayOrder[], paidOut?: Record<string, number>, id = 'c-jeff') =>
  summariseRiderPay({ orders, contractors, riders, paidOut }).contractors.find((c) => c.contractorId === id)!

describe('what counts as a paid delivery', () => {
  it('one order to one client is one delivery at the contractor\'s rate', () => {
    const p = pay([order({})])
    expect(p).toMatchObject({ orders: 1, deliveries: 1, value: 90, due: 90, toPay: 90, sameClient: 0 })
  })

  it('five orders to the same client on the same day are one journey (Natacha Cantal, 11 Nov)', () => {
    const same = { customer_name: 'Natacha Cantal', contact_1: '57000001', day: '2026-11-11' }
    const p = pay([order(same), order({ ...same, customer_name: ' natacha cantal ' }), order(same), order(same), order(same)])
    expect(p).toMatchObject({ orders: 5, deliveries: 1, sameClient: 4, value: 90 })
  })

  it('the same client on another day, or with another rider, is another delivery', () => {
    const client = { customer_name: 'Hema', contact_1: '57000002' }
    const p = pay([order({ ...client, day: '2026-11-10' }), order({ ...client, day: '2026-11-11' }), order({ ...client, day: '2026-11-11', rider_id: 'r-other' })])
    expect(p.deliveries).toBe(3)
  })

  it.each(['exchange', 'trade_in', 'drop_off', 'refund', 'free_item'])('%s is delivered but not paid, and is listed', (type) => {
    const p = pay([order({}), order({ sales_type: type })])
    expect(p).toMatchObject({ orders: 2, deliveries: 1, value: 90 })
    expect(p.notPaid).toEqual([{ type, label: expect.any(String), orders: 1 }])
  })

  it('orders, deliveries and the reasons always add up', () => {
    const same = { customer_name: 'Sashna', contact_1: '57000003' }
    const p = pay([order(same), order(same), order({}), order({ sales_type: 'exchange' }), order({ sales_type: 'refund' })])
    expect(p.deliveries + p.sameClient + p.notPaid.reduce((s, x) => s + x.orders, 0)).toBe(p.orders)
  })

  it('two orders with neither a name nor a phone are never folded into one', () => {
    const blank = { customer_name: ' ', contact_1: null }
    expect(pay([order(blank), order(blank)]).deliveries).toBe(2)
  })

  it('a row read twice while paging is counted once', () => {
    const o = order({})
    expect(pay([o, { ...o }])).toMatchObject({ orders: 1, deliveries: 1 })
  })
})

describe('which day and whose delivery', () => {
  it('a delivery belongs to the day it was delivered, and trial orders before the live date are left out', () => {
    const p = pay([order({ day: '2026-11-03' }), order({ day: '2026-11-02' }), order({ day: '2026-08-24' })])
    expect(p).toMatchObject({ orders: 1, deliveries: 1 })
    expect(p.months.map((m) => m.month)).toEqual(['2026-11'])
  })

  it('the contractor on the order is paid; an order without one goes to its rider\'s contractor', () => {
    const result = summariseRiderPay({ orders: [order({ contractor_id: null }), order({ contractor_id: 'c-pat', rider_id: 'r-jeff' }), order({ contractor_id: null, rider_id: null })], contractors, riders })
    expect(result.contractors.find((c) => c.contractorId === 'c-jeff')!.deliveries).toBe(1)
    expect(result.contractors.find((c) => c.contractorId === 'c-pat')!.deliveries).toBe(1)
    expect(result.unattributed).toBe(1)
  })

  it('groups the days into Monday-to-Saturday weeks, newest first, and reports the last day with results', () => {
    const result = summariseRiderPay({ orders: [order({ day: '2026-11-03' }), order({ day: '2026-11-07' }), order({ day: '2026-11-10' }), order({ day: '2026-11-10' }), order({ day: '2026-12-01' })], contractors, riders })
    const p = result.contractors.find((c) => c.contractorId === 'c-jeff')!
    expect(result.lastDay).toBe('2026-12-01')
    expect(p.months.map((m) => [m.month, m.deliveries])).toEqual([['2026-12', 1], ['2026-11', 4]])
    expect(p.months[1].weeks.map((w) => [w.from, w.to, w.deliveries])).toEqual([['2026-11-10', '2026-11-10', 2], ['2026-11-03', '2026-11-07', 2]])
    expect(p.months[1].weeks[1].days.map((d) => d.day)).toEqual(['2026-11-07', '2026-11-03'])
  })

  it('names the riders who made the deliveries', () => {
    const p = pay([order({}), order({}), order({ rider_id: 'r-tarik' })])
    expect(p.riders).toEqual([{ id: 'r-jeff', name: 'JEFFREY', deliveries: 2 }, { id: 'r-tarik', name: 'TARIK', deliveries: 1 }])
  })
})

describe('paid by week', () => {
  const many = (count: number, day: string) => Array.from({ length: count }, () => order({ day }))
  const weeks = (orders: PayOrder[], paid?: number) => pay(orders, paid ? { 'c-jeff': paid } : undefined).payWeeks.map((w) => [w.monday, w.deliveries, w.value, w.paid, w.toPay])

  it('one line per Monday-to-Saturday week, newest first, each worth its deliveries x rate', () => {
    expect(weeks([...many(110, '2026-11-05'), ...many(86, '2026-11-12')])).toEqual([['2026-11-09', 86, 7740, 0, 7740], ['2026-11-02', 110, 9900, 0, 9900]])
  })

  it('a week is not cut at the end of the month', () => {
    const w = pay([order({ day: '2026-11-30' }), order({ day: '2026-12-02' })]).payWeeks
    expect(w).toHaveLength(1)
    expect(w[0]).toMatchObject({ monday: '2026-11-30', from: '2026-11-30', to: '2026-12-02', deliveries: 2 })
  })

  it('a payment settles the oldest week first, then part of the next', () => {
    expect(weeks([...many(110, '2026-11-05'), ...many(86, '2026-11-12')], 10000)).toEqual([['2026-11-09', 86, 7740, 100, 7640], ['2026-11-02', 110, 9900, 9900, 0]])
  })

  it('the weeks always add up to the total still to pay', () => {
    const p = pay([...many(30, '2026-11-04'), ...many(20, '2026-11-11'), ...many(5, '2026-11-18')], { 'c-jeff': 2000 })
    expect(p.payWeeks.reduce((n, w) => n + w.toPay, 0)).toBe(p.toPay)
  })

  it('a week crossing into a new month splits its days between the months (Hishaam, 2 Dec)', () => {
    const p = pay([...many(35, '2026-11-30'), ...many(51, '2026-12-01'), ...many(41, '2026-12-02')])
    expect(monthPay(p, '2026-12')).toEqual({ deliveries: 92, earned: 8280, paid: 0, toPay: 8280 })
    expect(monthPay(p, '2026-11')).toEqual({ deliveries: 35, earned: 3150, paid: 0, toPay: 3150 })
  })

  it('a payment covers the oldest days first, even inside a week that crosses months', () => {
    const p = pay([...many(10, '2026-11-30'), ...many(10, '2026-12-01')], { 'c-jeff': 1200 })
    expect(monthPay(p, '2026-11')).toMatchObject({ earned: 900, paid: 900, toPay: 0 })
    expect(monthPay(p, '2026-12')).toMatchObject({ earned: 900, paid: 300, toPay: 600 })
  })

  it('a fixed-salary contractor has weekly values but nothing to pay by the week', () => {
    const p = pay(Array.from({ length: 5 }, () => order({ rider_id: 'r-pat', contractor_id: 'c-pat' })), { 'c-pat': 100 }, 'c-pat')
    expect(p.payWeeks.map((w) => [w.value, w.paid, w.toPay])).toEqual([[450, 0, 0]])
  })
})

describe('what is owed', () => {
  const many = (count: number, day: string, extra: Partial<PayOrder> = {}) => Array.from({ length: count }, () => order({ day, ...extra }))
  const patrice = { rider_id: 'r-pat', contractor_id: 'c-pat' }

  it('what was already paid is taken off, and never goes below zero', () => {
    const orders = many(10, '2026-11-10')
    expect(pay(orders, { 'c-jeff': 400 })).toMatchObject({ due: 900, paidOut: 400, toPay: 500 })
    expect(pay(orders, { 'c-jeff': 5000 }).toPay).toBe(0)
  })

  it('a fixed salary covers the deliveries until they are worth more than it', () => {
    const p = pay(many(243, '2026-11-10', patrice), undefined, 'c-pat')
    expect(p).toMatchObject({ deliveries: 243, value: 21870, salary: 52775, due: 0, toPay: 0 })
  })

  it('only the part above the salary is owed, month by month', () => {
    const p = pay([...many(600, '2026-11-10', patrice), ...many(100, '2026-12-01', patrice)], undefined, 'c-pat')
    expect(p.months.map((m) => [m.month, m.value, m.due])).toEqual([['2026-12', 9000, 0], ['2026-11', 54000, 1225]])
    expect(p.due).toBe(1225)
  })

  it('a contractor with no rate saved is counted at the standard rate and flagged', () => {
    const p = pay(many(3, '2026-11-10', { rider_id: 'r-tarik', contractor_id: 'c-tarik' }), undefined, 'c-tarik')
    expect(p).toMatchObject({ rate: STANDARD_RATE, rateMissing: true, value: 270 })
    expect(pay([order({})]).rateMissing).toBe(false)
  })

  it('lists a contractor with no deliveries at zero, and sorts by the amount to pay', () => {
    const result = summariseRiderPay({ orders: [order({}), order({ rider_id: 'r-tarik', contractor_id: 'c-tarik' }), order({ rider_id: 'r-tarik', contractor_id: 'c-tarik' })], contractors, riders })
    expect(result.contractors.map((c) => [c.name, c.toPay])).toEqual([['Tarik', 180], ['Jeffrey', 90], ['Patrice', 0]])
  })
})
