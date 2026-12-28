import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { historyPage, loadThreadHistory } from './thread-history'
import { adviseOnThread } from './thread-advice'
import { GET } from '@/app/api/inbox/ai-agent/route'

const m = vi.hoisted(() => ({
  resolve: vi.fn(), manager: vi.fn(), messenger: vi.fn(), whatsapp: vi.fn(), from: vi.fn(), phones: vi.fn(), generate: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/mega-ai/case', () => ({ caseThread: m.resolve }))
vi.mock('@/lib/messenger/cache', () => ({ listSalesCachedMessages: m.messenger }))
vi.mock('@/lib/whatsapp/store', () => ({ listSalesMessages: m.whatsapp }))
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({ from: m.from }),
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'admin' } } }) },
    from: () => ({ select() { return this }, eq() { return this }, single: async () => ({ data: { role: 'admin', approved: true } }) }),
  }),
}))
vi.mock('@/lib/mega-ai/management', () => ({ canManageAi: m.manager }))
vi.mock('@/lib/inbox-ai-agent/console-data', () => ({}))
vi.mock('./store', () => ({ toAction: (row: unknown) => row }))
vi.mock('ai', () => ({ generateText: m.generate }))
vi.mock('@ai-sdk/openai', () => ({ createOpenAI: () => (id: string) => id }))

const messengerKey = 'messenger:101:202'
const whatsappKey = 'whatsapp:303:23050000000'
const stamp = (i: number) => new Date(Date.UTC(2026, 4, 1) + Math.floor(i / 2) * 1_000).toISOString()
const customer = (i: number) => ({
  id: String(i), text: i === 0 ? 'Earlier number 59999999' : 'line-' + i + '.', createdTime: stamp(i), fromPage: false,
})
beforeEach(() => {
  vi.resetAllMocks()
  m.from.mockImplementation(() => ({
    data: [], error: null,
    eq() { return this }, neq() { return this }, select() { return this }, order() { return this },
    limit() { return this }, or(filter: string) { m.phones(filter); return this },
  }))
})
afterEach(() => vi.unstubAllEnvs())

it.each([false, true])('loads 5,000 Messenger messages and flags only actual overflow (%s)', async hasMore => {
  m.messenger.mockResolvedValue({ messages: Array.from({ length: 5_000 }, (_, i) => customer(i)), hasMore })
  const history = await loadThreadHistory(messengerKey)
  expect(m.messenger).toHaveBeenCalledWith('101', '202')
  expect(m.whatsapp).not.toHaveBeenCalled()
  expect(m.phones).not.toHaveBeenCalled()
  expect(m.from).not.toHaveBeenCalledWith('deliveries')
  expect(history.events).toHaveLength(5_000)
  expect(history.events[0]).toMatchObject({ text: 'Earlier number 59999999' })
  expect(history.events.at(-1)).toMatchObject({ text: 'line-4999.' })
  expect(history.gaps).toEqual(hasMore ? [expect.stringContaining('5,000 Messenger messages')] : [])
})

it.each([false, true])('loads 1,000 WhatsApp messages, preserves edits and flags only actual overflow (%s)', async hasMore => {
  m.whatsapp.mockResolvedValue({ hasMore, readVersion: 'private', nextCursor: 'private', messages:
    Array.from({ length: 1_000 }, (_, i) => ({
      id: String(i), createdAt: stamp(i), direction: 'in', type: i === 999 ? 'edit' : 'text',
      body: i === 999 ? '' : customer(i).text, editedBody: 'corrected',
    })) })
  const history = await loadThreadHistory(whatsappKey)
  expect(m.whatsapp).toHaveBeenCalledWith('23050000000', '303')
  expect(m.messenger).not.toHaveBeenCalled()
  expect(history.events).toHaveLength(1_000)
  expect(history.events.at(-1)).toMatchObject({ text: 'corrected', note: expect.stringContaining('edited') })
  expect(history).not.toHaveProperty('readVersion')
  expect(history).not.toHaveProperty('nextCursor')
  expect(history.phones).toEqual(['50000000'])
  expect(m.phones).toHaveBeenCalledOnce()
  expect(m.phones.mock.calls[0][0]).not.toContain('59999999')
  expect(history.gaps).toEqual(hasMore ? [expect.stringContaining('1,000 WhatsApp messages')] : [])
})

