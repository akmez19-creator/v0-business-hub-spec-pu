import { act, type ComponentProps, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ExtendDialog } from './extend-dialog'
import { useCampaignExtender } from './use-campaign-extender'

// Exercise the hook's actual confirmation handler without opening a portal.
vi.mock('@/components/ads/extend-dialog', () => ({ ExtendDialog: () => null }))
const fan = { id: 'a', name: 'Fan', stopTime: '2026-12-23T20:30:00Z', lifetime: 1000, remaining: 100 }
const lamp = { ...fan, id: 'b', name: 'Lamp' }
const target = '2026-12-27T20:30:00.000Z'
const send = vi.fn<typeof fetch>()
const uncertain = vi.fn()
const extended = vi.fn()
let root: Root
let hook: ReturnType<typeof useCampaignExtender>
function Probe({ blocked, snapshotAt }: { blocked: boolean; snapshotAt?: number }) {
  hook = useCampaignExtender({ tablet: true, blocked, snapshotAt, candidates: [fan, lamp], onExtended: extended, onUncertain: uncertain })
  return null
}
function dialog() {
  return (hook.dialog as ReactElement<ComponentProps<typeof ExtendDialog>>).props
}
function bodies() {
  return send.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
}
function confirmed(id = fan.id) {
  return Response.json({ success: true, campaignId: id, newStopTime: target, extendDays: 4 })
}
beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-21T20:30:00Z'))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', send)
  vi.stubGlobal('alert', vi.fn())
  const win = Object.assign(new EventTarget(), { HTMLIFrameElement: class {} })
  const doc = Object.assign(new EventTarget(), { nodeType: 9, defaultView: win, activeElement: null })
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', doc)
  root = createRoot(Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: doc }) as unknown as HTMLElement)
  await act(async () => { root.render(<Probe blocked={false} />) })
  await act(async () => { hook.openFor([fan.id]) })
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it('rejects a new confirmation after data becomes stale with the dialog already open', async () => {
  await act(async () => { root.render(<Probe blocked />) })
  expect(dialog().blocked).toBe(true)
  await act(async () => { dialog().onConfirm(4, [fan.id], true) })
  expect(send).not.toHaveBeenCalled()
})

it('requires a new review when a refresh replaces the settings for a paused campaign', async () => {
  const paused = { ...fan, id: 'paused' }
  await act(async () => { hook.openFor([paused.id], [paused]) })
  expect(dialog().blocked).toBe(false)
  await act(async () => { root.render(<Probe blocked={false} snapshotAt={100} />) })
  expect(dialog().blocked).toBe(true)
  await act(async () => { dialog().onConfirm(4, [paused.id], true) })
  expect(send).not.toHaveBeenCalled()
  await act(async () => { hook.openFor([paused.id], [paused]) })
  expect(dialog().blocked).toBe(false)
})

it('accepts one tap, keeps the chosen budget mode and completes the accepted batch after a stale refresh', async () => {
  send.mockResolvedValueOnce(confirmed()).mockResolvedValueOnce(confirmed(lamp.id))
  await act(async () => {
    dialog().onConfirm(4, [fan.id, lamp.id], false)
    dialog().onConfirm(4, [fan.id, lamp.id], false)
  })
  expect(hook.busy).toBe(true)
  expect(send).toHaveBeenCalledTimes(1)
  await act(async () => { root.render(<Probe blocked />) })
  await act(async () => { await vi.advanceTimersByTimeAsync(4_000) })
  expect(bodies()).toEqual([fan, lamp].map(c => ({
    campaignId: c.id, extendDays: 4, targetEnd: target, dateOnly: false, keepBudget: true,
  })))
  expect(extended).toHaveBeenCalledTimes(2)
  expect(uncertain).not.toHaveBeenCalled()
  expect(hook.busy).toBe(false)
})

it.each(['partial', 'network', 'timeout', 'malformed', 'unconfirmed'])(
  'never funds twice after a %s result and locks the unresolved campaign once', async failure => {
    if (failure === 'network') send.mockRejectedValueOnce(new Error('Connection closed'))
    if (failure === 'partial') send.mockResolvedValueOnce(Response.json({ budgetRaised: true }, { status: 502 }))
    if (failure === 'timeout') send.mockResolvedValueOnce(Response.json({ budgetRaised: false, error: 'Facebook did not answer within 12 s' }, { status: 502 }))
    if (failure === 'malformed') send.mockResolvedValueOnce(new Response('Bad gateway', { status: 502 }))
    if (failure === 'unconfirmed') send.mockResolvedValueOnce(Response.json({ success: true, campaignId: fan.id }))
    send.mockImplementation(async () => Response.json({ error: 'Waiting for Meta', rateLimited: true }, { status: 429 }))
    await act(async () => {
      dialog().onConfirm(4, [fan.id], true)
      await vi.advanceTimersByTimeAsync(35_000)
    })
    expect(bodies()).toEqual([false, true, true].map(dateOnly => ({
      campaignId: fan.id, extendDays: 4, targetEnd: target, keepBudget: false, dateOnly,
    })))
    expect(extended).not.toHaveBeenCalled()
    expect(uncertain).toHaveBeenCalledExactlyOnceWith(fan.id)
    expect(hook.busy).toBe(false)
  })

it('locks immediately if the ad account pauses after accepting the budget', async () => {
  send.mockResolvedValueOnce(Response.json({ paused: true, budgetRaised: true }, { status: 429 }))
  await act(async () => { dialog().onConfirm(4, [fan.id], true) })
  expect(send).toHaveBeenCalledTimes(1)
  expect(uncertain).toHaveBeenCalledExactlyOnceWith(fan.id)
})

it('accepts an end-date repair without claiming the original budget was unchanged', async () => {
  send.mockRejectedValueOnce(new Error('Lost answer')).mockResolvedValueOnce(confirmed())
  await act(async () => {
    dialog().onConfirm(4, [fan.id], true)
    await vi.advanceTimersByTimeAsync(10_000)
  })
  expect(bodies().map(b => b.dateOnly)).toEqual([false, true])
  expect(extended).toHaveBeenCalledExactlyOnceWith(fan.id, { newStopTime: target, note: expect.stringContaining('check the budget') })
  expect(uncertain).not.toHaveBeenCalled()
})

it.each([
  [400, 'Invalid date'],
  [502, 'Facebook rejected the budget increase'],
  [504, 'Facebook did not answer when reading the campaign. Nothing was changed.'],
] as const)('does not lock or retry a definitive refusal before a write (%i)', async (status, error) => {
  send.mockResolvedValueOnce(Response.json({ error, budgetRaised: false, rateLimited: false }, { status }))
  await act(async () => { dialog().onConfirm(4, [fan.id], true) })
  expect(send).toHaveBeenCalledTimes(1)
  expect(uncertain).not.toHaveBeenCalled()
  expect(extended).not.toHaveBeenCalled()
})

it('retries the funding step only if throttling explicitly left the budget untouched', async () => {
  send.mockResolvedValueOnce(Response.json({ budgetRaised: false, rateLimited: true }, { status: 502 }))
    .mockResolvedValueOnce(confirmed())
  await act(async () => {
    dialog().onConfirm(4, [fan.id], true)
    await vi.advanceTimersByTimeAsync(10_000)
  })
  expect(bodies().map(b => b.dateOnly)).toEqual([false, false])
  expect(uncertain).not.toHaveBeenCalled()
  expect(extended).toHaveBeenCalledTimes(1)
})
