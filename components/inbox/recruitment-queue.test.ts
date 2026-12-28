import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SWRConfig } from 'swr'
import { computeTiles } from '@/lib/inbox-ai-agent/metrics'
import { Tiles } from '../dashboard/ai-agent/tiles'
import { AiPulseStrip } from './ai-pulse-strip'
import { LeadsChannel } from './leads-channel'
import { LeadConversation } from './lead-conversation'
import { exactOrderThread, filterThreads, findCustomerThreads, fromComment, fromMessenger, fromWhatsApp, isClientThread } from '@/lib/inbox/unified'
import { queueThreads } from '@/lib/inbox-ai-agent/candidates'
import { AI_AGENT_BUSINESSES } from '@/lib/inbox-ai-agent/contract'
import { aiFirst } from '@/lib/inbox-ai-agent/ai-first'
import {
  clientSilentWithin, groupCustomerReplies, isAwaitingCustomer, isClosed, isWaitingOnUs, jobCommentWaiting, privateRecruitmentWaiting, leadWaiting, leadWaiting24h, needsCall,
  needsReplyWithin, NEEDS_REPLY_WINDOW_MS, newestConversations, visibleSelection, type QueueView,
} from './inbox-behavior'
import { applyAssistResult, newLeadSession, stopSalesAssist } from './inbox-session'

const now = Date.now()
const iso = (hours: number) => new Date(now - hours * 3_600_000).toISOString()
const { pageId, phoneNumberId } = AI_AGENT_BUSINESSES[0]
const wa = {
  phoneNumberId, waId: '23050000000', lastMessageAt: iso(1), lastFromCustomer: true,
  lastSnippet: 'Full time', unreadCount: 1, messageCount: 5, recruitment: true, recruitmentAnswered: true,
}
const messenger = {
  id: 'applicant', pageId, customer: { id: '20000', name: 'Applicant' }, updatedTime: iso(2),
  snippet: 'How do I apply?', lastFromCustomer: true, unreadCount: 1, messageCount: 1, recruitment: true, recruitmentAnswered: true,
}

