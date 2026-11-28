/**
 * One conversation contract for all three channels.
 *
 * Messenger, WhatsApp and comments each have their own transcript endpoint,
 * their own message shape and their own way of addressing a reply. The Leads
 * workspace shows them side by side, so the differences are resolved here
 * once instead of being branched on in the components.
 */

import type { UnifiedThread } from './unified'
import type { ReplyAudit } from './reply-audit'
import { whatsappIdentity, whatsappReplyUnavailable, whatsappTranscriptKey } from './whatsapp-identity'

/** A transcript line, after the per-channel shapes have been flattened. */
export type LeadMessage = {
  id: string
  text: string
  createdAt: string | null
  /** True when the business sent it - drives which side the bubble sits on. */
  fromBusiness: boolean
  /** Non-text payloads, already resolved to something renderable. */
  attachments: { type: string; url: string | null; title?: string | null }[]
  /**
   * Meta delivered no content for this message (error 131060 "This message is
   * unavailable", or a view-once message). Nobody can read it, so it is
   * reviewable, not "missing text".
   */
  unavailable?: boolean
  /** The customer deleted this message. Distinct from never having had content. */
  deleted?: boolean
  /** The customer corrected an earlier message; `text` holds the corrected words. */
  edited?: boolean
  /** The customer reacted to an earlier message with this emoji, rather than writing. */
  reaction?: string | null
}

/**
 * Where to read this thread's history.
 *
 * Comments return null: a comment is a single post reply, not a thread, so
 * there is nothing to fetch and the UI renders the comment body itself.
 */
export function transcriptUrl(thread: UnifiedThread): string | null {
  switch (thread.channel) {
    case 'messenger':
      return (
        `/api/inbox/messages?id=${encodeURIComponent(thread.nativeId)}` +
        (thread.pageId ? `&pageId=${encodeURIComponent(thread.pageId)}` : '')
      )
    case 'whatsapp':
      return whatsappTranscriptKey({ waId: thread.nativeId, phoneNumberId: thread.phoneNumberId })
    default:
      return null
  }
}

type RawMessenger = {
  id: string
  text?: string
  createdTime?: string
  fromPage?: boolean
  attachments?: { type: string; url: string | null; title?: string | null }[]
}

type RawWhatsApp = {
  id: string
  direction: 'in' | 'out'
  type: string
  body: string | null
  mediaId: string | null
  mediaMime: string | null
  mediaUrl?: string | null
  createdAt: string
  editedBody?: string | null
  reactionEmoji?: string | null
}

/** Flatten whichever payload the channel returned into LeadMessage[]. */
export function normaliseMessages(
  thread: UnifiedThread,
  payload: { messages?: unknown[] } | undefined,
): LeadMessage[] {
  const rows = payload?.messages ?? []

  if (thread.channel === 'whatsapp') {
    return (rows as RawWhatsApp[]).map((m) => {
      // An edit IS the message: the words the customer settled on. They arrive
      // with an empty body, so without this the correction is silently dropped.
      const edited = m.type === 'edit' && Boolean((m.editedBody ?? '').trim())
      const reaction = m.type === 'reaction' ? (m.reactionEmoji ?? '') : null
      const text = (m.body ?? '').trim() ? (m.body as string) : edited ? (m.editedBody as string) : ''
      return {
      id: m.id,
      text,
      createdAt: m.createdAt,
      fromBusiness: m.direction === 'out',
      // WhatsApp media is a private id, not a URL: it needs the auth-gated
      // proxy, because lookaside.fbsbx.com 401s without a bearer token.
      attachments:
        m.type !== 'text' && m.mediaId
          ? [{ type: m.mediaMime ?? m.type, url: `/api/inbox/whatsapp/media/${m.mediaId}` }]
          : m.type !== 'text' && m.mediaUrl
            // A photo/video WE sent by link: our own public file, no proxy needed.
            ? [{ type: m.mediaMime ?? m.type, url: m.mediaUrl }]
            : [],
      edited,
      reaction,
      deleted: m.type === 'revoke',
      // Only genuinely contentless rows remain unreadable. A reaction now shows
      // its emoji and an edit shows its words, so neither belongs here.
      // A removed reaction carries an empty emoji, which is a fact we can state
      // rather than an absence of content - so the whole type is excluded here.
      unavailable:
        m.type !== 'text' && !text.trim() && !m.mediaId && !m.mediaUrl &&
        m.type !== 'revoke' && m.type !== 'reaction',
      }
    })
  }

  return (rows as RawMessenger[]).map((m) => ({
    id: m.id,
    text: m.text ?? '',
    createdAt: m.createdTime ?? null,
    fromBusiness: Boolean(m.fromPage),
    attachments: m.attachments ?? [],
  }))
}