it('pages the newest events first without losing tied timestamps when another message arrives', async () => {
  m.messenger.mockResolvedValue({ messages: Array.from({ length: 241 }, (_, i) => customer(i)), hasMore: false })
  const history = await loadThreadHistory(messengerKey)
  const first = historyPage(history, 0)
  expect(first).toMatchObject({ pages: 3, page: 0, total: 241, counts: { messages: 241 } })
  expect(first.events).toHaveLength(120)
  const next = { ...history, events: [...history.events, { ...history.events[0], at: stamp(242) }] }
  const middle = historyPage(next, 1, first.until)
  const oldest = historyPage(next, 2, first.until)
  expect(middle.events).toHaveLength(120)
  expect(oldest.events).toHaveLength(1)
  expect([...oldest.events, ...middle.events, ...first.events]).toEqual(history.events)
  expect(historyPage(next, 999, first.until).events).toEqual(oldest.events)
})

it('keeps a read failure visible without disclosing database details or inventing events', async () => {
  m.messenger.mockRejectedValue(new Error('private connection information'))
  const history = await loadThreadHistory(messengerKey)
  expect(history.gaps).toEqual(['Messenger messages could not be read.'])
  expect(historyPage(history, 0)).toMatchObject({ events: [], page: 0, pages: 1, total: 0 })
})

it('keeps private history out of comment lookups', async () => {
  const history = await loadThreadHistory('comment:303:404')
  expect(m.messenger).not.toHaveBeenCalled()
  expect(m.whatsapp).not.toHaveBeenCalled()
  expect(history.channel).toBe('comment')
})

it.each([2, 120, 5000])('reports actual AI review depth for %i available events and keeps older text out', async size => {
  vi.stubEnv('OPENAI_API_KEY', 'offline-fixture')
  m.messenger.mockResolvedValue({ messages: Array.from({ length: size }, (_, i) => customer(i)), hasMore: size === 5000 })
  m.generate.mockResolvedValue({ text: 'test advice' })
  const result = await adviseOnThread(messengerKey, null)
  expect(result).toMatchObject({ events: Math.min(size, 120), availableEvents: size, hasGaps: size === 5000 })
  expect(m.generate).toHaveBeenCalledOnce()
  const { prompt, system } = m.generate.mock.calls[0][0]
  expect(system).not.toContain('complete history')
  expect(prompt).toContain('line-' + (size - 1) + '.')
  expect(prompt.match(/CUSTOMER:/g)).toHaveLength(Math.min(size, 120))
  if (size > 120) {
    expect(prompt).not.toContain('59999999')
    expect(prompt).not.toContain('line-' + (size - 121) + '.')
  }
})

it('validates page bounds and admin access before reading the conversation', async () => {
  const request = (query: string) => new Request('https://example.test/api/inbox/ai-agent?history=' + messengerKey + query)
  m.manager.mockResolvedValueOnce(false).mockResolvedValue(true)
  expect((await GET(request('&historyPage=0'))).status).toBe(403)
  expect((await GET(request('&historyPage=-1'))).status).toBe(400)
  expect((await GET(request('&historyPage=1&historyUntil=bad'))).status).toBe(400)
  expect(m.messenger).not.toHaveBeenCalled()
  m.messenger.mockResolvedValue({ messages: Array.from({ length: 121 }, (_, i) => customer(i)), hasMore: false })
  const latest = await GET(request('&historyPage=0'))
  expect(latest.headers.get('Cache-Control')).toBe('no-store')
  const body = await latest.json()
  expect(body.events).toHaveLength(120)
  expect(body.total).toBe(121)
  const oldest = await GET(request('&historyPage=1&historyUntil=' + body.until))
  expect((await oldest.json()).events).toHaveLength(1)
  const legacy = await GET(request(''))
  expect((await legacy.json()).events).toHaveLength(121)
})

it('resolves a case on the server for an approved admin only and keeps native keys out of the response',async()=>{
  const req=(params='')=>new Request('https://example.test/api/inbox/ai-agent?historyAction=45'+params)
  m.manager.mockResolvedValueOnce(false).mockResolvedValue(true)
  expect((await GET(req())).status).toBe(403)
  expect((await GET(req('&history='+messengerKey))).status).toBe(400)
  expect(m.resolve).not.toHaveBeenCalled()
  m.resolve.mockResolvedValueOnce(null).mockResolvedValueOnce(messengerKey)
  expect((await GET(req())).status).toBe(404)
  expect(m.messenger).not.toHaveBeenCalled()
  m.messenger.mockResolvedValue({messages:[customer(1)],hasMore:false})
  const result=await (await GET(req())).json()
  expect(m.resolve).toHaveBeenCalledWith('admin','45')
  expect(result).not.toHaveProperty('threadKey')
  expect(result).toMatchObject({total:1,page:0,counts:{messages:1}})
})
