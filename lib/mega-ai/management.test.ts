import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import * as agent from '@/app/api/inbox/ai-agent/route'
import * as threads from '@/app/api/inbox/ai-agent/threads/route'
import * as review from '@/app/api/inbox/reply-audit/review/route'
import * as solve from '@/app/api/inbox/reply-audit/solve/route'
import * as autopilot from '@/app/api/inbox/autopilot/route'
import * as followups from '@/app/api/inbox/autopilot/followups/route'
import * as run from '@/app/api/inbox/autopilot/run/route'
import * as customer from '@/app/api/extension/customer-reply-prompt/route'
import * as supplier from '@/app/api/extension/purchaser-prompt/route'
import * as calendar from '@/app/api/extension/delivery-day/route'
import * as extension from '@/app/api/extension/route'

const m = vi.hoisted(() => ({
  user: vi.fn(), profile: vi.fn(), phone: vi.fn(), from: vi.fn(), save: vi.fn(), console: vi.fn(),
  manage: vi.fn(), presence: vi.fn(), pause: vi.fn(), resume: vi.fn(), review: vi.fn(), solve: vi.fn(),
  status: vi.fn(), configs: vi.fn(), token: vi.fn(),
}))
vi.mock('@/lib/admin-account-panel/server', () => ({ phoneContext: m.phone }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: m.user }, from: m.from }) }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { setSession: m.token, getUser: m.user }, from: m.from }) }))
vi.mock('@/lib/inbox-ai-agent/console-data', () => ({ loadConsoleData: m.console, parseConsoleFilters: () => ({}) }))
vi.mock('@/lib/inbox-ai-agent/store', () => ({
  flagAction: m.manage, getAction: m.manage, killAll: m.manage, saveConfig: m.manage, unflagAction: m.manage,
  loadConfigs: m.configs, pauseThread: m.pause, resumeThread: m.resume, touchPresence: m.presence,
  releaseHeldForRetry: m.manage, RELEASABLE_HOLD_REASONS: [], latestRuns: async () => [], recentThreadSignals: async () => ({}),
}))
vi.mock('@/lib/inbox-ai-agent/thread-history', () => ({ loadThreadHistory: m.manage }))
vi.mock('@/lib/inbox-ai-agent/thread-advice', () => ({ adviseOnThread: m.manage }))
vi.mock('@/lib/inbox-ai-agent/runtime', () => ({ runAiAgentPass: m.manage }))
vi.mock('@/lib/inbox/reply-review-store', () => ({ generateAdviceReport: m.review, reviewPendingAudits: m.review, solvePlanAction: m.solve }))
vi.mock('@/lib/inbox/reply-audit-store', () => ({ setReplyAuditsSolved: m.solve }))
vi.mock('@/lib/inbox-autopilot/runtime', () => ({ autopilotStore: { pauseConfig: m.manage, getConfig: m.manage } }))
vi.mock('@/lib/inbox-autopilot/status', () => ({ autopilotStatus: m.status }))
vi.mock('@/lib/inbox-autopilot/followup-runtime', () => ({ setFollowupConfig: m.manage, followupConfig: m.manage, recentFollowups: m.manage }))
vi.mock('@/lib/inbox-autopilot/followup-signals', () => ({ recentFollowupSignals: async () => ({}) }))

const origin = 'https://example.test'
function req(body?: object, method = body ? 'POST' : 'GET', path = '/', bearer = false) {
  return new NextRequest(origin + path, { method,
    headers: { origin, 'content-type': 'application/json', ...(bearer ? { authorization: 'Bearer sample' } : {}) },
    body: body ? JSON.stringify(body) : undefined })
}
const settings = { ai_reply_prompt: 'private instruction', purchaser_prompt: 'private supplier prompt', cutoff_time: '21:00' }
const admin = { id: 'real-id', app_metadata: {} }
beforeEach(() => {
  vi.resetAllMocks()
  m.user.mockResolvedValue({ data: { user: admin } })
  m.phone.mockResolvedValue(null)
  m.profile.mockResolvedValue({ data: { role: 'admin', approved: true } })
  m.token.mockResolvedValue({ data: { user: admin } })
  m.from.mockImplementation((table: string) => ({
    data: table === 'extension_settings' ? [{ id: 1 }] : [],
    select() { return this }, eq() { return this }, order() { return this }, gte() { return this }, limit() { return this },
    single: table === 'profiles' ? m.profile : async () => ({ data: table === 'extension_settings' ? settings : null }),
    maybeSingle: async () => ({ data: settings }),
    update(values: unknown) { m.save(values); return this },
    upsert(values: unknown) { m.save(values); return this },
  }))
  m.configs.mockResolvedValue({ MBM: { mode: 'off' }, DBM: { mode: 'off' } })
  m.console.mockResolvedValue({})
  m.review.mockResolvedValue({})
  m.solve.mockResolvedValue(1)
  m.status.mockResolvedValue({})
})

const pilot = { businessKey: 'made_by_moris', action: 'pause' }
const prompt = { prompt: 'An example private instruction for testing' }

