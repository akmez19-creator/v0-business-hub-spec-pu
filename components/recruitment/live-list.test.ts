import { afterEach, expect, it, vi } from 'vitest'
import { listReader } from './live-list'

afterEach(() => vi.unstubAllGlobals())

function setup() {
  let permitted = true
  const accept = vi.fn(), expired = vi.fn(), stale = vi.fn(), fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const list = listReader(() => permitted, accept, expired, stale)
  return { ...list, accept, expired, stale, fetch, block: () => { permitted = false } }
}
const data = { role:'storekeeper', revision:123, applicants:[] }
it('updates from one read with no action, cache or overlapping requests', async () => {
  const t = setup()
  t.fetch.mockResolvedValue(Response.json(data))
  await Promise.all([t.refresh(), t.refresh()])
  expect(t.fetch).toHaveBeenCalledExactlyOnceWith('/api/recruitment', {cache:'no-store',signal:expect.any(AbortSignal)})
  expect(t.accept).toHaveBeenCalledExactlyOnceWith(data)
})
it('never reads while an editor or save is active', async () => {
  const t = setup()
  t.block()
  await t.refresh()
  expect(t.fetch).not.toHaveBeenCalled()
})
it.each(['navigation','edit'])('ignores a response after %s even if the network resolves', async reason => {
  const t = setup()
  t.fetch.mockResolvedValue(Response.json(data))
  const request = t.refresh()
  if (reason === 'navigation') t.cancel()
  else t.block()
  await request
  expect(t.accept).not.toHaveBeenCalled()
  expect(t.stale).not.toHaveBeenCalled()
})
it.each([401,403,500,200])('handles loss of access and error responses without replacing the list (%s)',async status=>{
  const t=setup()
  t.fetch.mockResolvedValue(Response.json({error:'unavailable'}, {status}))
  await t.refresh()
  expect(t.accept).not.toHaveBeenCalled()
  const denied=status===401 || status===403
  expect(t.expired).toHaveBeenCalledTimes(denied?1:0)
  expect(t.stale).toHaveBeenCalledTimes(denied?0:1)
})