describe('Recruitment and the Lead Desk', () => {
  it('keeps the default list and counts aligned across public and private job requests', () => {
    const check = { id: 'check', message: 'Part time', pageId, createdTime: iso(1), product: 'APPLY NOW', jobAdReview: true, needsReply: true, replies: [] }
    const comments = [check, { ...check, id: 'registered', message: 'Hi.please inbox.Have my own car.thanks', jobAdReview: false, jobAdComment: true },
      { ...check, id: 'client', message: 'When will my parcel arrive?', jobAdReview: false },
      { ...check, id: 'answered', jobCommentAnswered: true }, { ...check, id: 'hidden', hidden: true }]
    const application = { ...wa, recruitment: false, recruitmentAnswered: false, jobAdFollowup: true, lastSnippet: 'Interested for delivery have own car' }
    const fallback = {
      '/api/inbox?pageId=all': { conversations: [] },
      '/api/inbox/whatsapp': { contacts: [application] },
      '/api/inbox/comments?pageId=all': { comments },
    }
    const labels = renderToStaticMarkup(createElement(SWRConfig, { value: { fallback } },
      createElement(LeadsChannel))).replace(/<[^>]+>/g,' ').replace(/\s+/g,' ')
    expect(labels).toContain('Customer replies · 24h 1')
    expect(labels).toContain('When will my parcel arrive?')
    expect(labels).toContain('Job comments 1 waiting')
    expect(labels).toContain('Job ad checks 1')
    expect(labels).toContain('Recruitment 1 waiting')
    expect(labels).not.toMatch(/Part time|Have my own car|Interested for delivery/)
    const pending = fromComment(check)
    expect(visibleSelection(pending, null, undefined, 'needs-reply-24h')).toBeNull()
    expect(visibleSelection(pending, null, undefined, 'job-review')).toBe(pending)
    expect(newestConversations(comments.map(fromComment), 'job-review', now)).toEqual([pending])
  })

  it('separates verified private and public jobs by default while retaining uncertain public comments', () => {
    const fallback = {
      '/api/inbox?pageId=all': { conversations: [messenger, { ...messenger, id: 'next', customer: { id: '33333', name: 'Waiting rider' }, recruitmentAnswered: false }] },
      '/api/inbox/whatsapp': { contacts: [wa] },
      '/api/inbox/comments?pageId=all': { comments: [
        { id: 'post', message: 'Public job question', createdTime: iso(1), needsReply: true, replies: [] },
        { id: 'job', message: 'Driver application', createdTime: iso(2), needsReply: true, replies: [], jobAdComment: true },
        { id: 'answered', createdTime: iso(1), needsReply: true, replies: [], jobAdComment: true, jobCommentAnswered: true },
      ] },
      '/api/inbox/stars': { stars: {
        [fromWhatsApp(wa).key]: { note: 'Saved applicant flag', starredAt: iso(1) },
        'comment:post': { note: 'Saved client flag', starredAt: iso(1) },
        'comment:job': { note: 'Saved job flag', starredAt: iso(1) },
      } },
    }
    const html = renderToStaticMarkup(createElement(SWRConfig, { value: { fallback } }, createElement(LeadsChannel)))
    const labels = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    expect(labels).toMatch(/1 shown · 1 waiting/)
    expect(labels).toMatch(/Starred · flagged by the team 2/)
    expect(labels).toMatch(/Customer replies · 24h 1/)
    expect(labels).toMatch(/No reply · 24h 0 All 3/)
    expect(labels).toContain('Job comments 1 waiting · 2 total')
    expect(labels).toContain('Public job question')
    expect(labels).toContain('Recruitment 1 waiting')
    expect(labels).not.toContain('Waiting rider')
    expect(labels).not.toContain('Recruitment · waiting')
    expect(labels).not.toMatch(/Full time|Applicant|Saved applicant flag|Driver application|Saved job flag/)
  })
  it('opens customer replies for agents with a mixed request kept for manual support', () => {
    const mixed = { ...messenger, recruitmentAnswered: false, recruitmentCustomerReview: true, snippet: 'I also want to change my order' }
    const fallback = {
      '/api/inbox?pageId=all': { conversations: [mixed] },
      '/api/inbox/whatsapp': { contacts: [{ ...wa, recruitmentAnswered: false }] },
      '/api/inbox/comments?pageId=all': { comments: [
        { id: 'job', message: 'I want a job', createdTime: iso(1), jobAdComment: true, needsReply: true, replies: [] },
      ] },
    }
    const html = renderToStaticMarkup(createElement(SWRConfig, { value: { fallback } },
      createElement(LeadsChannel, { viewer: { id: 'staff', name: 'Agent' } })))
    const labels = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    expect(labels).toContain('1 shown · 1 waiting')
    expect(labels).toContain('Customer replies · 24h 1')
    expect(labels).toContain('Recruitment 1 waiting')
    expect(labels).toContain('Job comments 1 waiting')
    expect(labels).toContain('I also want to change my order')
    expect(labels).toContain('Customer support')
    expect(labels).not.toMatch(/Full time|I want a job/)
  })

  it('puts ambiguous application context last without hiding possible customers or changing other views', () => {
    const possible = { ...wa, recruitment: false, recruitmentAnswered: false, recruitmentContext: true, lastSnippet: 'Can you help?' }
    const client = { ...messenger, recruitment: false, snippet: 'Change the delivery date' }
    const mixed = { ...messenger, id: 'mixed', recruitmentAnswered: false, recruitmentContext: true, recruitmentCustomerReview: true }
    const uncertain = fromWhatsApp(possible)
    const customer = fromMessenger(client)
    const manual = fromMessenger(mixed)
    const rows = [uncertain, customer, manual]
    expect(groupCustomerReplies(rows, 'needs-reply-24h', '', false)).toEqual({ rows: [customer, manual, uncertain], contextCount: 1 })
    for (const view of ['all', 'starred', 'recruitment', 'job-comments', 'needs-action'] as const)
      expect(groupCustomerReplies(rows, view, '', false).rows).toBe(rows)
    expect(groupCustomerReplies(rows, 'needs-reply-24h', 'help', false).rows).toBe(rows)
    expect(groupCustomerReplies(rows, 'needs-reply-24h', '', true).rows).toBe(rows)
    expect(isClientThread(uncertain)).toBe(true)
    expect(isWaitingOnUs(uncertain)).toBe(true)
    const fallback = {
      '/api/inbox?pageId=all': { conversations: [client] },
      '/api/inbox/whatsapp': { contacts: [possible] },
    }
    const html = renderToStaticMarkup(createElement(SWRConfig, { value: { fallback } }, createElement(LeadsChannel)))
    const labels = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    expect(labels).toContain('2 shown · 2 waiting')
    expect(labels).toContain('Customer replies · 24h 2')
    expect(labels).toMatch(/Change the delivery date.*Check context · 1.*Can you help/)
  })

  it('keeps manual review outside sales AI, applies the 24 hour window and respects closed outcomes', () => {
    const flags = { recruitmentAnswered: false, recruitmentCustomerReview: true }
    const customer = fromMessenger({ ...messenger, ...flags })
    const contact = fromWhatsApp({ ...wa, ...flags })
    const older = { ...contact, updatedAt: iso(25) }
    const rows = [customer, contact, older]
    expect(newestConversations(rows, 'needs-reply-24h', now)).toEqual([contact, customer])
    expect(newestConversations(rows, 'recruitment', now)).toEqual([])
    expect(newestConversations(rows, 'needs-action', now)).toContain(older)
    for (const row of [contact, customer]) {
      expect(visibleSelection(row, null, undefined, 'needs-reply-24h')).toBe(row)
      expect(visibleSelection(row, null, undefined, 'recruitment')).toBeNull()
      expect(isClientThread(row)).toBe(false)
      expect(isWaitingOnUs(row)).toBe(false)
      expect(needsReplyWithin(row, NEEDS_REPLY_WINDOW_MS, now)).toBe(false)
      expect(leadWaiting24h(row, now)).toBe(true)
      for (const outcome of [{ done: { at: iso(0) } }, { closingAck: true }, { recruitmentAnswered: true },
        { answeredByPhone: true }, { stage: 'active' as const }, { mark: { key: row.key, kind: 'no-reply' as const, at: iso(0) } }]) {
        expect(leadWaiting24h({ ...row, ...outcome }, now)).toBe(false)
      }
    }
    expect(queueThreads({ comments: {}, marks: {}, stars: {}, messenger: { conversations: [{ ...messenger, ...flags }] },
      whatsapp: { contacts: [{ ...wa, ...flags }] } }, now)).toEqual([])
  })

  it('labels holds as historical AI decisions and uses today’s reasons on today’s tile', () => {
    const tiles = computeTiles([])
    tiles.today.held = 2
    tiles.today.heldByReason = [{ reason: 'agent_has_it', count: 2 }]
    tiles.week.heldByReason = [{ reason: 'agent_has_it', count: 1234 }]
    const html = renderToStaticMarkup(createElement(Tiles, { tiles, live: true }))
    expect(html).toContain('AI holds today')
    expect(html).toContain('Counts repeated holds and messages answered later.')
    expect(html).not.toContain('1234')
    const fallback = { '/api/inbox/ai-agent': { tiles, configs: {} } }
    const pulse = renderToStaticMarkup(createElement(SWRConfig, { value: { fallback, revalidateOnMount: false } }, createElement(AiPulseStrip)))
    expect(pulse).toContain('holds today · includes later replies')
    expect(pulse).toContain('href="/dashboard/mega-ai?view=agent"')
    expect(pulse).not.toContain('href="/dashboard/ai-agent"')
  })

  it('keeps unanswered private applicants visible while keeping them outside sales automation', () => {
    const chat = fromWhatsApp({ ...wa, recruitmentAnswered: false })
    const star = { threadKey: chat.key, starredAt: iso(1), note: 'Follow up', starredBy: 'staff', starredByName: null }
    const waiting = [{ ...chat, star }, fromMessenger({ ...messenger, recruitmentAnswered: undefined })]
    expect(waiting.every(row => leadWaiting(row) && !isWaitingOnUs(row) && !isClientThread(row))).toBe(true)
    expect(newestConversations(waiting, 'needs-reply-24h', now)).toEqual([])
    for (const view of ['recruitment', 'all', 'needs-action', 'unread'] as const)
      expect(newestConversations(waiting, view, now)).toEqual(waiting)
    expect(newestConversations(waiting, 'starred', now)).toEqual([waiting[0]])
    const opts = { channel: 'all' as const, ad: 'all', unreadOnly: false }
    expect(filterThreads(waiting, { ...opts, query: 'recruitment' })).toEqual(waiting)
    expect(filterThreads(waiting, { ...opts, query: wa.waId })).toEqual([waiting[0]])
    expect(visibleSelection(waiting[0], null)).toBe(waiting[0])
    expect(visibleSelection({ ...waiting[0], recruitmentAnswered: true }, null)).toBeNull()
    expect(queueThreads({ comments: {}, marks: {}, stars: {}, messenger: { conversations: [{ ...messenger, recruitmentAnswered: false }] },
      whatsapp: { contacts: [{ ...wa, recruitmentAnswered: false }] } }, now)).toEqual([])
  })
  it('includes only open verified private jobs of any age, preserving search, selection, marks and direct links', () => {
    const recent = fromWhatsApp({ ...wa, recruitmentAnswered: false })
    const old = fromMessenger({ ...messenger, recruitmentAnswered: false, updatedTime: iso(48), outsideWindow: true })
    const publicJob = fromComment({ id: 'job', message: 'Applying as a rider', createdTime: iso(2), needsReply: true, jobAdComment: true })
    const mixed = fromMessenger({ ...messenger, id: 'mixed', snippet: 'Can I apply and change my order?', recruitment: undefined })
    const uncertain = fromWhatsApp({ ...wa, waId: '23050000001', latestAdName: 'Rider', recruitment: undefined })
    const rows = [old, recent, mixed, publicJob, uncertain, fromWhatsApp(wa)]
    expect(rows.filter(privateRecruitmentWaiting)).toEqual([old, recent])
    expect(newestConversations(rows, 'recruitment', now)).toEqual([recent, old])
    expect(newestConversations(rows, 'job-comments', now)).toEqual([publicJob])
    expect(newestConversations(rows, 'needs-reply-24h', now)).toEqual(expect.arrayContaining([mixed, uncertain]))
    expect(rows.filter(row => leadWaiting24h(row, now))).toEqual([mixed, uncertain])
    const search = filterThreads(rows, { channel: 'all', query: 'Applicant', ad: 'all', unreadOnly: false })
    expect(newestConversations(search, 'recruitment', now)).toEqual([old])
    expect(visibleSelection(old, null, undefined, 'recruitment')).toBe(old)
    expect(visibleSelection(mixed, null, undefined, 'recruitment')).toBeNull()
    expect(visibleSelection(recent, null, undefined, 'needs-reply-24h')).toBeNull()
    expect(visibleSelection(recent, recent.key, undefined, 'needs-reply-24h')).toBe(recent)
    expect(visibleSelection({ ...recent, recruitmentAnswered: true }, null, undefined, 'recruitment')).toBeNull()
    expect(privateRecruitmentWaiting({ ...recent, mark: { key: recent.key, kind: 'no-reply', at: iso(0) } })).toBe(false)
    expect(privateRecruitmentWaiting({ ...recent, closingAck: true })).toBe(false)
    expect(privateRecruitmentWaiting({ ...recent, channel: undefined })).toBe(false)
  })

  it('excludes a verified job close from customer lists but counts unverified thanks as waiting', () => {
    const last = { messageCount: 3, recruitmentAnswered: false, lastFromCustomer: true }
    const verified = { ...last, recruitmentAnswered: true, recruitmentClosingAck: true }
    const chats = [
      fromWhatsApp({ ...wa, ...verified, lastSnippet: 'Thanks' }),
      fromMessenger({ ...messenger, ...verified, snippet: 'OK' }),
    ]
    expect(newestConversations(chats, 'all', now)).toEqual([])
    expect(newestConversations(chats, 'closed', now)).toEqual([])
    expect(visibleSelection(chats[0], null)).toBeNull()
    expect(filterThreads(chats, {channel: 'all', ad: 'all', query: 'recruitment', unreadOnly: false})).toEqual([])
    expect(newestConversations(chats, 'needs-reply-24h', now)).toEqual([])
    expect(newestConversations(chats, 'needs-action', now)).toEqual([])
    expect(chats.every(chat => isClosed(chat) && !leadWaiting(chat) && !isClientThread(chat))).toBe(true)
    const uncertain = [
      fromWhatsApp({ ...wa, ...last, lastSnippet: 'Thanks' }),
      fromMessenger({ ...messenger, ...last, snippet: 'OK' }),
    ]
    expect(newestConversations(uncertain, 'needs-reply-24h', now)).toEqual([])
    expect(newestConversations(uncertain, 'recruitment', now)).toEqual(uncertain)
    expect(leadWaiting(fromMessenger({ ...messenger, ...last, recruitment: false, recruitmentClosingAck: true }))).toBe(true)
  })

  it('keeps older and answered public jobs searchable in Job comments and shows pending jobs in Leads', () => {
    const recent = { id: 'job', pageId, message: 'Driver application', createdTime: iso(1), needsReply: false, replies: [], jobAdComment: true }
    const mixed = { ...recent, id: 'mixed', message: 'Driver job and please change my delivery', needsReply: true, jobAdComment: false }
    const old = fromComment({ ...recent, id: 'old', createdTime: iso(24 * 45), message: 'My licence' })
    const job = fromComment(recent)
    const client = fromComment(mixed)
    const answered = fromComment({ ...recent, id: 'answered', createdTime: iso(3), jobCommentAnswered: true, needsReply: true, message: 'Answered' })
    const hidden = fromComment({ ...recent, id: 'hidden', createdTime: iso(2), hidden: true })
    const rows = [old, client, job, answered, hidden, fromWhatsApp(wa)]
    expect(newestConversations(rows, 'job-comments', now)).toEqual([job, hidden, answered, old])
    expect(newestConversations(rows, 'all', now)).toEqual([job, client, old])
    expect(newestConversations(rows, 'needs-reply-24h', now)).toEqual([client])
    expect(newestConversations(rows, 'needs-action', now)).toEqual([job, client, old])
    expect(jobCommentWaiting(old)).toBe(true)
    expect(jobCommentWaiting(answered)).toBe(false)
    expect(jobCommentWaiting(hidden)).toBe(false)
    expect(jobCommentWaiting(client)).toBe(false)
    const opts = { query: 'answered', channel: 'comment' as const, ad: 'all', unreadOnly: false }
    expect(filterThreads(rows, opts)).toEqual([])
    expect(filterThreads(rows, { ...opts, jobComments: true })).toEqual([answered])
    expect(visibleSelection(answered, null)).toBeNull()
    expect(visibleSelection(answered, null, undefined, 'job-comments')).toBe(answered)
    expect(visibleSelection(old, null)).toBe(old)
    expect(visibleSelection(old, null, undefined, 'job-comments')).toBe(old)
    expect(visibleSelection(client, null, undefined, 'job-comments')).toBeNull()
    expect(visibleSelection(old, old.key)).toBe(old)
    expect(visibleSelection(job, null, undefined, 'needs-reply-24h')).toBeNull()
    expect(visibleSelection(job, job.key, undefined, 'needs-reply-24h')).toBe(job)
    expect(visibleSelection(job, null, [job], 'needs-reply-24h')).toBe(job)
    expect(visibleSelection(client, null, undefined, 'needs-reply-24h')).toBe(client)
    const candidates = queueThreads({ comments: { comments: [recent, mixed] }, messenger: {}, whatsapp: {}, marks: {}, stars: {} }, now)
    expect(candidates.map(entry => entry.thread.key)).toEqual([client.key])
  })

  it('keeps the older job comment composer available and sales assistance on customer comments', () => {
    const comment = { id: 'old-job', message: 'Driver application', createdTime: iso(72), needsReply: true, product: 'Old product label' }
    const render = (jobAdComment: boolean) => renderToStaticMarkup(createElement(LeadConversation, {
      thread: fromComment({ ...comment, jobAdComment }), messages: [], visible: true,
      rateLimited: false, loading: false, updating: false, sending: false, draft: 'Welcome', draftOrigin: 'manual',
      onSend: () => {}, onDraftChange: () => {}, onRegenerate: () => {}, onRefresh: () => {},
      error: null, aiPending: false, aiHasRun: false, aiError: null,
    }))
    const job = render(true)
    expect(job).toContain('Reply privately to their inbox')
    expect(job).toContain('>Send</button>')
    expect(job).not.toMatch(/Draft with AI|Old product label/)
    expect(render(false)).toContain('Draft with AI')
  })
  it('excludes both channels from reply, unread and AI queues without marking anything closed or read', () => {
    const rows = [fromWhatsApp(wa), fromMessenger(messenger)]
    for (const row of rows) {
      expect(row.recruitment).toBe(true)
      expect(row.unreadCount).toBe(1)
      expect(isClosed(row)).toBe(false)
      expect(isWaitingOnUs(row)).toBe(false)
      expect(needsReplyWithin(row, NEEDS_REPLY_WINDOW_MS, now)).toBe(false)
      expect(aiFirst({ thread: row, waiting: isWaitingOnUs(row), live: undefined, lastPassAt: null,
        held: true, takenOver: false, now })).toBe('not_waiting')
    }
    const work: QueueView[] = ['all', 'starred', 'recruitment', 'needs-reply-24h', 'needs-action', 'unread', 'closed', 'client-silent', 'client-silent-24h', 'to-call']
    for (const view of work) {
      expect(newestConversations(rows, view, now)).toEqual([])
    }
    expect(newestConversations([{ ...rows[0], closingAck: true }], 'closed', now)).toEqual([])
  })

  it('excludes outbound invitations from silent and call queues, leaving sales follow-ups intact', () => {
    for (const hours of [2, 25]) {
      const invitation = fromWhatsApp({ ...wa, lastFromCustomer: false, lastMessageAt: iso(hours) })
      const sale = { ...invitation, recruitment: false, key: 'sale' }
      expect(isAwaitingCustomer(invitation)).toBe(false)
      expect(clientSilentWithin(invitation, NEEDS_REPLY_WINDOW_MS, now)).toBe(false)
      expect(needsCall(invitation, now)).toBe(false)
      expect(newestConversations([invitation, sale], hours === 2 ? 'client-silent-24h' : 'to-call', now)).toEqual([sale])
    }
  })

  it('removes current recruitment from All, Starred and search without deleting the team star', () => {
    const row = fromWhatsApp(wa)
    const starred = { ...row, star: { threadKey: row.key, starredAt: iso(1), note: 'Check this', starredBy: 'staff', starredByName: null } }
    const client = fromMessenger({ ...messenger, id: 'client', customer: {id: '30000', name:'Client'}, recruitment: false })
    const all = [fromMessenger(messenger), starred, client]
    expect(all.filter(isClientThread)).toEqual([client])
    expect(newestConversations(all, 'all', now)).toEqual([client])
    expect(newestConversations(all, 'starred', now)).toEqual([])
    expect(newestConversations([{ ...starred, recruitment: false }], 'starred', now)[0].star).toEqual(starred.star)
    for (const query of ['recruitment', 'Full time', wa.waId, 'Applicant'])
      expect(filterThreads(all, { query, channel: 'all', ad: 'all', unreadOnly: false })).toEqual([])
    expect(findCustomerThreads(all, { phones: [wa.waId], name: 'Applicant' }).threads).toEqual([])
  })

  it('releases normal selection while preserving an exact order lookup, direct link or focused delivery', () => {
    const row = fromWhatsApp({ ...wa, lastMessageAt: iso(24 * 45) })
    const other = fromWhatsApp({ ...wa, phoneNumberId: '123456789' })
    expect(visibleSelection(row, null)).toBeNull()
    expect(visibleSelection(row, other.key, [other])).toBeNull()
    expect(visibleSelection(row, row.key)).toBe(row)
    expect(visibleSelection(row, null, [row])).toBe(row)
    expect(exactOrderThread([row], ['5000 0000'])).toBe(row)
    expect(exactOrderThread([row], ['0000000'])).toBeNull()
    expect(exactOrderThread([row, other], [wa.waId])).toBeNull()
    expect(visibleSelection({ ...row, recruitment: false }, null)?.key).toBe(row.key)
  })

  it('returns the same account to Sales on the next non-job turn, including mixed or uncertain enquiries', () => {
    const mixed = { ...messenger, recruitment: false, snippet: 'Applying for a job and need to cancel my delivery' }
    const sale = { ...wa, recruitment: undefined, lastSnippet: 'How much is a fan?', latestAdName: 'Delivery rider recruitment' }
    const comment = fromComment({ id: 'comment', needsReply: true, createdTime: iso(1), message: 'Rider recruitment?' })
    expect(newestConversations([fromWhatsApp(sale), fromMessenger(mixed), comment], 'needs-reply-24h', now)).toHaveLength(3)
    const payloads = { comments: {}, marks: {}, stars: {} }
    expect(queueThreads({ ...payloads, whatsapp: { contacts: [wa] }, messenger: { conversations: [messenger] } }, now)).toEqual([])
    expect(queueThreads({ ...payloads, whatsapp: { contacts: [sale] }, messenger: { conversations: [mixed] } }, now)).toHaveLength(2)
  })

  it('discards late sales drafts while preserving the original manual work and order fields', () => {
    const pending = { ...newLeadSession(), assistRequest: 1, assisting: true, assisted: true }
    const result = { success: true, reply: 'Sales draft' }
    const cancelled = stopSalesAssist(pending)
    expect(applyAssistResult(cancelled, 1, 0, false, result)).toBe(cancelled)
    const drafted = applyAssistResult(pending, 1, 0, false, result)
    expect(stopSalesAssist(drafted).draft).toBe('')
    const manual = stopSalesAssist({ ...drafted, draftOrigin: 'manual', draft: 'Staff edit', draftTouched: true })
    expect(manual.draft).toBe('Staff edit')
    expect(manual.order).toBe(drafted.order)
    expect(stopSalesAssist(manual)).toBe(manual)
  })
})

