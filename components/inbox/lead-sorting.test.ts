import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SWRConfig } from 'swr'
import { LeadsChannel } from './leads-channel'
import { fromWhatsApp, fromMessenger, fromComment, type UnifiedThread } from '@/lib/inbox/unified'
import { canSortTurn, displayTurn, jobQueue, teamSort, type TeamSorts } from './lead-sorting'
import { jobCommentWaiting, jobReviewWaiting, leadWaiting24h, privateRecruitmentWaiting, visibleSelection } from './inbox-behavior'
import { SortLeadButton } from './sort-lead-button'

const now = Date.now()
const at = new Date(now - 60_000).toISOString()
const base = { messageCount: 1, unreadCount: 1, lastFromCustomer: true }
const wa = fromWhatsApp({ ...base, phoneNumberId: '123456', waId: '23050000000', lastMessageAt: at, lastSnippet: 'I want details' })
const messenger = fromMessenger({ ...base, id: 'chat', pageId: '123456', customer: { id: '654321', name: 'Example' }, updatedTime: at, snippet: 'I want details' })
const comment = fromComment({ id:'123456_789012',pageId:'123456',createdTime:at,message:'I want details',needsReply:true })
const team = (row: UnifiedThread, target: 'customer'|'recruitment'='recruitment'): TeamSorts => ({
  success:true, sorts: { [row.key]: { at, target, version:'sample' } },
})

describe('human Lead Desk sorting', () => {
  it.each([wa, messenger, comment])('moves one unanswered $channel message and undo restores its original classification', raw => {
    const frozen = Object.freeze(raw)
    const jobs = displayTurn(frozen, team(raw))
    expect(leadWaiting24h(frozen)).toBe(true)
    expect(jobQueue(jobs)).toBe(true)
    expect(leadWaiting24h(jobs)).toBe(false)
    expect(jobs.mark).toBe(raw.mark)
    expect(jobs.updatedAt).toBe(raw.updatedAt)
    expect(visibleSelection(jobs, null, undefined, 'needs-reply-24h')).toBeNull()
    expect(raw.channel==='comment'?jobCommentWaiting(jobs):privateRecruitmentWaiting(jobs)).toBe(true)
    expect(leadWaiting24h(displayTurn(jobs,team(jobs,'customer')))).toBe(true)
    expect(displayTurn(frozen, {success: true, sorts: {}})).toBe(frozen)
    expect(teamSort({...raw,updatedAt:new Date(now-5).toISOString()}, team(raw))).toBeNull()
    expect(teamSort({...raw,key:'elsewhere'}, team(raw))).toBeNull()
    expect(teamSort(raw, team(raw), now+86_400_000)).toBeNull()
  })
  it('blocks a missing transcript and offers Undo when the team has already sorted the message', () => {
    const saved = teamSort(wa, team(wa))
    const html = renderToStaticMarkup(createElement(SortLeadButton, {
      row:wa, display:displayTurn(wa,team(wa)), saved, disabled:false, onSave:async()=>{},
    }))
    expect(html).toContain('Change or undo team sorting')
    expect(html).toContain('disabled')
  })
  it('leaves mixed enquiries, closed and answered chats in their original lists',()=>{
    for(const row of [{...wa, recruitment:true,recruitmentCustomerReview:true},{...wa,orderOnFile:true},
      {...wa,done:{at}},{...wa,answeredByPhone:true},{...wa,closingAck:true},{...wa,recruitment:true,recruitmentAnswered:true},
      {...comment,commentHidden:true},{...comment,jobAdComment:true,jobCommentAnswered:true}]) {
      expect(displayTurn(row,team(row))).toBe(row)
    }
    expect(canSortTurn({...wa,updatedAt:null})).toBe(false)
  })
  it.each(['Hi is part time avaible?', 'I,m interessted', 'Rs 75 per colis delivered?\nOr Rs 75 for all colis received to deliver per day'])('routes a complete question on a job ad for checking only',snippet=>{
    const row={...wa,product:'APPLY NOW',snippet}
    const display=displayTurn(row)
    expect(jobReviewWaiting(display)).toBe(true)
    expect(privateRecruitmentWaiting(display)).toBe(false)
    expect(leadWaiting24h(row)).toBe(true)
    expect(leadWaiting24h(displayTurn(row,team(row,'customer')))).toBe(true)
    expect(displayTurn({...row,snippet:snippet+' Also cancel my order.'}).jobAdReview).toBeFalsy()
    expect(displayTurn({...row,productId:'shoe'}).jobAdReview).toBeFalsy()
  })
  it('separates a fresh hiring prompt, preserving mixed ads and unattributed edits',()=>{
    const ad={adId:'123',adName:'Apply now',clickedAt:at,product:'APPLY NOW',productId:null}
    const row={...wa,product:'APPLY NOW',adId:'123',adClickedAt:at,adHistory:[ad],snippet:'Hello! Can I get more info on this?'}
    expect(jobReviewWaiting(displayTurn(row))).toBe(true)
    expect(displayTurn({...row,adClickedAt:new Date(now-300_000).toISOString()}).jobAdReview).toBeFalsy()
    expect(displayTurn({...row,adHistory:[ad,{...ad,productId:'chair'}]}).jobAdReview).toBeFalsy()
    expect(displayTurn({...row,snippet:'[edit]'}).jobAdReview).toBeFalsy()
    expect(displayTurn({...row,snippet:'[revoke]',recruitmentContext:true}).jobAdReview).toBe(true)
  })
  it('keeps an explicit job correction under review, with no change to orders or ad attribution',()=>{
    const r={...wa, productId:'shoe',snippet:"No, I've seen the post for delivery driver!"}
    expect(displayTurn(r)).toMatchObject({jobAdReview:true,productId:'shoe'})
    expect(displayTurn({...r,orderOnFile:true}).jobAdReview).toBeFalsy()
    expect(displayTurn({...r,snippet:'Is the driver coming to deliver my order?'}).jobAdReview).toBeFalsy()
  })
})