it.each(['manager', 'marketing_agent', 'storekeeper', 'rider', 'support', 'phone', 'pending', 'unknown', 'signed out'])(
  'guards every management operation before reading or changing AI information for %s', async kind => {
    if (kind === 'phone') m.phone.mockResolvedValue({ role: 'admin' })
    else if (kind === 'support') m.user.mockResolvedValue({ data: { user: { ...admin, app_metadata: { support_view: 'test' } } } })
    else if (kind === 'signed out') m.user.mockResolvedValue({ data: { user: null } })
    else if (kind === 'unknown') m.profile.mockResolvedValue({ data: null })
    else m.profile.mockResolvedValue({ data: { role: kind === 'pending' ? 'admin' : kind, approved: kind !== 'pending' } })
    const calls = [
      agent.GET(req()), agent.GET(req(undefined, 'GET', '/?history=test')),
      ...['kill', 'config', 'flag', 'unflag', 'advise', 'retry_held', 'run'].map(action =>
        agent.POST(req({ action, role: 'admin', approved: true, threadKey: 'test', id: 1, business: 'MBM', patch: { mode: 'off' } }))),
      review.POST(req({ action: 'review' })), review.POST(req({ action: 'advice' })),
      solve.POST(req({ solved: true, ids: [1] })), solve.POST(req({ solved: true, action: 'coaching', reportId: 1 })),
      customer.GET(), customer.PUT(req(prompt, 'PUT')), supplier.GET(), supplier.PUT(req(prompt, 'PUT')),
      calendar.GET(), calendar.PUT(req({ cutoffTime: '22:00' }, 'PUT')), extension.PUT(req({ aiReplyPrompt: 'changed' }, 'PUT')),
      autopilot.GET(req()), autopilot.PATCH(req(pilot, 'PATCH')), followups.GET(req()),
      followups.PATCH(req({ ...pilot, enabled: false }, 'PATCH')), run.POST(req({ ...pilot, requestId: 'a'.repeat(36) })),
    ]
    for (const res of await Promise.all(calls)) {
      expect([401, 403]).toContain(res.status)
      expect(await res.text()).not.toContain('private')
    }
    expect(m.from.mock.calls.every(([table]) => table === 'profiles')).toBe(true)
    for (const fn of [m.save, m.console, m.manage, m.review, m.solve, m.status]) expect(fn).not.toHaveBeenCalled()
  })

it.each(['manager', 'marketing_agent', 'marketing_back_office', 'marketing_front_office', 'admin'])(
  'keeps ordinary Lead Desk signals, presence and staff takeover for approved %s', async role => {
    m.profile.mockResolvedValue({ data: { role, approved: true } })
    expect((await threads.GET()).status).toBe(200)
    for (const action of ['presence', 'pause', 'resume']) {
      expect((await agent.POST(req({ action, threadKey: 'thread', id: 'other' }))).status).toBe(200)
    }
    expect(m.presence).toHaveBeenCalledWith('thread', admin.id)
    expect(m.pause).toHaveBeenCalledWith('thread', admin.id, null)
    expect(m.resume).toHaveBeenCalledWith('thread')
    expect(m.manage).not.toHaveBeenCalled()
  })

it('keeps staff actions protected from unapproved roles', async () => {
  m.profile.mockResolvedValue({ data: { role: 'admin', approved: false } })
  for (const action of ['presence', 'pause', 'resume']) {
    expect((await agent.POST(req({ action, threadKey: 'thread' }))).status).toBe(403)
  }
  expect((await threads.GET()).status).toBe(403)
})

it('retains approved admin controls and binds writes to the authenticated profile', async () => {
  expect((await agent.GET(req())).status).toBe(200)
  expect((await agent.POST(req({ action: 'kill', user: 'other' }))).status).toBe(200)
  expect(m.manage).toHaveBeenCalledWith(admin.id)
  expect((await review.POST(req({ action: 'advice' }))).status).toBe(200)
  expect(m.review).toHaveBeenCalledWith(expect.objectContaining({ createdBy: admin.id }))
  expect((await solve.POST(req({ ids: [1], solved: true }))).status).toBe(200)
  expect(m.solve).toHaveBeenCalledWith(expect.objectContaining({ userId: admin.id }))
  expect((await customer.PUT(req(prompt, 'PUT'))).status).toBe(200)
  expect((await supplier.PUT(req(prompt, 'PUT'))).status).toBe(200)
  expect((await calendar.PUT(req({ cutoffTime: '18:00' }, 'PUT'))).status).toBe(200)
  expect(m.save).toHaveBeenCalledWith(expect.objectContaining({ updated_by: admin.id, ai_reply_prompt: prompt.prompt }))
  expect((await autopilot.PATCH(req(pilot, 'PATCH'))).status).toBe(200)
  expect(m.manage).toHaveBeenCalledWith(admin.id, pilot.businessKey)
  const badOrigin = req(pilot, 'PATCH')
  badOrigin.headers.set('origin', 'https://other.test')
  expect((await autopilot.PATCH(badOrigin)).status).toBe(403)
})

it.each(['manager', 'support', 'phone', 'pending', 'admin'])(
  'protects shared settings through the extension bearer path while retaining delivery data for %s', async kind => {
    if (kind === 'phone') m.phone.mockResolvedValue({ role: 'admin' })
    else if (kind === 'support') m.token.mockResolvedValue({ data: { user: { ...admin, app_metadata: { support_view: 'test' } } } })
    else m.profile.mockResolvedValue({ data: { role: kind === 'pending' ? 'admin' : kind, approved: kind !== 'pending' } })
    const result = await extension.GET(req(undefined, 'GET', '/', true))
    expect(result.status).toBe(200)
    expect((await result.json()).settings).toMatchObject({
      cutoffTime: '21:00', aiReplyPrompt: kind === 'admin' ? settings.ai_reply_prompt : '',
    })
    const put = await extension.PUT(req({ aiReplyPrompt: 'change' }, 'PUT', '/', true))
    expect(put.status).toBe(kind === 'admin' ? 200 : 403)
    expect(m.save).toHaveBeenCalledTimes(kind === 'admin' ? 1 : 0)
  })