describe('Hiring ad checks in Lead Desk', () => {
  const received = {...wa, recruitment:false, recruitmentAnswered:false, lastSnippet:'What are the shifts?'}
  const check = {...received, jobAdReview:true}
  const job = {...received, waId:'23050000001', jobAdFollowup:true, lastSnippet:'When is the interview?'}
  const order = {...received, waId:'23050000002', lastSnippet:'Please change my delivery date'}
  it('shows all three counts without putting the two job chats into customer replies', () => {
    const fallback={'/api/inbox/whatsapp':{contacts:[check,job,order]}}
    const html=renderToStaticMarkup(createElement(SWRConfig,{value:{fallback}}, createElement(LeadsChannel)))
    const labels=html.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ')
    expect(labels).toContain('Customer replies · 24h 1')
    expect(labels).toContain('Recruitment 1 waiting')
    expect(labels).toContain('Job ad checks 1')
    expect(labels).toContain(order.lastSnippet)
    expect(labels).not.toContain(check.lastSnippet)
    expect(labels).not.toContain(job.lastSnippet)
  })
  it('makes each private thread reachable once in its queue and keeps All and search',()=>{
    const rows=[order,job,check].map(fromWhatsApp)
    for (const [i,q] of (['needs-reply-24h','recruitment','job-review'] as QueueView[]).entries()) {
      expect(newestConversations(rows,q,now)).toEqual([rows[i]])
      for (const [j,r] of rows.entries()) expect(visibleSelection(r,null,undefined,q)).toBe(i===j?r:null)
      expect(visibleSelection(rows[i],null,rows,'needs-reply-24h')).toBe(rows[i])
    }
    expect(newestConversations(rows,'all',now)).toHaveLength(3)
    expect(filterThreads(rows,{channel:'all',ad:'all',query:'shifts',unreadOnly:false})).toEqual([rows[2]])
    expect(rows[2].recruitment).toBeUndefined()
    expect(rows[1].recruitment).toBeUndefined()
  })
  it('keeps orders, mixed issues, conflicting hints and product matches with customers',()=>{
    expect(fromWhatsApp({...check,product:'APPLY NOW'}).jobAdReview).toBe(true)
    for (const c of [{...check,product:'Portable Fan'},{...check,productId:'active'},{...check,orderOnFileAt:iso(3)},
      {...check,jobAdFollowup:true},{...check,recruitment:true,recruitmentCustomerReview:true}]) {
      const r=fromWhatsApp(c)
      expect(newestConversations([r],'needs-reply-24h',now)).toEqual([r])
      expect(newestConversations([r],'job-review',now)).toEqual([])
      expect(newestConversations([r],'recruitment',now)).toEqual([])
    }
    const answered=fromWhatsApp({...check,lastFromCustomer:false})
    expect(newestConversations([answered],'job-review',now)).toEqual([])
    expect(newestConversations([{...fromWhatsApp(check),done:{at:iso(0)}}],'job-review',now)).toEqual([])
  })
})

