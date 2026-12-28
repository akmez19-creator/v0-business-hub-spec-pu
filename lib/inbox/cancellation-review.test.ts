import { expect, it } from 'vitest'
import { confirmationHold } from './confirmation-gate'
import { decide } from '../inbox-ai-agent/gate'
import * as meta from '../inbox-autopilot/policy'
import * as native from '../inbox-autopilot/green-native-policy'
import { verifyFollowupText } from '../inbox-autopilot/followup-verify'
import { declinesPurchase, hasCancellationClaim, isCancellationRequest, latestRunRequestsCancellation } from './cancellation-review'

it.each([
  'I will not go ahead with the order\nThanks anyways', 'Sorry, I won’t proceed with my order.',
  "No thanks, I won't go ahead with this order. Thank you",
])('blocks a private pitch after a refusal without declaring any order cancelled: %s', text => {
  expect(declinesPurchase(text)).toBe(true)
  expect(confirmationHold(text)).toBe('cancel')
  expect(isCancellationRequest(text)).toBe(false)
  expect(latestRunRequestsCancellation([{fromBusiness:false,text},{fromBusiness:false,text:'Thanks'}])).toBe(true)
  expect(latestRunRequestsCancellation([{fromBusiness:false,text},{fromBusiness:true,text:'OK'},{fromBusiness:false,text:'Another item'}])).toBe(false)
})
it.each([
  'I will go ahead with the order', 'I will not go ahead with the order today. Can I have it tomorrow?',
  "I won't proceed with this order unless the price is confirmed", "I won't proceed with my order?",
  'She said I will not go ahead with the order', "Don't cancel the order", "I will not proceed with my order 123",
  "I will not go ahead with the order\nDeliver Thursday instead", "I won't proceed with this order of colours",
])('does not infer a refusal from a condition or changed plan: %s', text => {
  expect(declinesPurchase(text)).toBe(false)
})

it.each([
  'Don’t deliver plz', 'PLEASE DO NOT DELIVER.', "Sorry, don't send it any more", 'Dont deliver it please 🙏',
  '“Cancel my order”', 'I no longer want the order', 'Cancel my order please', 'Please stop my delivery', 'Annulez ma commande svp',
  'Ne pas me livrer', 'Ne livrez pas, merci', 'Pa livre svp', 'Mo nepli bizin li', 'Kansel mo komann',
])('hands a stop request to staff: %s', text => expect(isCancellationRequest(text)).toBe(true))

it.each([
  'Do you deliver?', 'You don’t deliver?', 'Cancel Wednesday, deliver Friday instead', 'Annulez mardi, livrez samedi', 'Don’t deliver on Monday, come Tuesday instead',
  'Please do not deliver to the old address', 'Do not deliver before 3', 'Dont deliver it tomorrow',
  'Pa livre avan 3h', 'Ne livrez pas avant vendredi', 'Please do not cancel my order',
  'Je ne veux pas annuler ma commande', 'N’annulez pas la commande', 'My name is Anil',
  'Do you sell noise-cancelling headphones?', 'I don’t want this shade, please change it to pink',
  'I never said “cancel my order”.', "I didn't ask you to cancel", 'I do not want you to cancel it.',
  'I wish to cancel my payment', 'Can I cancel my subscription?', 'https://example.org/cancel',
  'Pa livre zordi, vinn demin', 'Kansel lindi, livre merkredi', 'Mo pa oule kansel mo komann',
  'Annulez la livraison de lundi, livrez vendredi', 'Ne pas livrer mardi, venez mercredi',
  'Not delivered yet', 'Can I add another item?', 'Yes. Cash on delivery.',
])('keeps ordinary sales, preferences and reschedules in the existing flow: %s', text => {
  expect(isCancellationRequest(text)).toBe(false)
})

it.each([
  'Order cancelled as requested. Thank you!', 'We canceled your delivery.', 'I’ll cancel your order.',
  'Your order #8 has now been cancelled.', 'We have cancelled your order.', 'I’ll cancel.',
  'We will not deliver your order.', 'Ou komann inn cancel.', 'Annulée comme demandé.',
  'I confirm the cancellation of your order.', 'We have cancelled your fan order.',
  'Nous allons annuler votre commande.', 'Cancellation confirmed.', 'Votre commande a bien été annulée.', 'Nou finn anile ou komann.',
])('does not send an unsupported cancellation, even on a short acknowledgement: %s', reply => {
  expect(hasCancellationClaim(reply)).toBe(true)
  expect(decide({ channel: 'whatsapp', business: 'MBM', ordersEnabled: true,
    assist: { success: true, reply, salesScope: { kind: 'support' } },
    thread: { outsideWindow: false, canSend: true, adId: null },
    openOrders: 0, previousOutbound: null, today: '2026-12-01',
  })).toMatchObject({ kind: 'hold', reason: 'complaint_or_after_sales', reply: null })
  expect(verifyFollowupText(reply, []).ok).toBe(false)
})

it.each([
  'We will deliver on Friday instead.', 'The order is not cancelled.', 'I’ll ask the team to check.',
  'Call before delivery.', 'We won’t deliver before 4.', 'If your order is cancelled, contact us.',
  'No order was cancelled.', 'Was your order cancelled?', 'Did you see “Order cancelled” on the page?', 'The payment was cancelled.',
  'Votre commande n’a pas été annulée.', 'Nou pa finn anile ou komann.', 'Your booking has not yet been cancelled.',
])(
  'does not invent a cancellation promise: %s', text => expect(hasCancellationClaim(text)).toBe(false),
)

it('checks the whole latest customer run without carrying cancellations into a new sale', () => {
  const messages = [
    { direction: 'in' as const, text: 'Do not deliver' },
    { direction: 'in' as const, text: 'please' },
    { direction: 'out' as const, text: 'We will check.' },
  ]
  expect(latestRunRequestsCancellation(messages)).toBe(true)
  expect(verifyFollowupText('Still interested?', messages.map((m, i) => ({ ...m, id: String(i), at: '' })))).toEqual({ ok: false, reason: 'cancellation_review' })
  expect(latestRunRequestsCancellation([...messages, { direction: 'in', text: 'How much for the fan?' }])).toBe(false)
})

it.each([meta, native])('stops legacy automatic sales even if the model guesses a delivery question', policy => {
  const messages = [{ id: 'a', direction: 'in', text: 'Do not deliver' }, { id: 'b', direction: 'in', text: 'Please' }]
  const context = { eligible: true, messages, latestInbound: { id: 'b' } } as Parameters<typeof meta.knownStaffIssue>[0] & Parameters<typeof native.knownStaffIssue>[0]
  expect(policy.knownStaffIssue(context)).toBe('exchange_or_change_request')
  expect(policy.buildReplyPlan({ intent: 'delivery' } as meta.ReplyDecision, context, [], '2026-12-02')).toMatchObject({ action: 'review', reason: 'exchange_or_change_request' })
})
