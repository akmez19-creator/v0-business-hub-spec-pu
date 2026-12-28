import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { AdminModuleBrowser } from '@/components/dashboard/admin-module-home'
import { getAdminNavigationDestinations } from '@/components/dashboard/admin-navigation-model'
import DashboardLayout from '../layout'
import InboxPage from './page'

const { auth, profile, phone, inbox, pulse, dashboard } = vi.hoisted(() => ({
  auth: vi.fn(), profile: vi.fn(), phone: vi.fn(), inbox: vi.fn(), pulse: vi.fn(), dashboard: vi.fn(),
}))
const hold=vi.hoisted(()=>vi.fn())
vi.mock('@/lib/mega-ai/case',()=>({caseThread:hold}))
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@/lib/admin-account-panel/server', () => ({ phoneContext: phone }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: auth }, from: () => ({
    select: () => ({ eq: () => ({ single: profile, maybeSingle: profile }) }),
  }) }),
}))
vi.mock('@/lib/inbox/delivery-conversation', () => ({ loadDeliveryConversation: async () => ({ sample: true }) }))
vi.mock('@/components/inbox/inbox-workspace', () => ({ InboxWorkspace: inbox }))
vi.mock('@/components/inbox/ai-pulse-strip', () => ({ AiPulseStrip: pulse }))
vi.mock('@/components/dashboard/dashboard-workspace', () => ({ DashboardWorkspace: dashboard }))

const user = { id: 'test', email: 'staff@example.test' }
const admin = { role: 'admin', approved: true, name: 'Staff' }
const renderInbox = async () => renderToStaticMarkup(await InboxPage({ searchParams: Promise.resolve({ delivery: 'example' }) }))
const renderLayout = async () => renderToStaticMarkup(await DashboardLayout({ children: null }))
beforeEach(() => {
  vi.resetAllMocks()
  auth.mockResolvedValue({ data: { user } })
  profile.mockResolvedValue({ data: admin })
  phone.mockResolvedValue(null)
  pulse.mockReturnValue('Private AI overview')
  inbox.mockReturnValue('Customer conversations')
  dashboard.mockReturnValue('Workspace')
})

it('resolves the hold link on the server only for an admin in their own session',async()=>{
  const visit=async()=>renderToStaticMarkup(await InboxPage({searchParams:Promise.resolve({hold:'19'})}))
  hold.mockResolvedValue('scoped-key')
  profile.mockResolvedValueOnce({data:{role:'manager',approved:true}})
  await visit()
  expect(hold).not.toHaveBeenCalled()
  await visit()
  expect(hold).toHaveBeenCalledExactlyOnceWith('test','19')
  expect(inbox.mock.calls.at(-1)?.[0].holdThread).toBe('scoped-key')
})

it('shows both controls and the overview only for an approved administrator in their own session', async () => {
  const html = await renderInbox()
  expect(html).toMatch(/AI instructions/)
  expect(html).toContain('Autopilot')
  expect(html).toContain('Private AI overview')
  expect(inbox.mock.calls[0][0].showAiManagement).toBe(true)
  await renderLayout()
  expect(dashboard.mock.calls[0][0].showAiManagement).toBe(true)
})

it.each(['manager', 'marketing_agent', 'marketing_back_office', 'marketing_front_office', 'rider',
  'contractor', 'storekeeper', 'pending', 'support', 'phone', 'profile-error', 'auth-error', 'no-profile', 'signed-out'])(
  'hides controls and never mounts the privileged polling strip for %s', async kind => {
    if (kind === 'phone') phone.mockResolvedValue({ targetId: 'test' })
    else if (kind === 'support') auth.mockResolvedValue({ data: { user: { ...user, app_metadata: { support_view: 'test' } } } })
    else if (kind === 'pending') profile.mockResolvedValue({ data: { ...admin, approved: false } })
    else if (kind === 'profile-error') profile.mockResolvedValue({ data: admin, error: new Error() })
    else if (kind === 'auth-error') auth.mockResolvedValue({ data: { user }, error: new Error() })
    else if (kind === 'no-profile') profile.mockResolvedValue({ data: null })
    else if (kind === 'signed-out') auth.mockResolvedValue({ data: { user: null } })
    else profile.mockResolvedValue({ data: { ...admin, role: kind } })

    const html = await renderInbox()
    expect(html).not.toMatch(/AI instructions|Autopilot|Private AI overview/)
    expect(pulse).not.toHaveBeenCalled()
    expect(inbox.mock.calls[0][0].showAiManagement).toBe(false)
    if (kind === 'manager' || kind === 'marketing_agent') {
      expect(html).toContain('Confirmation calls')
      expect(html).toContain('Customer conversations')
      expect(inbox.mock.calls[0][0]).toMatchObject({
        viewer: { id: user.id, canReviewMessenger: true }, deliveryConversation: { sample: true },
      })
    }
    if (!['signed-out', 'no-profile', 'rider', 'contractor', 'storekeeper'].includes(kind)) {
      await renderLayout()
      expect(dashboard.mock.calls[0][0].showAiManagement).toBe(false)
    }
  })

it.each(['AI Agent', 'AI vs Agents', 'Mega AI'])('finds only one workspace via %s and none without access', query => {
  for (const granted of [true, false]) {
    const destinations = getAdminNavigationDestinations(false, granted)
    const html = renderToStaticMarkup(<AdminModuleBrowser destinations={destinations} query={query}/>)
    expect(html.match(/href="\/dashboard\/mega-ai"/g) ?? []).toHaveLength(granted ? 1 : 0)
    expect(html).not.toMatch(/href="\/dashboard\/(ai-agent|reply-audit)"/)
  }
})
