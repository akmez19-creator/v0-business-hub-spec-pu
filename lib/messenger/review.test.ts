import { describe, expect, it } from 'vitest'
import { reviewItem, reviewRows, type MessengerReviewCandidate } from './review'
import { canReviewMessenger } from './review-access'

const sample: MessengerReviewCandidate = {
  pageId: '123456', pageName: 'Test', psid: '123400', conversationId: null, customerName: 'Test client',
  incomingAt: '2026-12-25T12:22:42Z', lastAt: '2026-12-25T12:22:42Z', latestOutbound: null,
  messageCount: 2, unreadCount: 0, product: null, adName: null,
  pending: ['Hi is this still available', 'Thanks'], notice: null, decision: 'held',
  reason: 'sales_offer_unverified', intent: null,
}
const review = (patch: Partial<MessengerReviewCandidate>) => reviewItem({ ...sample, ...patch })
describe('unanswered Messenger review', () => {
  it('shows the request before a short closing line, including a first contact', () => {
    expect(review({})).toMatchObject({ cause: 'short', preview: 'Hi is this still available', held: true })
    expect(review({ pending: ['How much?', 'Ok', '👍'] })?.preview).toBe('How much?')
    expect(review({ pending: ['Flacq', 'Yes'], latestOutbound: 'Contact number and locality for delivery please' })?.cause).toBe('short')
    expect(review({ pending: ['Need two', 'Thanks'], latestOutbound: 'That was last month.' })?.cause).toBe('short')
  })
  it('keeps routine acknowledgements closed and answers to real questions visible', () => {
    expect(review({ pending: ['Ok','Thank you'], latestOutbound: 'It arrives tomorrow.' })).toBeNull()
    expect(review({ pending: ['Yes'], latestOutbound: 'Is it for Monday?' })?.cause).toBe('waiting')
    expect(review({ decision: 'sent' })).toBeNull()
    expect(review({ pending: [] })).toBeNull()
  })
  it('shows the last customer request instead of an automated event without turning a notice into a reply', () => {
    for (const notice of ['capture','handover'] as const)
      expect(review({ notice, pending: ['I want two please'], intent: 'ready_to_order' })).toMatchObject({ cause: notice, topic: 'sales', preview: 'I want two please' })
    expect(review({ pending: ['Cancel my order', 'Thanks'] })).toMatchObject({ topic: 'orders', canSuggest: false })
    expect(review({ pending: ['My item is damaged','Thanks'] })?.topic).toBe('support')
  })
  it('uses existing job context without treating product ads as the topic', () => {
    expect(review({ pending: ['Yes how to apply', 'Need to apply for contractor'], adName: 'Nail free glue' })).toMatchObject({ topic: 'recruitment', canSuggest: false })
    expect(review({ pending: ['Yes', 'Grand port ?'], latestOutbound: 'Thanks for getting in touch about rider recruitment. Do you have your own vehicle?' })?.topic).toBe('recruitment')
    expect(review({ pending: ['How do I apply glue?'] })?.topic).not.toBe('recruitment')
    expect(review({ pending: ['Need to apply for contractor', 'Cancel my order'] })?.topic).toBe('review')
    expect(review({ pending: ['[Attachment]', 'Thanks'] })?.canSuggest).toBe(false)
  })
  it('marks verified job snapshots separately from the suggested topic', () => {
    expect(review({ recruitment: true, recruitmentCustomerReview: true, pending: ['I want 2', 'Thanks'] }))
      .toMatchObject({ recruitment: true, recruitmentCustomerReview: true, topic: 'review', canSuggest: false })
    expect(review({ recruitment: true, pending: ['Grand Port'] })).toMatchObject({ recruitment: true, canSuggest: false, topic: 'recruitment' })
    expect(review({ recruitment: true, pending: ['Grand Port'] })).not.toHaveProperty('recruitmentAnswered')
    expect(review({ pending: ['Need to apply for contractor'] })).not.toHaveProperty('recruitment')
    expect(review({ pending: ['Need to apply for contractor','Cancel my order'] })).not.toHaveProperty('recruitment')
  })
  it('keeps two Pages separate and invalidates labels on new activity', () => {
    const rows = reviewRows([sample, { ...sample, pageId: '234567' }])
    expect(rows[0].key).not.toBe(rows[1].key)
    expect(review({ messageCount: 3 })?.version).not.toBe(rows[0].version)
    expect(rows[0]).not.toHaveProperty('latestOutbound')
  })
  it('requires approved Lead Desk staff, including for sorting', () => {
    for (const role of ['admin','manager','marketing_agent','marketing_front_office','marketing_back_office']) {
      expect(canReviewMessenger({ role, approved: true })).toBe(true)
      expect(canReviewMessenger({ role, approved: false })).toBe(false)
    }
    for (const role of ['contractor','rider','storekeeper','unknown']) expect(canReviewMessenger({ role, approved: true })).toBe(false)
    expect(canReviewMessenger({role: 'admin', approved: true}, 'ai-agent@akmez.system')).toBe(false)
    expect(canReviewMessenger(null)).toBe(false)
  })
})
