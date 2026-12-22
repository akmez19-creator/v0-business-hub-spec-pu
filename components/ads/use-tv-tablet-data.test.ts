import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useTabletPanels } from './use-tv-tablet-data'

type Options = Parameters<typeof useTabletPanels>[0]
const today = '?entryDate=2026-12-22'
const tomorrow = '?entryDate=2026-12-23'
const riders = '/api/ads/riders-regions'
const revenue = '/api/ads/ad-revenue'
const gaps = '/api/ads/attribution-gaps'
const midnight = vi.fn()
let root: Root
let result: ReturnType<typeof useTabletPanels>
let options: Options
function Probe(props: Options) {
  result = useTabletPanels(props)
  return null
}
async function render(changes: Partial<Options> = {}) {
  options = { ...options, ...changes }
  await act(async () => { root.render(createElement(Probe, options)) })
}

function reply(url: string, value = 12) {
  const query = new URL(url, 'http://offline.invalid').searchParams
  const entryDate = query.get('entryDate')
  const data = url.startsWith(riders)
    ? { riders: [{ id: 'demo', name: 'Demo', regions: [], todayClients: value }], todayTotal: value,
        batchDate: query.get('date') ?? '2026-12-23', unassignedLocalities: [] }
    : url.startsWith(revenue)
      ? { entryDate, byAd: { '123456': { revenue: value * 475, clients: value, orders: value } },
          unattributed: { missingOrders: 0, missingRevenue: 0, labelledOrders: 0, labelledRevenue: 0 } }
      : { entryDate, byProduct: [], totals: { total: value, attributed: value, missing: 0, coverage: 1 } }
  return Response.json({ success: true, ...data })
}
const read = vi.fn(async (url: string, _init: RequestInit) => reply(url))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-22T19:59:50Z'))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', read)
  // The probe renders no DOM. Supply only the event targets needed by React
  // and the visibility/pageshow listeners, without a browser or network.
  const win = Object.assign(new EventTarget(), { HTMLIFrameElement: class {} })
  const doc = Object.assign(new EventTarget(), { nodeType: 9, defaultView: win, activeElement: null })
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', doc)
  const container = Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: doc })
  root = createRoot(container as unknown as HTMLElement)
  options = { enabled: true, entryQuery: today, riderDate: null, refresh: 0, onMidnight: midnight }
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it('stays idle for classic TV and refreshes exactly the three scoped GETs for TV 2.0', async () => {
  await render({ enabled: false })
  expect(read).not.toHaveBeenCalled()
  expect(result.loading).toBe(false)
  await render({ enabled: true })
  expect(read.mock.calls.map(([url]) => url)).toEqual([riders, revenue + today, gaps + today])
  for (const [, init] of read.mock.calls) expect(init).toMatchObject({ method: 'GET', cache: 'no-store' })
  expect(result).toMatchObject({ ridersTodayTotal: 12, warning: null, loading: false, attributionTotals: { total: 12 } })
  read.mockImplementation(async url => reply(url, 16))
  await render({ refresh: 1 })
  expect(read).toHaveBeenCalledTimes(6)
  expect(result.adRevenue['123456'].clients).toBe(16)
  expect(result.ridersTodayTotal).toBe(16)
  await render({ enabled: false })
  expect(result).toMatchObject({ riders: [], adRevenue: {}, attributionTotals: null, loading: false })
})

it('resets only the changed window or batch and ignores late results even if fetch ignores abort', async () => {
  await render()
  const held: (() => void)[] = []
  read.mockImplementation(url => new Promise(resolve => held.push(() => resolve(reply(url, 55)))))
  await render({ riderDate: '2026-12-24' })
  expect(read.mock.calls.at(-1)?.[0]).toBe(riders + '?date=2026-12-24')
  expect(result).toMatchObject({ ridersTodayTotal: 0, ridersBatchDate: null, loading: true, attributionTotals: { total: 12 } })
  await render({ entryQuery: '?entryDate=2026-12-16&entryTo=2026-12-22' })
  expect(result).toMatchObject({ adRevenue: {}, adRevenueLeftover: null, attributionTotals: null, loading: true })
  expect(held).toHaveLength(3)
  read.mockImplementation(async url => reply(url, 23))
  await render({ riderDate: '2026-12-25', entryQuery: '' })
  expect(read.mock.calls.slice(-3).map(([url]) => url)).toEqual([riders + '?date=2026-12-25', revenue, gaps])
  await act(async () => { held.forEach(release => release()) })
  expect(result).toMatchObject({ ridersBatchDate: '2026-12-25', ridersTodayTotal: 23, attributionTotals: { total: 23 }, loading: false })
  expect(result.adRevenue['123456'].clients).toBe(23)
})

it('discloses missing panels without discarding successful ones and recovers on retry', async () => {
  read.mockImplementation(async url => url.startsWith(gaps) ? Response.json({ success: false })
    : url.startsWith(riders) ? new Response(null, { status: 503 }) : reply(url))
  await render()
  expect(result.warning).toMatch(/riders.*ad attribution/)
  expect(result).toMatchObject({ loading: false, riders: [], attributionTotals: null })
  expect(result.adRevenue['123456'].orders).toBe(12)
  read.mockImplementation(async url => reply(url))
  await render({ refresh: 1 })
  expect(result).toMatchObject({ warning: null, loading: false, ridersTodayTotal: 12 })
})

it('drops a mismatched date and times out a stalled panel', async () => {
  vi.setSystemTime(new Date('2026-12-22T16:00:00Z'))
  read.mockImplementation(async url => url.startsWith(riders) ? new Promise<Response>(() => {})
    : url.startsWith(revenue) ? reply(revenue + tomorrow) : reply(url))
  await render()
  expect(result.loading).toBe(true)
  expect(result.adRevenue).toEqual({})
  await act(async () => { await vi.advanceTimersByTimeAsync(25_001) })
  expect(result.loading).toBe(false)
  expect(result.warning).toMatch(/riders.*ad revenue/)
})

it('signals Mauritius midnight once, including when a sleeping screen resumes', async () => {
  await render()
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  expect(midnight).toHaveBeenCalledTimes(1)
  expect(read).toHaveBeenCalledTimes(6)
  await render({ entryQuery: tomorrow })
  expect(read.mock.calls.at(-1)?.[0]).toBe(gaps + tomorrow)
  vi.setSystemTime(new Date('2026-12-23T21:00:00Z'))
  await act(async () => {
    window.dispatchEvent(new Event('pageshow'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(midnight).toHaveBeenCalledTimes(2)
})