/**
 * The transcript in the shape the AI endpoint wants.
 *
 * A comment has no history, so its own text becomes the single customer turn -
 * otherwise the model would be asked to reply to an empty conversation.
 */
export type AssistTurn = {
  from: 'customer' | 'business'
  text: string
  createdAt?: string
  /** Messenger message id; lets the server refresh an expired media link. */
  id?: string
  /** Customer photos/videos/shares for the server to read before drafting. */
  attachments?: { type: string; url: string | null; title?: string | null }[]
}

export function toTurns(
  thread: UnifiedThread,
  messages: LeadMessage[],
): AssistTurn[] {
  if (thread.channel === 'comment') {
    return thread.snippet ? [{ from: 'customer', text: thread.snippet }] : []
  }
  return messages
    .filter((m) => m.text.trim() || (m.reaction ?? '').trim() || (!m.fromBusiness && m.attachments.length))
    .map((m) => ({
      from: m.fromBusiness ? 'business' : 'customer',
      // A bare reaction has no text, but it is the customer answering. Describing
      // it keeps the model from treating an acknowledged message as unanswered.
      text: m.text.trim() ? m.text : `(reacted ${m.reaction} to the previous message)`,
    id: m.id,
    ...(m.createdAt ? { createdAt: m.createdAt } : {}),
    ...(!m.fromBusiness && m.attachments.length ? { attachments: m.attachments } : {}),
    }))
}

export type SendResult = {
  success: boolean
  error?: string
  /** Messenger only: the reply went out under the human agent tag. */
  usedHumanAgentTag?: boolean
}

/**
 * Send a reply on whichever channel the lead came in on.
 *
 * Each channel is addressed differently: Messenger by PSID as a specific Page,
 * WhatsApp by business phone number plus customer wa_id, and a comment by its own comment id.
 */
export type LeadAttachment = { url: string; kind: 'image' | 'video'; mime: string }

/**
 * `audit` describes what the agent did against the AI draft (lib/inbox/reply-audit);
 * the server stores it next to the send so the admin can review the gap.
 */
export async function sendLeadReply(thread: UnifiedThread, text: string, media: LeadAttachment | null = null, audit: ReplyAudit | null = null): Promise<SendResult> {
  const body = text.trim()
  if (!body && !media) return { success: false, error: 'Message is empty' }
  if (media && thread.channel === 'comment') return { success: false, error: 'Photos and videos cannot be sent in a comment reply.' }
  if (!thread.recipientId) {
    return { success: false, error: 'This lead has no address to reply to.' }
  }

  const post = async (url: string, payload: Record<string, unknown>) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, audit: audit ?? undefined }),
    })
    return (await res.json()) as SendResult
  }

  switch (thread.channel) {
    case 'messenger':
      return post('/api/inbox/send', {
        recipientId: thread.recipientId,
        text: body,
        pageId: thread.pageId ?? undefined,
        media: media ?? undefined,
      })
    case 'whatsapp': {
      const sender = { waId: thread.recipientId, phoneNumberId: thread.phoneNumberId, canSend: thread.canSend }
      const unavailable = whatsappReplyUnavailable(sender)
      if (unavailable) return { success: false, error: unavailable }
      const identity = whatsappIdentity(sender)!
      return post('/api/inbox/whatsapp', { ...identity, message: body, media: media ?? undefined })
    }
    default:
      if (!thread.pageId) return { success: false, error: 'This comment has no Page attached.' }
      return post('/api/inbox/comments', {
        action: 'reply',
        commentId: thread.recipientId,
        pageId: thread.pageId,
        message: body,
      })
  }
}
