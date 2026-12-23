import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OpeningStockMatrix } from '@/components/stock/opening-stock-matrix'
import { liveOpeningRows } from './live-opening-rows'
import { splitLoad } from './count-reference'

const day = '2026-12-24'
const basePath = '/dashboard/storekeeper/opening-stock'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-23T20:30:00Z')) // 00:30 on 24 December in Mauritius
})
afterEach(() => { vi.useRealTimers() })

function order(id: string, products: string, qty: number, rider: string) {
  return {
    id, products, qty, rider_id: rider, riders: { name: rider }, list_product: products,
    status: 'assigned', no_stock: false, van_qty: 0, replacement_from_van: false,
    delivery_date: day, rescheduled_to: null, reschedule_at: null,
    order_confirmation_calls: { outcome: 'confirmed', result_reason: null, called_at: '2026-12-23T18:00:00Z' },
  }
}

// Compare the actual table cells, including the van sublines, independently of styling.
function cells(html: string) {
  return Array.from(html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g), row =>
    Array.from(row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g), cell =>
      cell[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()))
}

it('counts each paid offer once in the rider and store totals after quantity labels are corrected', () => {
  const rows = liveOpeningRows([
    order('g1', 'Caulking Glue', 1, 'A'),
    order('g3', 'Caulking Glue', 3, 'B'),
    order('f1', 'Portable Fan', 1, 'A'),
    { ...order('f2', 'Portable Fan', 2, 'B'), van_qty: 1 },
    { ...order('b1', 'Funnel', 1, 'A'), list_product: 'Funnel - B1G1' },
    { ...order('b2', 'Funnel', 2, 'B'), list_product: 'Funnel - B1G1' },
  ], [], day)
  const table = cells(renderToStaticMarkup(<OpeningStockMatrix date={day} rows={rows} basePath={basePath} />))
  expect(table).toHaveLength(5)
  expect(table).toContainEqual(['Caulking Glue', '1', '3', '4'])
  expect(table).toContainEqual(['Portable Fan', '1', '2 1 van', '3 1 van · 2 store'])
  expect(table).toContainEqual(['Funnel - B1G1', '1', '2', '3'])
  expect(table.at(-1)).toEqual(['Grand total', '3', '7', '10'])

  const { load, unresolved } = splitLoad(rows, [
    { id: 'g', name: 'Caulking Glue' }, { id: 'f', name: 'Portable Fan' }, { id: 'b', name: 'Funnel' },
  ])
  expect(unresolved).toBe(0)
  expect(load.f).toMatchObject({ planned: 3, carried: 1, stillToIssue: 2 })
  expect(load.b).toMatchObject({ planned: 3, stillToIssue: 3 })
})

it('keeps a set, a colour and a genuine model separate and excludes live shortages from the load', () => {
  const rows = liveOpeningRows([
    order('base', 'Portable Fan', 2, 'A'),
    order('model', 'Portable Fan X2', 2, 'A'),
    order('colour', 'Portable Fan - Blue', 1, 'A'),
    order('set', 'Portable Fan - Set of 3', 1, 'A'),
    { ...order('short', 'Portable Fan', 3, 'B'), no_stock: true },
  ], [], day)
  const shortage = vi.fn(() => null)
  const table = cells(renderToStaticMarkup(
    <OpeningStockMatrix date={day} rows={rows} basePath={basePath} compact noStockAction={shortage} />,
  ))
  expect(shortage).toHaveBeenCalledExactlyOnceWith('portable fan', 'Portable Fan', 3)
  expect(table).toContainEqual(['Portable Fan 3 no stock', '2', '2'])
  expect(table).toContainEqual(['Portable Fan X2', '2', '2'])
  expect(table).toContainEqual(['Portable Fan - Blue', '1', '1'])
  expect(table).toContainEqual(['Portable Fan - Set of 3', '1', '1'])
  expect(table.at(-1)).toEqual(['Grand total', '6', '6'])
})

it('keeps the original wording and quantity of a previously printed sheet', () => {
  const label = 'Portable Fan x2'
  const rows = [{ product: label, label, qty: 2, rider: 'A', noStock: false }]
  const html = renderToStaticMarkup(
    <OpeningStockMatrix date="2026-12-23" rows={rows} basePath={basePath} printedAt="2026-12-23T01:00:00Z" />,
  )
  expect(html).toContain('As printed')
  expect(cells(html)).toContainEqual([label, '2', '2'])
  expect(cells(html).at(-1)).toEqual(['Grand total', '2', '2'])
})
