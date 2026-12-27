import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SWRConfig } from 'swr'
import { LeadsChannel } from './leads-channel'
import { LeadConversation } from './lead-conversation'
import { exactOrderThread, filterThreads, findCustomerThreads, fromComment, fromMessenger, fromWhatsApp, isClientThread } from '@/lib/inbox/unified'
import { queueThreads } from '@/lib/inbox-ai-agent/candidates'
import { AI_AGENT_BUSINESSES } from '@/lib/inbox-ai-agent/contract'
import { aiFirst } from '@/lib/inbox-ai-agent/ai-first'
import {
  clientSilentWithin, isAwaitingCustomer, isClosed, isWaitingOnUs, jobCommentWaiting, leadWaiting, needsCall,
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
  it('renders unanswered job counts alongside clients and keeps uncertain public comments visible', () => {
    const fallback = {
      '/api/inbox?pageId=all': { conversations: [messenger, { ...messenger, id: 'next', customer: { id: '33333', name: 'Waiting rider' }, recruitmentAnswered: false }] },
      '/api/inbox/whatsapp': { contacts: [wa] },
      '/api/inbox/comments?pageId=all': { comments: [
        { id: 'post', message: 'Public job question', createdTime: iso(1), needsReply: true, replies: [] },
        { id: 'job', message: 'Driver application', createdTime: iso(49), needsReply: true, replies: [], jobAdComment: true },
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
    expect(labels).toMatch(/2 shown · 2 waiting/)
    expect(labels).toMatch(/Starred · flagged by the team 2/)
    expect(labels).toMatch(/Needs reply · 24h 2/)
    expect(labels).toMatch(/No reply · 24h 0 All 3/)
    expect(labels).toContain('Job comments 1 waiting · 2 total')
    expect(labels).toContain('Public job question')
    expect(labels).toContain('Waiting rider')
    expect(labels).toContain('Recruitment · waiting')
    expect(labels).not.toMatch(/Full time|Applicant|Saved applicant flag|Driver application|Saved job flag/)
  })
  it('keeps unanswered private applicants visible while keeping them outside sales automation', () => {
    const chat = fromWhatsApp({ ...wa, recruitmentAnswered: false })
    const star = { threadKey: chat.key, starredAt: iso(1), note: 'Follow up', starredBy: 'staff', starredByName: null }
    const waiting = [{ ...chat, star }, fromMessenger({ ...messenger, recruitmentAnswered: undefined })]
    expect(waiting.every(row => leadWaiting(row) && !isWaitingOnUs(row) && !isClientThread(row))).toBe(true)
    for (const view of ['needs-reply-24h', 'all', 'needs-action', 'unread'] as const)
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
  it('keeps a verified job close in All and search, and counts unverified thanks as waiting', () => {
    const last = { messageCount: 3, recruitmentAnswered: false, lastFromCustomer: true }
    const chats = [
      fromWhatsApp({ ...wa, ...last, lastSnippet: 'Thanks', recruitmentClosingAck: true }),
      fromMessenger({ ...messenger, ...last, snippet: 'OK', recruitmentClosingAck: true }),
    ]
    expect(newestConversations(chats, 'all', now)).toEqual(chats)
    expect(filterThreads(chats, {channel: 'all', ad: 'all', query: 'recruitment', unreadOnly: false})).toEqual(chats)
    expect(newestConversations(chats, 'needs-reply-24h', now)).toEqual([])
    expect(newestConversations(chats, 'needs-action', now)).toEqual([])
    expect(chats.every(chat => isClosed(chat) && !leadWaiting(chat) && !isClientThread(chat))).toBe(true)
    const uncertain = [
      fromWhatsApp({ ...wa, ...last, lastSnippet: 'Thanks' }),
      fromMessenger({ ...messenger, ...last, snippet: 'OK' }),
    ]
    expect(newestConversations(uncertain, 'needs-reply-24h', now)).toEqual(uncertain)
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
    expect(newestConversations(rows, 'needs-reply-24h', now)).toEqual([job, client])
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
    const work: QueueView[] = ['all', 'starred', 'needs-reply-24h', 'needs-action', 'unread', 'closed', 'client-silent', 'client-silent-24h', 'to-call']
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
