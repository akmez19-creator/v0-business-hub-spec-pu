import 'server-only'
import { createHash } from 'node:crypto'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { applicantUploads } from '@/lib/inbox/draft-recruitment'
import { jobReply } from '@/lib/recruitment/sales-guard'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import { requireWhatsAppInboxUser, requireWhatsAppNumber, validateWhatsAppScope } from '@/lib/whatsapp/number-scope'
import { getDraftReadiness } from './draft-readiness'
import { buildWhatsAppDraftHistory, freshReadableWhatsAppText, isUnreadableRow, WhatsAppDraftBlocked, type DraftMessage } from './draft-policy'
import { currentDeliveryPin, withoutPinMetadata, type DeliveryPinEvidence } from './delivery-pin'
import type { DatedTurn } from '@/lib/inbox/thread-subject'

export type WhatsAppDraftContext = {
  waId: string
  phoneNumberId: string
  transcript: string
  turns: DatedTurn[]
  deliveryPinSince: (at?: number) => DeliveryPinEvidence | null
  fingerprint: string
  contextVersion: number
  /** Set when the transcript carries attachment markers the agent chose to draft over. */
  attachmentsReviewed: boolean
  attachmentCount: number
  standaloneQuoteOnly: boolean
  recruitmentReview: boolean
}

export const unreadWhatsAppContext = () => new WhatsAppDraftBlocked('CONTEXT_INCOMPLETE', 'Some messages in this conversation cannot be read by the AI. Review them, then draft anyway or reply manually.')

/** Read the actual stored conversation, never a browser-supplied selection of turns. */
export async function loadWhatsAppDraftContext(
  waId: unknown,
  phoneNumberId: unknown,
  expectedContextVersion: unknown,
  options: { attachmentsReviewed?: boolean; allowStandaloneQuote?: boolean; checkRecruitment?: boolean } = {},
): Promise<WhatsAppDraftContext> {
  validateWhatsAppScope(waId, phoneNumberId)
  const phone = phoneNumberId as string
  await requireWhatsAppInboxUser()
  await requireWhatsAppNumber(phone)
  const readiness = await getDraftReadiness({ waId: waId as string, phoneNumberId: phone })
  const attachmentsReviewed = options.attachmentsReviewed === true
  const standaloneQuoteOnly = !attachmentsReviewed && readiness.draftReasons.length > 0
  if (standaloneQuoteOnly && !options.allowStandaloneQuote) throw unreadWhatsAppContext()
  if (!Number.isSafeInteger(expectedContextVersion) || expectedContextVersion !== readiness.contextVersion) {
    throw new WhatsAppDraftBlocked('CONTEXT_CHANGED', 'The conversation changed. Refresh it before creating an AI draft.')
  }
  const db = await connectInboxDatabase()
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const contact = (await db.query(
      'SELECT activity_version FROM whatsapp_conversations WHERE wa_id=$1 AND phone_number_id=$2', [waId, phone],
    )).rows[0]
    if (!contact) throw new WhatsAppDraftBlocked('NO_CONVERSATION', 'No conversation was found on this business number.', 404)
    if (standaloneQuoteOnly && Number(contact.activity_version) !== readiness.contextVersion) {
      throw new WhatsAppDraftBlocked('CONTEXT_CHANGED', 'A new message changed this conversation. Refresh it before creating another AI draft.')
    }
    const originals = (await db.query(
      `SELECT id,wa_id,direction,type,body,media_id,created_at
       FROM whatsapp_messages
       WHERE wa_id=$1 AND phone_number_id=$2 ORDER BY created_at DESC,id DESC LIMIT 101`, [waId, phone],
    )).rows as { id: string; direction: string; type: string; body: string | null; media_id: string | null; created_at: string | Date }[]
    type Turn = DraftMessage & { id: string; at: number }
    const time = (value: string | Date) => (value instanceof Date ? value.getTime() : Date.parse(value))
    const rows: Turn[] = originals.map(row => ({
      id: row.id, direction: row.direction, type: row.type, body: row.body, media_id: row.media_id ?? null, at: time(row.created_at),
    }))
    rows.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id))
    const chronological = rows.slice().reverse()
    const freshText = standaloneQuoteOnly ? freshReadableWhatsAppText(chronological) : null
    if (standaloneQuoteOnly && !freshText) throw unreadWhatsAppContext()
    const scopedRows = freshText ? [freshText] : chronological
    // A reviewed WhatsApp document normally carries its filename as a
    // caption. Keep only the gap marker for verified applicant uploads.
    // Keep the native rows for version, fingerprint and delivery checks.
    const uploads = attachmentsReviewed
      ? await applicantUploads('whatsapp', phone, waId as string, scopedRows
        .filter(row => row.direction === 'in' && row.type === 'document' && row.media_id && row.body)
        .map(row => row.id), db)
      : new Set<string>()
    const history = buildWhatsAppDraftHistory(scopedRows.map(row => ({
      ...withoutPinMetadata(uploads.has(row.id) ? { ...row, body: null } : row), at: row.at,
    })), { attachmentsReviewed })
    const deliveryPinSince = (at?: number) => currentDeliveryPin(at === undefined ? scopedRows : scopedRows.filter((row) => row.at >= at))
    // Every turn the model reads as a marker rather than words: media, blanks and lost text.
    const attachmentCount = rows.filter(isUnreadableRow).length
    const fingerprint = createHash('sha256').update(JSON.stringify([contact.activity_version, rows])).digest('hex')
    // A contact may have clicked both a product and a job ad. Use only the
    // latest stored turn in this number's snapshot, never the contact's ad.
    const latest = scopedRows.at(-1)
    const recruitmentReview = options.checkRecruitment === true && latest?.direction === 'in' &&
      Object.values(AUTOPILOT_BUSINESSES).some(b => b.phoneNumberId === phone) &&
      (uploads.has(latest.id) || await jobReply({ db, channel: 'whatsapp', inboundId: latest.id, text: typeof latest.body === 'string' ? latest.body : null }))
    await db.query('COMMIT')
    return { waId: waId as string, phoneNumberId: phone, ...history, deliveryPinSince, fingerprint, contextVersion: readiness.contextVersion, attachmentsReviewed, attachmentCount, standaloneQuoteOnly, recruitmentReview }
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    await db.end().catch(() => {})
  }
}

/** Discard a draft if an agent/customer message arrived while the model was running. */
export async function assertWhatsAppDraftContextCurrent(context: WhatsAppDraftContext): Promise<void> {
  const latest = await loadWhatsAppDraftContext(context.waId, context.phoneNumberId, context.contextVersion, {
    attachmentsReviewed: context.attachmentsReviewed,
    allowStandaloneQuote: context.standaloneQuoteOnly,
  })
  if (latest.fingerprint !== context.fingerprint || latest.standaloneQuoteOnly !== context.standaloneQuoteOnly) {
    throw new WhatsAppDraftBlocked('CONTEXT_CHANGED', 'A new message changed this conversation. Refresh it before creating another AI draft.')
  }
}
