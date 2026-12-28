import { describe, expect, it } from 'vitest'
import { applyAssistResult, completeSend, newLeadSession, stopSalesAssist } from './inbox-session'
import { differentRecipients } from '@/lib/inbox/ride-with'

describe('a callback or price question cannot carry an instruction to change an order', () => {
  const base = { ...newLeadSession(), assistRequest: 7 }
  const price = { success: true, reply: 'It costs Rs 475 for a set of 3.', replyOnly: true }
  const applied = applyAssistResult(base, 7, 0, false, price)

  it('preserves form entries, clears an obsolete proposal and ignores conflicting order fields', () => {
    const prior = { ...base, order: { ...base.order, customerName: 'Jane Example' }, aiOrder: {qty: 2} }
    const result = applyAssistResult(prior, 7, 0, false, { ...price, order: { ...base.order, qty: 3 } })
    expect(result.order).toEqual(prior.order)
    expect(result.aiOrder).toBeNull()
    expect(result.replyOnly).toBe(true)
    expect(result.assistNotice).toContain('Reply only')
  })

  it('does not alter a newer draft or enable an order based on a late response', () => {
    expect(applyAssistResult(base, 6, 0, true, price)).toBe(base)
    expect(applyAssistResult({...base,draftVersion:1}, 7, 0, true, price).replyOnly).toBeFalsy()
    expect(applyAssistResult({...applied,draftVersion:1},7,0,true,{success:true,reply:'New'}).replyOnly).toBe(true)
    expect(completeSend(applied, 'Old', 0).replyOnly).toBe(true)
  })

  it('uses the normal form for the next turn only after the draft is sent or replaced', () => {
    expect(completeSend(applied, price.reply, 0).replyOnly).toBe(false)
    expect(stopSalesAssist(applied).replyOnly).toBe(false)
    expect(applyAssistResult(applied,7,0,true,{success:true,reply:'Next question'}).replyOnly).toBe(false)
    expect(applyAssistResult(applied,7,0,true,{success:false}).replyOnly).toBe(true)
  })
})

describe('a shared phone does not identify the recipient', () => {
  it('flags distinct recipients even if the surname matches', () => {
    expect(differentRecipients('Jane Example', 'John Example')).toBe(true)
    expect(differentRecipients('Jane Example', 'Jane Someone')).toBe(true)
  })
  it.each(['MRS JANE EXAMPLE','Example, Jane','Jane Rose Example','Jâne Example','Jane','Facebook user',null])(
    'leaves ordinary checks intact for %s', name => expect(differentRecipients('Jane Example',name)).toBe(false))
})

import { deliveryTimeAnswer } from '@/lib/inbox/confirmation-gate'
import { isOrderConfirmationMessage, orderConfirmationTemplate, exchangeConfirmationTemplate } from '@/lib/inbox/assist-prompt'

describe('delivery time is never a confirmed appointment', () => {
  it('retains the day and the order signal and only promises a call', () => {
    for (const text of [orderConfirmationTemplate('Monday'),exchangeConfirmationTemplate('Monday','Sample')]) {
      expect(text).toContain('Monday')
      expect(text).toContain('The rider will call you before delivery.')
      expect(text).not.toContain('call to confirm')
    }
    expect(isOrderConfirmationMessage(orderConfirmationTemplate('Monday'))).toBe(true)
  })
  it('answers a standalone question without confirming an order or an hour', () => {
    const answer = deliveryTimeAnswer('Hi, what time will the rider come please?', false)
    expect(answer).toContain('call you before delivery')
    expect(isOrderConfirmationMessage(answer)).toBe(false)
    expect(deliveryTimeAnswer('À quelle heure la livraison ?',true)).toContain('appellera')
  })
  it.each(['What time? Please cancel','What time is delivery? Change my address','He never called','Please deliver before 9am'])(
    'does not swallow other requests like %s', message=>expect(deliveryTimeAnswer(message,false)).toBeNull())
})
