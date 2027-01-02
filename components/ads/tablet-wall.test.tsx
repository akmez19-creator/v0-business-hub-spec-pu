import { act, type ComponentProps, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TabletWall } from './tablet-wall'
import type { TvPeriod } from '@/lib/ads/tv-period'

vi.mock('@/components/ui/dialog', () => {
  const box = ({ children }: { children: ReactNode }) => <div>{children}</div>
  return { Dialog: box, DialogContent: box, DialogDescription: box, DialogTitle: box }
})
vi.mock('@/components/ui/product-thumb', () => ({ ProductThumb: () => null }))
vi.mock('./tv-rules-cat', () => ({ TvRulesCat: () => null }))
vi.mock('./tv-purchase-tests', () => ({ TvPurchaseTests: () => null }))

// The project runs Vitest in Node. Give React a small event target tree so the
// real buttons, selection state and confirmation handlers run without a browser.
class Element extends EventTarget {
  nodeType = 1
  parentNode: Element | null = null
  children: Element[] = []
  attrs = new Map<string, string>()
  style = {}
  options: Element[] = []
  value = ''
  private content = ''
  constructor(readonly nodeName: string) { super() }
  get tagName() { return this.nodeName }
  get ownerDocument() { return document }
  get textContent(): string { return this.content + this.children.map(c => c.textContent).join('') }
  set textContent(value: string) { this.content = value; this.children = [] }
  setAttribute(key: string, value: string) { this.attrs.set(key, String(value)) }
  removeAttribute(key: string) { this.attrs.delete(key) }
  appendChild(child: Element) { this.insertBefore(child, null) }
  insertBefore(child: Element, before: Element | null) {
    child.parentNode?.removeChild(child)
    child.parentNode = this
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child)
  }
  removeChild(child: Element) {
    child.parentNode = null
    this.children.splice(this.children.indexOf(child), 1)
  }
  find(name: string): Element | undefined {
    if (this.attrs.get('aria-label') === name || (this.tagName === 'BUTTON' && this.textContent.trim() === name)) return this
    for (const child of this.children) {
      const found = child.find(name)
      if (found) return found
    }
  }
}
let host: Element
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }))
  const createElement = (tag: string) => new Element(tag.toUpperCase())
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    nodeType: 9, defaultView: window, activeElement: null, createElement,
    createElementNS: (_: string, tag: string) => createElement(tag),
    createTextNode: (text: string) => Object.assign(new Element('#text'), { nodeType: 3, textContent: text }),
  }))
  host = createElement('div')
  root = createRoot(host as unknown as HTMLElement)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
async function click(name: string) {
  const target = host.find(name)
  expect(target, name).toBeDefined()
  expect(target!.attrs.has('disabled'), name).toBe(false)
  await act(async () => {
    host.dispatchEvent(Object.defineProperty(new Event('click', { bubbles: true }), 'target', { value: target }))
  })
}

type Props = ComponentProps<typeof TabletWall>
function fixture(period: TvPeriod): Props {
  const item: Props['items'][number] = {
    key: 'fan', productName: 'Car Seat Fan', totalSpend: 2, clients: 7, cac: 16, isUnlinked: false,
    rank: 1, zone: 'green', ending: null, off: true, priority: -1, stalled: null, edits: [],
    campaigns: [{
      id: '78', name: 'Fan ad', accountId: 'act_1', accountName: 'MBM', status: 'PAUSED', spend: '2', revenue: null,
      lifetime_budget: '6500', budget_remaining: '1000', stop_time: '2027-01-08T12:00:00Z',
      daysLeft: 6, learning: null, locked: false,
    }],
  }
  const zero = { clients: 0, count: 0 }
  return {
    board: {
      version: 'v2', period, showTodayOnly: period.kind === 'today', onPeriodChange: vi.fn(),
      groups: [item], campaignCount: 1, campaignsWithSpendCount: 1, activeCampaigns: 0, totalSpend: 2,
      totalBalanceOwed: 0, riders: [], countdown: 30, lastRefresh: new Date(), refreshing: false,
      formatSpend: String, formatUsd: String, formatCountdown: String, formatLastRefresh: String,
      onRefresh: vi.fn(), onExit: vi.fn(),
    },
    items: [item], totalClients: 7, average: 16, up: 0, down: 0,
    zones: { green: { count: 1, clients: 7 }, yellow: zero, red: zero, none: zero },
    riders: null, edits: null, attribution: null, snapshot: vi.fn(), ending: 0,
    actions: { busy: false, recordBudget: vi.fn(), refresh: vi.fn(), dialog: null,
      extend: vi.fn(), extendEnding: vi.fn(), toggle: vi.fn(), boost: vi.fn(), cap: vi.fn() },
  }
}
const render = (props: Props) => act(async () => { root.render(<TabletWall {...props} />) })
const periods: TvPeriod[] = [
  { kind: 'today' }, { kind: 'yesterday' }, { kind: 'last_7d' }, { kind: 'this_month' }, { kind: 'all' },
  { kind: 'day', date: '2026-12-24' }, { kind: 'month', month: '2026-11' },
]
const controls = ['Add budget', 'Extend · +4 days', '+20%', '+50%', '−10%', 'OPT · $1.25/day', 'OPT2 · $2/day', 'Cost cap $', 'Resume']