describe('Private recruitment display evidence on both channels',()=>{
  const application={...messenger, recruitmentAnswered:false, snippet:'Apply now',recruitmentCustomerReview:true,jobAdReview:true,jobAdPrompt:true}
  const correction={...wa,recruitment:false,recruitmentAnswered:false,product:'Glue',productId:'product',
    lastSnippet:'No im asking for the work application',jobAdCorrection:true,jobAdFollowup:true}
  const finished={...messenger,id:'ended',customer:{id:'30000',name:'Completed'},recruitmentAnswered:false,jobAdFinished:true,snippet:'Thanks a lot!'}
  it('separates the verified prompt, explicit correction and finished exchange while keeping all searchable',()=>{
    const review=fromMessenger(application), job=fromWhatsApp(correction), closed=fromMessenger(finished)
    const rows=[review,job,closed]
    expect(newestConversations(rows,'needs-reply-24h',now)).toEqual([])
    expect(newestConversations(rows,'recruitment',now)).toEqual([job])
    expect(newestConversations(rows,'job-review',now)).toEqual([review])
    expect(newestConversations(rows,'closed',now)).toEqual([closed])
    expect(newestConversations(rows,'all',now)).toHaveLength(3)
    expect(rows.filter(leadWaiting)).toEqual([review,job])
    expect(filterThreads(rows,{channel:'all',ad:'all',query:'recruitment',unreadOnly:false})).toEqual(rows)
    expect(visibleSelection(closed,null,undefined,'all')).toEqual(closed)
    expect(visibleSelection(closed,null,undefined,'needs-reply-24h')).toBeNull()
    expect(job.productId).toBe('product')
    expect(job.recruitment).toBeUndefined()
    expect(review.recruitmentCustomerReview).toBe(true)
    expect(closed.recruitmentAnswered).toBe(false)
    expect(closed.unreadCount).toBe(finished.unreadCount)
    expect(isClosed(closed)).toBe(false)
    expect(isWaitingOnUs(job)).toBe(true)
    expect(needsReplyWithin(job,NEEDS_REPLY_WINDOW_MS,now)).toBe(true)
  })
  it('preserves unverified or mixed cases, new questions, and conflicting outcomes',()=>{
    const customer=[
      fromMessenger({...application,jobAdPrompt:false}),
      fromMessenger({...application,snippet:'Where is my order?'}),
      fromWhatsApp({...correction,lastSnippet:'Apply now'}),
      fromWhatsApp({...correction,orderOnFileAt:iso(2)}),
      fromWhatsApp({...correction,jobAdCorrection:false}),
      fromWhatsApp({...correction,jobAdReview:true}),
    ]
    expect(customer.every(row=>leadWaiting24h(row,now))).toBe(true)
    expect(newestConversations(customer,'job-review',now)).toEqual([])
    expect(newestConversations(customer,'recruitment',now)).toEqual([])
    expect(privateRecruitmentWaiting(fromMessenger({...finished,snippet:'Thanks, when can I start?'}))).toBe(true)
    expect(privateRecruitmentWaiting(fromMessenger({...finished,jobAdReview:true}))).toBe(true)
    expect(leadWaiting({...fromMessenger(application),done:{at:iso(0)}})).toBe(false)
  })
  it('keeps the sales processing queue identical and displays the same counts with private Messenger hints',()=>{
    const check={...messenger,recruitment:false,recruitmentAnswered:false,snippet:'Interested I have a van',jobAdReview:true}
    const payloads={comments:{},marks:{},stars:{},messenger:{conversations:[check,finished]},whatsapp:{contacts:[correction]}}
    const previous={...payloads,messenger:{conversations:[{...check,jobAdReview:false},{...finished,jobAdFinished:false}]},
      whatsapp:{contacts:[{...correction,jobAdFollowup:false,jobAdCorrection:false}]}}
    expect(queueThreads(payloads,now).map(t=>t.key)).toEqual(queueThreads(previous,now).map(t=>t.key))
    const fallback={'/api/inbox?pageId=all':payloads.messenger,'/api/inbox/whatsapp':payloads.whatsapp}
    const html=renderToStaticMarkup(createElement(SWRConfig,{value:{fallback}},createElement(LeadsChannel)))
    const labels=html.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ')
    expect(labels).toContain('Customer replies · 24h 0')
    expect(labels).toContain('Job ad checks 1')
    expect(labels).toContain('Recruitment 1 waiting')
    expect(labels).not.toContain(check.snippet)
  })
})

