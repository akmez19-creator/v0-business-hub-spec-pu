import { describe, expect, it } from 'vitest'
import { filterThreads, findCustomerThreads, fromComment, fromMessenger, fromWhatsApp } from '@/lib/inbox/unified'
import { queueThreads } from '@/lib/inbox-ai-agent/candidates'
import { AI_AGENT_BUSINESSES } from '@/lib/inbox-ai-agent/contract'
import { aiFirst } from '@/lib/inbox-ai-agent/ai-first'
import {
  clientSilentWithin, includesRecruitment, isAwaitingCustomer, isClosed, isWaitingOnUs, needsCall,
  needsReplyWithin, NEEDS_REPLY_WINDOW_MS, newestConversations, type QueueView,
} from './inbox-behavior'
import { applyAssistResult, newLeadSession, stopSalesAssist } from './inbox-session'

const now = Date.now()
const iso = (hours: number) => new Date(now - hours * 3_600_000).toISOString()
const { pageId, phoneNumberId } = AI_AGENT_BUSINESSES[0]
const wa = {
  phoneNumberId, waId: '23050000000', lastMessageAt: iso(1), lastFromCustomer: true,
  lastSnippet: 'Full time', unreadCount: 1, messageCount: 5, recruitment: true,
}
const messenger = {
  id: 'applicant', pageId, customer: { id: '20000', name: 'Applicant' }, updatedTime: iso(2),
  snippet: 'How do I apply?', lastFromCustomer: true, unreadCount: 1, messageCount: 1, recruitment: true,
}

describe('Recruitment and the Lead Desk', () => {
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
    const work: QueueView[] = ['needs-reply-24h', 'needs-action', 'unread', 'closed', 'client-silent', 'client-silent-24h', 'to-call']
    for (const view of work) {
      expect(includesRecruitment(view)).toBe(false)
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

  it('keeps history, explicit flags, search and order lookups available', () => {
    const row = fromWhatsApp(wa)
    const starred = { ...row, star: { threadKey: row.key, starredAt: iso(1), note: 'Check this', starredBy: 'staff', starredByName: null } }
    expect(includesRecruitment('all')).toBe(true)
    expect(includesRecruitment('starred')).toBe(true)
    expect(newestConversations([starred], 'starred', now)).toEqual([starred])
    expect(newestConversations([starred], 'needs-reply-24h', now)).toEqual([])
    const all = newestConversations([fromMessenger(messenger), row], 'all', now)
    expect(all).toEqual([row, fromMessenger(messenger)])
    expect(findCustomerThreads(all, { phones: [wa.waId] }).threads).toEqual([row])
    expect(filterThreads(all, { query: 'recruitment', channel: 'all', ad: 'all', unreadOnly: false })).toEqual(all)
  })

  it('returns the same account to Sales on the next non-job turn, including mixed or uncertain enquiries', () => {
    const mixed = { ...messenger, recruitment: false, snippet: 'Applying for a job and need to cancel my delivery' }
    const sale = { ...wa, recruitment: undefined, lastSnippet: 'How much is a fan?', latestAdName: 'Delivery rider recruitment' }
    const comment = fromComment({ id: 'comment', needsReply: true, createdTime: iso(1), message: 'What is the price?' })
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