it.each(periods)('edits the confirmed campaign without changing the $kind report', async period => {
  const props = fixture(period)
  await render(props)
  await click('Car Seat Fan: campaign details')
  for (const label of controls) expect(host.find(label)?.attrs.has('disabled'), label).toBe(false)
  expect(host.textContent).toContain('7 clients')
  await click('Resume')
  expect(props.actions.toggle).not.toHaveBeenCalled()
  await click('Confirm')
  expect(props.actions.toggle).toHaveBeenCalledExactlyOnceWith('78', 'PAUSED')
  await click('+20%')
  expect(props.actions.boost).not.toHaveBeenCalled()
  await click('Confirm')
  expect(props.actions.boost).toHaveBeenCalledExactlyOnceWith('78', 20)
  await click('Extend · +4 days')
  expect(props.actions.extend).toHaveBeenCalledExactlyOnceWith(props.items[0].campaigns[0])
  expect(props.board.onPeriodChange).not.toHaveBeenCalled()
})

it.each(['today', 'last_7d'] as const)('preserves the %s ranking through an exact budget review', async kind => {
  const props = fixture({ kind })
  const fan = props.items[0]
  props.items.unshift({ ...fan, key: 'lamp', productName: 'Desk Lamp', clients: 1, cac: 12,
    campaigns: [{ ...fan.campaigns[0], id: '82', name: 'Lamp ad' }] })
  await render(props)
  const fanFirst = () => host.textContent.indexOf('Car Seat Fan') < host.textContent.indexOf('Desk Lamp')
  expect(fanFirst()).toBe(false)
  const target = host.find('Rank products by')!
  target.value = 'clients'
  await act(async () => {
    host.dispatchEvent(Object.defineProperty(new Event('change', { bubbles: true }), 'target', { value: target }))
  })
  expect(fanFirst()).toBe(true)
  await click('Car Seat Fan: campaign details')
  await click('Add budget')
  await click('$5')
  await click('Review increase')
  expect(host.textContent).toContain('$70.00')
  expect(host.find('Confirm +$5.00')?.attrs.has('disabled')).toBe(false)
  await click('Close budget')
  await click('Close product')
  expect(fanFirst()).toBe(true)
  expect(props.actions.recordBudget).not.toHaveBeenCalled()
  expect(props.board.onPeriodChange).not.toHaveBeenCalled()
})

it.each(['stale', 'unmatched'])('keeps the results but prevents writes when a campaign is %s', async reason => {
  const props = fixture({ kind: 'last_7d' })
  await render(props)
  await click('Car Seat Fan: campaign details')
  await click('+20%')
  if (reason === 'stale') props.board.blockEdits = true
  else props.items[0].campaigns[0].controlsUnavailable = true
  await render(props)
  expect(host.textContent).toContain('7 clients')
  for (const label of [...controls, 'Confirm']) expect(host.find(label)?.attrs.has('disabled'), label).not.toBe(false)
  expect(props.actions.boost).not.toHaveBeenCalled()
})

it.each([{ controlsUnavailable: true }, { accountId: 'act_2' }])('locks an open amount review if the campaign stops matching (%o)', async change => {
  const props = fixture({ kind: 'yesterday' })
  await render(props)
  await click('Car Seat Fan: campaign details')
  await click('Add budget')
  await click('$5')
  await click('Review increase')
  expect(host.find('Confirm +$5.00')?.attrs.has('disabled')).toBe(false)
  const item = props.items[0]
  item.campaigns = item.campaigns.map(c => ({ ...c, ...change }))
  await render(props)
  expect(host.find('Confirm +$5.00')?.attrs.has('disabled')).not.toBe(false)
  expect(props.actions.recordBudget).not.toHaveBeenCalled()
})