it('shows current customer holds separately from prior decisions and past job ad labels',()=>{
  const client={...wa,recruitment:false,recruitmentAnswered:false,product:'APPLY NOW',lastSnippet:'I need to change my order'}
  const waiting={...client,waId:'23050000001',product:'Fan',lastSnippet:'Where is my package?'}
  const check={...client,waId:'23050000002',lastSnippet:'Part time',jobAdReview:true}
  const current={reason:'product_unmatched',at:iso(0)}
  const fallback={
    '/api/inbox?pageId=all':{conversations:[]}, '/api/inbox/whatsapp':{contacts:[client,waiting,check]},
    '/api/inbox/comments?pageId=all':{comments:[]}, '/api/inbox/marks':{marks:[]},
    '/api/inbox/ai-agent/threads':{held:{
      [fromWhatsApp(client).key]:current,
      [fromWhatsApp(waiting).key]:{...current,at:iso(3)},
      [fromWhatsApp(check).key]:current,
    }},
  }
  const labels=renderToStaticMarkup(createElement(SWRConfig,{value:{fallback}},createElement(LeadsChannel)))
    .replace(/<[^>]+>/g,' ').replace(/\s+/g,' ')
  expect(labels).toMatch(/1 held now · 2 customer threads waiting · 24h/)
  expect(labels).toContain('Job ad · check customer request')
  expect(labels).toContain('I need to change my order')
  expect(labels).not.toContain('APPLY NOW')
  expect(labels).toContain('Job ad checks 1')
})
