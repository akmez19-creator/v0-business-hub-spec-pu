import { describe, expect, it } from 'vitest'
import { isOrderConfirmationMessage } from '@/lib/inbox/assist-prompt'
import { quotePair } from '@/lib/orders/quick-pair'
import {
  applyAssistResult, beginAnotherOrder, changeOrderOperation, completeSend,
  newLeadSession, orderReply, pairSendBlock, type LeadSession, type OrderOperation,
} from './inbox-session'
import { initialPairQuantity, paidLabel, pairMessage, pairReceipt, type PairDraft } from './quick-pair'

const tray = { id: 'tray', name: 'Ice tray', price: 0, bundle_prices: { 3: 475 } }
const funnel = { id: 'funnel', name: 'Funnel', price: 475, is_b1g1: true }
const products = [tray, funnel]
const day = '2027-01-05'
const pair: PairDraft = { requestId: 'root', firstQty: 2, second: { productId: funnel.id, qty: 1 } }
const picks = [{ productId: tray.id, qty: pair.firstQty }, pair.second]
const first = { id: pair.requestId, products: tray.name, url: 'https://example.test/reply/a' }
const second = { id: 'child', products: funnel.name, url: 'https://example.test/reply/b' }
const response = {
  entryCount: 2, deliveryDate: day, orderIds: [second.id, first.id], proformaLinks: [second, first],
}

function quote() {
  const q = quotePair(products, picks)
  if ('error' in q) throw new Error(q.error)
  return q
}
function savedPair() {
  const receipt = pairReceipt(response, pair.requestId, day, quote(), products)
  if (!receipt) throw new Error('Missing test receipts')
  return { proformaLink: null, pair: receipt }
}

const openPair = (state: LeadSession = newLeadSession()) =>
  changeOrderOperation(state, op => ({ ...op, business: 'MBM', pair }))
const saved = (state = openPair()) =>
  changeOrderOperation(state, op => ({ ...op, pair: undefined, created: savedPair() }))

describe('Quick order paid quantities and receipts', () => {
  it('converts an existing piece count to paid sets once and asks the agent to resolve a partial set', () => {
    expect([1, 2, 3, 4, 6].map(qty => initialPairQuantity(tray, qty))).toEqual([1, 0, 1, 0, 2])
    expect(initialPairQuantity(funnel, 2)).toBe(2)
    expect(paidLabel(tray, 2)).toBe('2 × set of 3 (6 pieces)')
    expect(paidLabel(funnel, 1)).toMatch(/1 × buy 1 get 1 free/i)
    const single = { id: 'fan', name: 'Fan', price: 875 }
    expect(paidLabel(single, 1)).toBe('1 unit')
    expect(paidLabel(single, 2)).toBe('2 units')
  })

  it('refuses the same product under a second catalogue ID', () => {
    expect(quotePair([tray, { ...funnel, name: '  ICE TRAY ' }], picks)).toHaveProperty('error')
  })

  it('matches reordered response links by product and includes both paid amounts, the combined total and no time promise', () => {
    const result = savedPair()
    expect(result.pair.lines.map(line => [line.productId, line.qty, line.amount, line.url])).toEqual([
      [tray.id, 2, 950, first.url], [funnel.id, 1, 475, second.url],
    ])
    const message = pairMessage(result.pair)
    expect(message).toContain('Tue 5 Jan')
    expect(message).toContain('Ice tray · 2 × set of 3 (6 pieces) · Rs 950\n' + first.url)
    expect(message).toContain('Funnel · 1 × buy 1 get 1 free · Rs 475\n' + second.url)
    expect(message).toContain('Rs 1,425')
    expect(message).toContain('The rider will call you before delivery.')
    expect(message).not.toMatch(/\d+:\d{2}|\d+\s*(?:am|pm)\b/i)
    expect(isOrderConfirmationMessage(message)).toBe(true)
  })

  it('requires both links, matching products, two different order IDs, the expected root and the selected date', () => {
    const mismatches: Parameters<typeof pairReceipt>[0][] = [
      {}, { ...response, entryCount: 1 }, { ...response, deliveryDate: '2027-01-06' },
      { ...response, orderIds: [first.id] }, { ...response, orderIds: [first.id, first.id] },
      { ...response, orderIds: [first.id, 'other'] }, { ...response, proformaLinks: [first] },
      { ...response, proformaLinks: [first, { ...second, id: first.id }] },
      { ...response, proformaLinks: [first, { ...second, url: first.url }] },
      { ...response, proformaLinks: [first, { ...second, url: '' }] },
      { ...response, proformaLinks: [first, { ...second, products: first.products }] },
      { ...response, proformaLinks: [{ ...first, id: second.id }, { ...second, id: first.id }] },
    ]
    for (const result of mismatches) expect(pairReceipt(result, pair.requestId, day, quote(), products)).toBeNull()
    expect(pairReceipt(response, 'another-request', day, quote(), products)).toBeNull()
    expect(pairReceipt(response, pair.requestId, day, quote(), [tray])).toBeNull()
    expect(pairReceipt(response, pair.requestId, day, { lines: [quote().lines[0]], total: 950 }, products)).toBeNull()
  })
})

