import { Children, isValidElement, type ComponentProps, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Button } from '@/components/ui/button'
import { OrderProductSelect } from './order-product-select'
import { EMPTY_ORDER, QuickOrderPanel, type QuickOrderController } from './quick-order-panel'
import type { OpenOrder } from './use-customer-record'

const tray = { id: 'tray', name: 'Ice tray', price: 0, bundle_prices: { 3: 475 } }
const funnel = { id: 'funnel', name: 'Funnel', price: 475, is_b1g1: true }
const solar = { id: 'solar', name: 'Solar Powered LED Wall Light - Set of 3', price: 875, bundle_prices: { 2: 1500 } }
const day = '2027-01-05'
const received = '2027-01-04T06:00:00Z'
const catalogue = {
  products: [tray, funnel, solar], regions: ['Stanley'],
  settings: { pageMappings: [{ match: 'Example', code: 'MBM' }] },
}
const lookup = { openOrders: [] as OpenOrder[], checking: false }
vi.mock('swr', () => ({
  default: (key: string | null) => key === '/api/extension' ? { data: catalogue } : {
    data: key ? { found: false, openOrders: lookup.openOrders } : undefined,
    isValidating: lookup.checking, mutate: async () => {},
  },
}))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))

const post = vi.fn<typeof fetch>()
beforeEach(() => {
  vi.setSystemTime(new Date(received))
  lookup.openOrders = []
  lookup.checking = false
  vi.spyOn(globalThis, 'fetch').mockImplementation(post.mockReset())
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

type Panel = ComponentProps<typeof QuickOrderPanel>
type Action = { disabled?: boolean; onClick: () => void }
type Picker = ComponentProps<typeof OrderProductSelect>

// Exercise the panel's own event handlers without a browser or a transport.
// Review during the render lets React retain hook state for its second pass.
function fixture() {
  const controller = { current: null as QuickOrderController | null }
  const props: Panel = {
    thread: {
      key: 'whatsapp:test', channel: 'whatsapp', nativeId: 'test', name: 'Example Customer',
      snippet: '', updatedAt: received, unreadCount: 0, outsideWindow: false, source: 'Example',
      pageId: null, recipientId: '50000001', adId: 'ad', adName: tray.name, product: tray.name,
      productId: tray.id, productCategory: null, productSource: 'ad', campaignId: null,
      campaignName: null, campaignActive: false, stage: 'new', messageCount: 1,
    },
    customerMessages: [{ fromBusiness: false, text: 'Two sets and one funnel offer', createdAt: received }],
    operation: { saving: false, created: null, previousCreated: null, business: 'MBM' },
    draft: { ...EMPTY_ORDER, customerName: 'Example Customer', contact1: '50000001', region: 'Stanley', qty: 6, deliveryDate: day },
    controller, aiPending: false, messageText: '', onPrefill: vi.fn(), onOrderCreated: vi.fn(),
    onChange: next => { props.draft = next },
    onOperationChange: change => { props.operation = change(props.operation) },
  }

  function render(review = false, afterReview?: () => void, chooseSet?: string) {
    const buttons = new Map<string, Action>()
    const pickers = new Map<string, Picker>()
    function visit(children: ReactNode) {
      Children.forEach(children, child => {
        if (!isValidElement<{ children?: ReactNode }>(child)) return
        if (child.type === Button) {
          const label = Children.toArray(child.props.children).filter(c => typeof c === 'string').join('').trim()
          buttons.set(label, child.props as Action)
        } else if (child.type === OrderProductSelect) {
          const picker = child.props as Picker
          pickers.set(picker.id, picker)
        }
        visit(child.props.children)
      })
    }
    function PanelRender() {
      const tree = QuickOrderPanel(props)
      buttons.clear()
      pickers.clear()
      visit(tree)
      if (chooseSet) {
        const button = buttons.get(chooseSet)
        if (!button || button.disabled) throw Error('Set choice is unavailable')
        chooseSet = undefined
        button.onClick()
      }
      if (review) {
        review = false
        const button = buttons.get('Review both products')
        if (!button || button.disabled) throw Error('Review is unavailable')
        button.onClick()
        afterReview?.()
      }
      return tree
    }
    const html = renderToStaticMarkup(<PanelRender />)
    return { html, buttons, pickers }
  }

  function selectBoth() {
    render().pickers.get('qo-product')!.onChange(tray.id)
    render().buttons.get('Add another product')!.onClick()
    const first = render()
    expect(first.pickers.get('qo-product')).toMatchObject({ value: tray.id, disabled: true })
    expect(first.pickers.get('qo-second')?.products).toEqual([funnel, solar])
    expect(first.buttons.get('Review both products')?.disabled).toBe(true)
    first.pickers.get('qo-second')!.onChange(funnel.id)
  }

  return { props, controller, render, selectBoth }
}

describe('two-product Quick order panel', () => {
  it('quotes paid sets and offers, requires review, and never lets Send create a pair', async () => {
    const { selectBoth, render, controller } = fixture()
    selectBoth()
    const preview = render()
    expect(preview.html).toContain('2 × set of 3 (6 pieces)')
    expect(preview.html).toContain('1 × buy 1 get 1 free')
    expect(preview.html).toContain('Rs 1,425')
    expect(preview.buttons.has('Save both products')).toBe(false)
    expect(render(true).buttons.get('Save both products')?.disabled).toBe(false)
    expect(controller.current?.readyToCreate).toBe(false)
    expect(await controller.current!.submit()).toMatchObject({ ok: false })
    expect(post).not.toHaveBeenCalled()
  })

  it('requires a new review for an edit even when the message timestamp is unchanged', () => {
    const { selectBoth, render, props } = fixture()
    selectBoth()
    const changed = render(true, () => {
      props.customerMessages = [{ fromBusiness: false, text: 'Actually, only one set', createdAt: received }]
    })
    expect(changed.buttons.has('Save both products')).toBe(false)
    expect(changed.buttons.has('Review both products')).toBe(true)
    expect(post).not.toHaveBeenCalled()
  })

  it('blocks an unresolved lookup or a newly discovered open order without amending it', () => {
    const { selectBoth, render, controller } = fixture()
    selectBoth()
    lookup.checking = true
    expect(render().buttons.get('Review both products')?.disabled).toBe(true)
    expect(controller.current?.missing).toContain('a successful open order check')
    lookup.checking = false
    lookup.openOrders.push({
      id: 'existing', products: tray.name, qty: 1, amount: 475, deliveryDate: day, createdAt: received,
      status: 'pending', agent: null, customerName: 'Example Customer', contact2: null,
      locality: 'Stanley', notes: null, business: 'MBM', parentDeliveryId: null,
    })
    expect(render().buttons.get('Review both products')?.disabled).toBe(true)
    expect(controller.current?.missing.join(' ')).toMatch(/existing order/)
    expect(controller.current?.pendingAmendments).toEqual([])
    expect(post).not.toHaveBeenCalled()
  })

  it('saves the reviewed pair once, shows both receipts and protects the existing reply', async () => {
    const { selectBoth, render, props } = fixture()
    selectBoth()
    const root = props.operation.pair!.requestId
    post.mockResolvedValueOnce(Response.json({
      success: true, entryCount: 2, orderIds: [root, 'child'], deliveryDate: day,
      proformaLinks: [
        { id: 'child', products: funnel.name, url: 'https://example.test/reply/b' },
        { id: root, products: tray.name, url: 'https://example.test/reply/a' },
      ],
    }))
    const save = render(true).buttons.get('Save both products')!
    save.onClick()
    save.onClick()
    expect(props.operation.saving).toBe(true)
    await vi.waitFor(() => expect(props.operation.saving).toBe(false))
    expect(post).toHaveBeenCalledTimes(1)
    const [url, init] = post.mock.calls[0]
    expect([url, init?.method]).toEqual(['/api/extension', 'POST'])
    expect(JSON.parse(String(init?.body))).toMatchObject({
      quickPairId: root, amount: 1425, deliveryDate: day, pageCode: 'MBM', adId: 'ad', adProductId: tray.id,
      productLines: [{ productId: tray.id, qty: 2, amount: 950 }, { productId: funnel.id, qty: 1, amount: 475 }],
    })
    expect(props.onOrderCreated).toHaveBeenCalledExactlyOnceWith(props.operation.created)
    props.messageText = 'Please check the quantities.'
    const receipt = render()
    expect(receipt.html).toContain('Both products saved')
    expect(receipt.html).toContain('https://example.test/reply/a')
    expect(receipt.html).toContain('https://example.test/reply/b')
    expect(receipt.buttons.get('Use both in reply')?.disabled).toBe(true)
    expect(receipt.buttons.get('New order for this customer')?.disabled).toBe(true)
  })

  it('blocks retries and confirmation if only one receipt was returned', async () => {
    const { selectBoth, render, props } = fixture()
    selectBoth()
    post.mockResolvedValueOnce(Response.json({ success: true, entryCount: 1, deliveryDate: day }))
    render(true).buttons.get('Save both products')!.onClick()
    await vi.waitFor(() => expect(props.operation.pairUnverified).toBe(true))
    expect(props.onOrderCreated).not.toHaveBeenCalled()
    expect(props.operation.created).toBeNull()
    expect(render().buttons.get('Review both products')?.disabled).toBe(true)
    expect(post).toHaveBeenCalledTimes(1)
  })
})

it.each(['loading', 'pending approval', 'unstamped', 'undated'])('requires a verified date lookup for a single new sale (%s)', async reason => {
  const { render, controller } = fixture()
  render().pickers.get('qo-product')!.onChange(tray.id)
  lookup.checking = reason === 'loading'
  if (!lookup.checking) lookup.openOrders = [{
    id: 'one', deliveryDate: reason === 'undated' ? null : '2026-09-01',
    requestedDeliveryDate: reason === 'pending approval' ? day : null, awaitingDateValidation: reason === 'unstamped',
    products: 'Example', customerName: null, qty: 1, amount: 475, status: 'pending', business: 'MBM',
    agent: null, createdAt: received, notes: null, parentDeliveryId: null, locality: null, contact2: null,
  }]
  render()
  expect(controller.current!.readyToCreate).toBe(false)
  expect(await controller.current!.submit()).toMatchObject({ ok: false })
  expect(post).not.toHaveBeenCalled()
})

it('does not label a pending sale as the unit being returned during an exchange', async () => {
  const { props, render, controller } = fixture()
  render().pickers.get('qo-product')!.onChange(tray.id)
  props.draft.salesType = 'exchange'
  props.salesTypeConfirmed = false
  lookup.openOrders = [{
    id: 'pending', deliveryDate: day, products: tray.name, customerName: 'Example Customer',
    qty: 3, amount: 475, status: 'assigned', business: 'MBM', agent: null, createdAt: received,
    notes: null, parentDeliveryId: null, locality: 'Stanley', contact2: null,
  }]
  const panel = render()
  expect(panel.html).not.toContain('being replaced by this exchange')
  expect(panel.buttons.get('Create exchange')?.disabled).toBe(true)
  props.salesTypeConfirmed = true
  expect(render().buttons.get('Create exchange')?.disabled).toBe(false)
  props.draft.sourceDeliveryId = 'pending'
  expect(render().buttons.get('Create exchange')?.disabled).toBe(true)
  expect(await controller.current!.submit()).toMatchObject({ ok: false })
  expect(post).not.toHaveBeenCalled()
})


it('requires a choice between pieces and sets for a named offer before creating or adding an item', async () => {
  const { props, controller, render } = fixture()
  const text = 'hi can I get 3 solar light plz .the sensor detection'
  props.customerMessages = [{ fromBusiness: false, text, createdAt: received }]
  props.draft = { ...props.draft, productId: solar.id, qty: 3 }
  const before = render()
  expect(before.html).toContain('Sets of 3')
  expect(before.html).toContain('2 sets for Rs1500')
  expect(before.html).not.toContain('3 × Solar')
  expect(before.buttons.get('Add another product')?.disabled).toBe(true)
  expect(before.buttons.has('3 sets · 9 pieces · Rs 2,375')).toBe(true)
  expect(controller.current?.missing).toContain('the confirmed number of sets')
  expect(await controller.current!.submit()).toMatchObject({ ok: false })
  expect(post).not.toHaveBeenCalled()
  const selected = render(false, undefined, '1 set · 3 pieces · Rs 875')
  expect(props.draft.qty).toBe(1)
  expect(selected.html).toContain('1 × Solar Powered LED Wall Light - Set of 3 · 3 pieces')
  expect(controller.current?.missing).not.toContain('the confirmed number of sets')
  expect(post).not.toHaveBeenCalled()
  props.customerMessages = [...props.customerMessages,
    { fromBusiness: true, text: 'Do you mean 3 pieces in total (1 set) or 3 sets (9 pieces in total)?', createdAt: received },
    { fromBusiness: false, text: '3 pieces in total', createdAt: received }]
  expect(render().html).not.toContain('Check the latest set count')
  props.draft.qty = 3
  const stale = render()
  expect(stale.buttons.has('3 sets · 9 pieces · Rs 2,375')).toBe(false)
  expect(stale.buttons.has('1 set · 3 pieces · Rs 875')).toBe(true)
  expect(controller.current?.readyToCreate).toBe(false)
  expect(await controller.current!.submit()).toMatchObject({ ok: false })
  expect(post).not.toHaveBeenCalled()
  props.customerMessages = [...props.customerMessages, { fromBusiness: false, text: '3 sets please', createdAt: received }]
  props.draft.qty = 3
  expect(render().html).toContain('3 × Solar Powered LED Wall Light - Set of 3 · 9 pieces')
})
