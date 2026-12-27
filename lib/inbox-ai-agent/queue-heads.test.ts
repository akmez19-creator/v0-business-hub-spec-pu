import { beforeEach, expect, it, vi } from 'vitest'
import { AI_AGENT_BUSINESSES } from './contract'
import type { Candidate } from './candidates'
import { readQueueHeads } from './queue-heads'
import { claimReleasedRetry } from './store'
import type { ProviderHold } from './provider-retry'

const io = vi.hoisted(() => ({
  query: vi.fn(), end: vi.fn(), from: vi.fn(),
}))
vi.mock('@/lib/messenger/pg', () => ({ connectInboxDatabase: async () => ({ query: io.query, end: io.end }) }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => ({ from: io.from }) }))

beforeEach(() => {
  vi.resetAllMocks()
  io.end.mockResolvedValue(undefined)
})

it('checks the same contact separately on each Page, number and channel, without message bodies', async () => {
  const contact = '95000000'
  const candidates = AI_AGENT_BUSINESSES.flatMap(business => (['messenger','whatsapp'] as const).map(channel => {
    const owner = channel === 'messenger' ? business.pageId : business.phoneNumberId
    return { key: [channel,owner,contact].join(':'), business,
      thread: {channel, pageId: business.pageId, phoneNumberId: business.phoneNumberId, recipientId: contact, snippet: 'private' } } as Candidate
  }))
  io.query.mockImplementation(async (_sql, [payload]) => ({
    rows: JSON.parse(payload).map(({thread_key}: {thread_key: string}, i: number) => ({
      thread_key, id: 'id-' + i, direction: i === 3 ? 'out' : 'in', decided: i < 2,
    })),
  }))
  const heads = await readQueueHeads([...candidates,
    { ...candidates[0], business: candidates[2].business }, { ...candidates[1], key: 'wrong-number' }])
  expect(io.query).toHaveBeenCalledTimes(1)
  const [sql, [payload]] = io.query.mock.calls[0]
  expect(JSON.parse(payload)).toHaveLength(4)
  expect(payload).not.toContain('private')
  expect(sql).toContain('order by created_at desc, mid desc limit 1')
  expect(sql).toContain('order by created_at desc, id desc limit 1')
  expect(sql).toContain('page_id=t.owner_id and psid=t.contact')
  expect(sql).toContain('phone_number_id=t.owner_id and wa_id=t.contact')
  expect([...heads.values()]).toEqual(candidates.map((_,i) => ({ id:'id-'+i, incoming:i!==3, decided:i<2 })))
  expect(io.end).toHaveBeenCalledOnce()
})

it('releases the metadata connection if projection fails',async () => {
  io.query.mockRejectedValue(new Error('offline'))
  const business = AI_AGENT_BUSINESSES[0]
  const candidate = { business, key: 'messenger:'+business.pageId+':95000000',
    thread: {channel:'messenger',pageId:business.pageId,recipientId:'95000000'} } as Candidate
  await expect(readQueueHeads([candidate])).rejects.toThrow('offline')
  expect(io.end).toHaveBeenCalledOnce()
})

it('consumes exactly one active release atomically and never bulk-clears other holds', async () => {
  const hold: ProviderHold = { id: 11, threadKey: 'whatsapp:97000000:96000000', inboundMessageId: 'turn',
    released:true, requestedAt:new Date().toISOString(), inboundAt:new Date(Date.now()-30_000).toISOString(),
    decidedAt:new Date(Date.now()-20_000).toISOString(), decision:'held' }
  const row = { id:11, reason:'product_unmatched', inbound_at: hold.inboundAt, thread_key:hold.threadKey, channel:'whatsapp' }
  const update=vi.fn()
  let winner=true
  io.from.mockImplementation(() => {
    const q = { select:vi.fn(), eq:vi.fn(), gt:vi.fn(), gte:vi.fn(), limit:vi.fn(), is:vi.fn(), update:vi.fn(), maybeSingle:vi.fn() }
    for(const method of Object.values(q)) method.mockReturnValue(q)
    q.limit.mockResolvedValue({data:[],error:null})
    q.update.mockImplementation(values=>{update(values,q.eq,q.is);return q})
    q.maybeSingle.mockImplementation(async()=>{
      if (!q.update.mock.calls.length) return {data:row}
      const data = winner ? {id:11} : null
      winner=false
      return {data}
    })
    return q
  })
  expect(await claimReleasedRetry({...hold,requestedAt:null})).toBe(false)
  expect(await claimReleasedRetry({...hold,released:false})).toBe(false)
  expect(update).not.toHaveBeenCalled()
  expect(await claimReleasedRetry(hold)).toBe(true)
  expect(await claimReleasedRetry(hold)).toBe(false)
  const [values,eq,is] = update.mock.calls[0]
  expect(values).toMatchObject({retry_requested_at:null,retry_requested_by:null, reason:'send_unavailable'})
  expect(eq).toHaveBeenCalledWith('id',11)
  expect(eq).toHaveBeenCalledWith('inbound_message_id',hold.inboundMessageId)
  expect(eq).toHaveBeenCalledWith('thread_key',hold.threadKey)
  expect(eq).toHaveBeenCalledWith('retry_requested_at',hold.requestedAt)
  for(const field of ['delivery_id','provider_message_id','audit_id']) expect(is).toHaveBeenCalledWith(field,null)
})