describe('Lead Desk two-product draft and send safeguards', () => {
  it('drops a single-item suggestion and rejects a late model result even after the second line is cancelled', () => {
    const initial = newLeadSession()
    const old: LeadSession = {
      ...initial, assistRequest: 7, assisting: true, draft: 'One product confirmed', draftOrigin: 'ai',
      order: { ...initial.order, productId: tray.id, qty: 6 },
    }
    const active = openPair(old)
    expect(active).toMatchObject({ assistRequest: 0, assisting: false, draft: '', draftVersion: 1, sending: false })
    const late = { success: true, reply: 'Wrong order', order: { ...old.order, productId: 'other', qty: 3 } }
    expect(applyAssistResult(active, 7, 0, true, late)).toBe(active)
    const cancelled = changeOrderOperation(active, op => ({ ...op, pair: undefined }))
    expect(applyAssistResult(cancelled, 7, 0, true, late)).toBe(cancelled)
    expect(cancelled.order).toEqual(old.order)
    expect(cancelled.orderOperation.created).toBeNull()
    expect(old.draft).toBe('One product confirmed')
    expect(old.orderOperation.pair).toBeUndefined()
  })

  it('protects a manual reply and the selection from redrafting both before and after saving', () => {
    const active = openPair({ ...newLeadSession(), draft: 'Which colour?', draftTouched: true })
    for (const state of [active, saved(active)]) {
      const result = applyAssistResult({ ...state, assistRequest: 8, assisting: true }, 8, 0, true,
        { success: true, reply: 'Confirmed', order: { ...state.order, productId: 'other' } })
      expect(result).toMatchObject({ assisting: false, draft: 'Which colour?', order: state.order, orderOperation: state.orderOperation })
      expect(orderReply(result, savedPair())).toBe(result)
    }
  })

  it('blocks implicit creation, mixed amendments and every reply during a pending or unverified save', () => {
    const operation = openPair().orderOperation
    expect(pairSendBlock(operation, false, false, 'Which day?')).toBeNull()
    expect(pairSendBlock(operation, true, false, 'Confirmed')).toBeTruthy()
    expect(pairSendBlock(operation, false, true, 'Noted')).toBeTruthy()
    for (const block of [{ saving: true }, { pairUnverified: true }]) {
      const pending: OrderOperation = { ...operation, ...block }
      expect(pairSendBlock(pending, false, false, 'Hello')).toBeTruthy()
      expect(pairSendBlock(pending, true, false, 'Confirmed')).toBeTruthy()
      expect(beginAnotherOrder(pending)).toBe(pending)
    }
  })

  it('generates an editable draft only after saving, never sends it, and refuses an incomplete confirmation', () => {
    const state = saved()
    expect(state.draft).toBe('')
    const prepared = orderReply(state, savedPair())
    expect(prepared).toMatchObject({ draftOrigin: 'order', draftTouched: true, sending: false, draftVersion: 1 })
    for (const link of [first.url, second.url]) {
      const edited = prepared.draft.replace(link, '')
      expect(pairSendBlock(prepared.orderOperation, isOrderConfirmationMessage(edited), false, edited)).toBeTruthy()
    }
    expect(pairSendBlock(prepared.orderOperation, true, false, prepared.draft)).toBeNull()
    expect(pairSendBlock(prepared.orderOperation, true, true, prepared.draft)).toBeTruthy()
    expect(completeSend(prepared, prepared.draft, prepared.draftVersion).orderOperation.created).toEqual(savedPair())
  })

  it('starts a fresh order without the previous pair or its stale confirmation and preserves agent text', () => {
    const prepared = orderReply(saved(), savedPair())
    const next = changeOrderOperation(prepared, beginAnotherOrder)
    expect(next.draft).toBe('')
    expect(next.orderOperation).toEqual({ business: 'MBM', saving: false, previousCreated: savedPair(), created: null })
    const manual = { ...prepared, draft: 'A separate question', draftOrigin: 'manual' as const }
    expect(changeOrderOperation(manual, beginAnotherOrder).draft).toBe(manual.draft)
    const busy = { ...prepared.orderOperation, saving: true }
    expect(beginAnotherOrder(busy)).toBe(busy)
  })

  it('leaves the ordinary one-product confirmation path available', () => {
    const initial = newLeadSession()
    expect(pairSendBlock(initial.orderOperation, true, false, 'Confirmed')).toBeNull()
    expect(orderReply(initial, { proformaLink: first.url }).draft).toBe('Here is your order confirmation: ' + first.url)
    expect(orderReply(initial, { proformaLink: null })).toBe(initial)
  })

  it('blocks a premature promise, repeated receipts and old links creating a new order', () => {
    expect(pairSendBlock(openPair().orderOperation, false, false, 'Your order is confirmed')).toBeTruthy()
    const ready = orderReply(saved(), savedPair())
    expect(pairSendBlock(ready.orderOperation, true, false, ready.draft + ' ' + first.url)).toBeTruthy()
    expect(pairSendBlock(beginAnotherOrder(ready.orderOperation), true, false, 'Hello! ' + ready.draft)).toBeTruthy()
  })
})

it('removes an obsolete AI exchange link on a count correction while respecting staff edits', () => {
  const state = newLeadSession()
  state.order = { ...state.order, salesType: 'exchange', sourceDeliveryId: 'original', notes: 'Staff notes' }
  state.orderTouched = { sourceDeliveryId: true, notes: true }
  state.aiOrder = { ...state.order }
  const reply = { success: true, reply: 'Two in total?', replyOnly: true, quantityCorrection: true }
  const next = applyAssistResult(state, 0, 0, false, reply)
  expect(next.order).toMatchObject({ salesType: 'sale', sourceDeliveryId: null, notes: 'Staff notes' })
  expect(next.aiOrder).toBeNull()
  expect(next.orderTouched.sourceDeliveryId).toBe(false)
  expect(state.order.sourceDeliveryId).toBe('original')
  const manual = { ...state, orderTouched: { ...state.orderTouched, salesType: true } }
  expect(applyAssistResult(manual, 0, 0, false, reply).order).toEqual(manual.order)
  const sale = { ...state.order, salesType: 'sale' as const, sourceDeliveryId: null }
  expect(applyAssistResult(state, 0, 0, false, { success: true, order: sale }).order.sourceDeliveryId).toBeNull()
})
