import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import AgentPage from '@/app/dashboard/ai-agent/page'
import AuditPage from '@/app/dashboard/reply-audit/page'
import { AgentView, AuditView } from './ai-workspace-views'

const { user, profile, phone, pathname, replace, actions, audits, fixes, feed, swr } = vi.hoisted(() => ({
  user: vi.fn(), profile: vi.fn(), phone: vi.fn(), pathname: vi.fn(), replace: vi.fn(),
  actions: vi.fn(), audits: vi.fn(), fixes: vi.fn(), feed: vi.fn(), swr: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  redirect: (href: string) => { throw new Error('redirect ' + href) },
  usePathname: pathname, useRouter: () => ({ replace }),
}))
vi.mock('@/lib/admin-account-panel/server', () => ({ phoneContext: phone }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: user }, from: () => ({ select: () => ({ eq: () => ({ single: profile }) }) }) }),
}))
vi.mock('@/lib/inbox-ai-agent/console-data', async original => ({
  ...await original<typeof import('@/lib/inbox-ai-agent/console-data')>(), loadConsoleData: actions,
}))
vi.mock('@/lib/inbox/reply-audit-store', () => ({ loadReplyAudits: audits }))
vi.mock('@/lib/inbox/reply-review-store', () => ({ loadLatestAdvice: async () => null }))
vi.mock('@/lib/inbox/reply-audit-fixes', () => ({ applyShippedFixes: fixes }))
vi.mock('./ai-agent/feed', () => ({ Feed: feed }))
vi.mock('swr', () => ({ default: swr }))

const params = { days: '7', agent: 'sample', state: 'open', origin: 'manual',
  decision: 'held', business: 'MBM', channel: 'whatsapp', flagged: '1', view: 'other', unknown: 'other' }
const searchParams = Promise.resolve(params)
beforeEach(() => {
  vi.resetAllMocks()
  user.mockResolvedValue({ data: { user: { id: 'test' } } })
  profile.mockResolvedValue({ data: { role: 'admin', approved: true } })
  phone.mockResolvedValue(null)
  pathname.mockReturnValue('/dashboard/mega-ai')
  actions.mockResolvedValue(null)
  audits.mockResolvedValue({ rows: [], agents: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], productNames: {} })
  fixes.mockResolvedValue({})
  swr.mockReturnValue({})
  feed.mockReturnValue(null)
})

it('moves approved admin bookmarks with only supported filters before any data load', async () => {
  await expect(AgentPage({ searchParams })).rejects.toThrow('redirect /dashboard/mega-ai?view=agent&decision=held&business=MBM&channel=whatsapp&flagged=1')
  await expect(AuditPage({ searchParams })).rejects.toThrow('redirect /dashboard/mega-ai?view=audit&days=7&agent=sample&origin=manual&state=open')
  expect(actions).not.toHaveBeenCalled()
  expect(audits).not.toHaveBeenCalled()
  expect(fixes).not.toHaveBeenCalled()
})

it('drops invalid and repeated filters, keeps the view fixed and escapes values', async () => {
  const searchParams = Promise.resolve({ decision: ['sent', 'held'], flagged: '2', view: 'agent', agent: 'x&view=other', state: 'bad' })
  await expect(AgentPage({ searchParams })).rejects.toThrow(/^redirect \/dashboard\/mega-ai\?view=agent$/)
  await expect(AuditPage({ searchParams })).rejects.toThrow(/^redirect \/dashboard\/mega-ai\?view=audit&agent=x%26view%3Dother$/)
})

it.each(['pending', 'manager', 'rider', 'signed out', 'phone', 'support'])('blocks %s before any operational reads or actions', async kind => {
  if (kind === 'signed out') user.mockResolvedValue({ data: { user: null } })
  else if (kind === 'phone') phone.mockResolvedValue({ role: 'admin' })
  else if (kind === 'support') user.mockResolvedValue({ data: { user: { id: 'test', app_metadata: { support_view: 'test' } } } })
  else profile.mockResolvedValue({ data: { role: kind === 'pending' ? 'admin' : kind, approved: kind !== 'pending' } })
  for (const page of [AgentPage, AuditPage]) {
    await expect(page({ searchParams })).rejects.toThrow(kind === 'signed out' ? 'redirect /auth/login' : /^redirect \/dashboard$/)
  }
  expect(actions).not.toHaveBeenCalled()
  expect(audits).not.toHaveBeenCalled()
  expect(fixes).not.toHaveBeenCalled()
})

it('keeps workspace filters in the selected view and the original console API', async () => {
  const path = '/dashboard/mega-ai'
  const agent = renderToStaticMarkup(await AgentView({ params }))
  expect(agent).toContain('AI instructions')
  expect(agent).toContain('Autopilot')
  expect(actions).toHaveBeenCalledWith({ decision: 'held', business: 'MBM', channel: 'whatsapp', flagged: true })
  expect(swr.mock.calls[0][0]).toBe('/api/inbox/ai-agent?decision=held&business=MBM&channel=whatsapp&flagged=1')
  const change = feed.mock.calls[0][0].onFilters
  change({ decision: 'sent', business: null, channel: null, flagged: false })
  expect(replace).toHaveBeenCalledWith(path + '?view=agent&decision=sent', { scroll: false })
  change({ decision: null, business: null, channel: null, flagged: false })
  expect(replace).toHaveBeenLastCalledWith(path + '?view=agent', { scroll: false })
  const html = renderToStaticMarkup(await AuditView({ params }))
  expect(audits).toHaveBeenCalledWith(expect.objectContaining({ userId: 'sample' }))
  expect(fixes).toHaveBeenCalledTimes(1)
  const links = [...html.matchAll(/href="([^"]+)"/g)].map(match => match[1].replaceAll('&amp;', '&'))
  const base = '/dashboard/mega-ai?view=audit&'
  expect(links).toContain(base + 'days=7&agent=sample&origin=manual&state=solved')
  expect(links).toContain(base + 'days=7&agent=b&origin=manual&state=open')
  expect(links).toContain(base + 'days=14&agent=sample&origin=manual&state=open')
  expect(links).toContain(base + 'days=7&agent=sample&origin=ai&state=open')
})
