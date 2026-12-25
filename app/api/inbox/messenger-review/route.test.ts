import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET, POST } from './route'

const { profile, load, classify } = vi.hoisted(() => ({
  profile: vi.fn(), load: vi.fn(), classify: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/messenger/review-store', () => ({ loadMessengerReview: load }))
vi.mock('@/lib/messenger/review-ai', () => ({ classifyReviewBatch: classify }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({
  auth: { getUser: async () => ({ data: {user: { id: 'operator' }} }) },
  from: () => ({select: () => ({eq: () => ({single: profile})})}),
}) }))
const root = 'https://example.test/api/inbox/messenger-review'
const candidate = { pageId: '123456', psid: '999999', decision: 'held', lastAt: '2026-12-25T20:00:01Z', incomingAt: '2026-12-25T20:00:00Z',
  latestOutbound: 'Previous private reply', pending: ['Is this available?', 'Thanks'], messageCount: 3, notice: null }
const post = (versions: string[], origin = 'https://example.test') => POST(new Request(root, {method:'POST',
  body:JSON.stringify({versions, pending:['fabricated customer message']}), headers:{origin,'content-type':'application/json'}}))
beforeEach(() => {
  vi.clearAllMocks()
  profile.mockResolvedValue({data:{role:'marketing_agent',approved:true}})
  load.mockResolvedValue([candidate])
})
describe('Messenger review only', () => {
  it('rechecks role before either data or AI work',async () => {
    profile.mockResolvedValue({data:{role:'contractor',approved:true}})
    expect((await GET(new Request(root))).status).toBe(403)
    expect((await post(['x'])).status).toBe(403)
    expect(load).not.toHaveBeenCalled()
    expect(classify).not.toHaveBeenCalled()
  })
  it('reads a small daily scope by default, with no generation or prior private replies',async () => {
    const result = await GET(new Request(root))
    const json = await result.json()
    expect(result.headers.get('cache-control')).toContain('no-store')
    expect(json.rows[0].preview).toBe('Is this available?')
    expect(json.rows[0]).not.toHaveProperty('latestOutbound')
    expect(load).toHaveBeenCalledWith(1)
    await GET(new Request(root+'?days=30'))
    expect(load).toHaveBeenLastCalledWith(30)
    expect(classify).not.toHaveBeenCalled()
  })
  it('uses server messages and ignores stale versions and already sent or routed cases',async () => {
    const { rows } = await (await GET(new Request(root))).json()
    const id = rows[0].version
    classify.mockResolvedValue(new Map([[id,'sales']]))
    expect((await (await post([id])).json()).suggestions[id]).toBe('sales')
    expect(classify).toHaveBeenCalledWith([{id,pending:candidate.pending}])
    for (const changed of [{decision:'sent'},{messageCount:4},{pending:['Need to apply for contractor']}]) {
      load.mockResolvedValue([{...candidate,...changed}])
      expect((await post([id])).status).toBe(409)
    }
    expect(classify).toHaveBeenCalledTimes(1)
  })
  it('prevents foreign requests, duplicates and oversized batches, and surfaces DB errors', async () => {
    expect((await post(['x'],'https://elsewhere.test')).status).toBe(403)
    expect((await post(['a','a'])).status).toBe(400)
    expect((await post(Array.from({length:13},(_,i)=>String(i)))).status).toBe(400)
    expect(load).not.toHaveBeenCalled()
    load.mockRejectedValueOnce(new Error('private failure'))
    const response = await GET(new Request(root))
    expect(response.status).toBe(503)
    expect(await response.text()).not.toContain('private failure')
  })
})