describe('private hiring messages on customer threads', () => {
  const notice = 'I contacted you to reply the notice of delivery rider'
  const service = 'Part time delivery service'
  const commission = 'Also what would be conditions of the job and the commission per item?'
  const redirect = {
    reason: 'agent_has_it' as const,
    detail: 'Recruitment enquiry. Review it separately from sales and check any customer request with Lead Desk.',
    at: new Date(now - 500).toISOString(),
  }

  it.each([wa, messenger])('separates a reply to a rider notice from shorter $channel enquiries without changing attribution', raw => {
    const row = Object.freeze({ ...raw, product: 'Air fryer', productId: 'air', snippet: notice })
    const display = displayTurn(row)
    expect(privateRecruitmentWaiting(display)).toBe(true)
    expect(jobReviewWaiting(display)).toBe(false)
    expect(leadWaiting24h(display)).toBe(false)
    expect(display).toEqual({ ...row, jobAdFollowup: true })
    expect(leadWaiting24h(row)).toBe(true)
    expect(leadWaiting24h(displayTurn(row, team(row, 'customer')))).toBe(true)
    for (const snippet of ['For delivery driver', service, 'Hi, part-time delivery service.']) {
      const check = displayTurn({ ...raw, snippet, product: 'Storage', productId: 'box' })
      expect(jobReviewWaiting(check)).toBe(true)
      expect(privateRecruitmentWaiting(check)).toBe(false)
      expect(leadWaiting24h(check)).toBe(false)
      expect(check.productId).toBe('box')
    }
  })

  it.each(['Have a car', commission])('requires a current recruitment redirect to check "%s"', snippet => {
    const row = { ...wa, snippet, product: 'APPLY NOW', recruitmentContext: true }
    const display = displayTurn(row, undefined, now, { [row.key]: redirect })
    expect(jobReviewWaiting(display)).toBe(true)
    expect(privateRecruitmentWaiting(display)).toBe(false)
    expect(displayTurn(row)).toBe(row)
    expect(displayTurn(row, undefined, now, { [messenger.key]: redirect })).toBe(row)
    for (const held of [{ ...redirect, detail: 'An agent took this lead over while the AI was drafting.' },
      { ...redirect, reason: 'no_draft' as const }, { ...redirect, at: 'invalid' },
      { ...redirect, at: new Date(Date.parse(at) - 1).toISOString() }, { ...redirect, at: new Date(now + 1).toISOString() }]) {
      expect(displayTurn(row, undefined, now, { [row.key]: held })).toBe(row)
    }
    const changed = { ...row, updatedAt: new Date(now - 1).toISOString() }
    expect(displayTurn(changed, undefined, now, { [row.key]: redirect })).toBe(changed)
    expect(leadWaiting24h(displayTurn(row, team(row, 'customer'), now, { [row.key]: redirect }))).toBe(true)
  })

  it('uses the redirect for the matching Page and keeps the same words elsewhere in customer replies', () => {
    const thread = { ...base, id: 'one', pageId: '123456', customer: { id: '654321', name: 'Example' },
      updatedTime: at, snippet: 'Have a car' }
    const fallback = {
      '/api/inbox?pageId=all': { conversations: [thread, { ...thread, id: 'two', pageId: '234567' }] },
      '/api/inbox/ai-agent/threads': { held: { 'messenger:123456:654321': redirect } },
    }
    const labels = renderToStaticMarkup(createElement(SWRConfig, { value: { fallback } }, createElement(LeadsChannel)))
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    expect(labels).toContain('Customer replies · 24h 1')
    expect(labels).toContain('Job ad checks 1')
    expect(labels).toContain('Have a car')
  })

  it('preserves customer work, mixed messages, offers from companies and public comments', () => {
    for (const snippet of ['Have a car?', 'I offer part time delivery service', 'We provide delivery services for your company',
      'Do you offer part time delivery service?', 'Delivery service', 'I have a complaint about the delivery rider',
      'For delivery driver, please pass on the gate code', 'How much is the air fryer?', 'I do not want to apply for delivery rider',
      ...[notice, 'For delivery driver', service, 'Have a car', commission].map(s => s + '\nPlease cancel my order.')]) {
      const row = { ...messenger, snippet }
      expect(displayTurn(row, undefined, now, { [row.key]: redirect })).toBe(row)
    }
    for (const snippet of [notice, 'For delivery driver', service, 'Have a car', commission]) {
      for (const row of [{ ...comment, snippet }, { ...wa, snippet, orderOnFile: true }, { ...wa, snippet, orderConfirmedLast: true },
        { ...wa, snippet, recruitment: true, recruitmentCustomerReview: true }, { ...wa, snippet, answeredByPhone: true },
        { ...wa, snippet, updatedAt: new Date(now - 86_400_000).toISOString() }]) {
        expect(displayTurn(row, undefined, now, { [row.key]: redirect })).toBe(row)
      }
      const row = { ...wa, snippet }
      const complaint = { ...redirect, reason: 'complaint_or_after_sales' as const }
      expect(displayTurn(row, undefined, now, { [row.key]: complaint })).toBe(row)
    }
  })
})
