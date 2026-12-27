import 'server-only'
import type { Client } from 'pg'
import { messengerUpload, whatsappUpload } from '@/lib/recruitment/upload-proof'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { recruitmentGreetingLanguage } from '@/lib/recruitment/routing'
import { jobReply } from '@/lib/recruitment/sales-guard'

/** Messenger drafts receive a browser transcript. Verify the greeting against
 * the current Page, sender and message before checking its own referral. */
export async function messengerRecruitmentGreeting(
  pageId: string | null | undefined, customerId: string | null | undefined,
  turn?: { id?: string; from?: string; text?: string },
) {
  if (turn?.from !== 'customer' || typeof turn.id !== 'string' || !turn.id ||
      typeof turn.text !== 'string' || !recruitmentGreetingLanguage(turn.text) ||
      !Object.values(AUTOPILOT_BUSINESSES).some(b => b.pageId === pageId) ||
      typeof customerId !== 'string' || !/^\d{5,30}$/.test(customerId)) return false
  const db = await connectInboxDatabase().catch(() => null)
  if (!db) return false
  try {
    const { rows: [latest] } = await db.query(
      `SELECT mid, direction, body FROM public.messenger_messages
       WHERE page_id=$1 AND psid=$2 ORDER BY created_at DESC, mid DESC LIMIT 1`, [pageId, customerId])
    if (latest?.direction !== 'in' || latest.mid !== turn.id || latest.body?.trim() !== turn.text.trim()) return false
    return await jobReply({ db, channel: 'messenger', inboundId: latest.mid, text: latest.body })
  } catch {
    // Preserve ordinary drafts when the optional referral check is unavailable.
    return false
  } finally {
    await db.end().catch(() => {})
  }
}

/** Match only a native upload without a customer caption, already recorded
 * against this exact application and business. Return IDs, never media.
 * An ad click or a previous application alone cannot suppress a sales photo. */
export async function applicantUploads(
  channel: 'messenger' | 'whatsapp', owner: string | null | undefined, contact: string | null | undefined,
  ids: string[], snapshot?: Client,
): Promise<Set<string>> {
  const business = Object.values(AUTOPILOT_BUSINESSES).find(b =>
    (channel === 'messenger' ? b.pageId : b.phoneNumberId) === owner)
  if (!business || !contact || !/^\d{5,30}$/.test(contact) || !ids.length) return new Set()
  const db = snapshot ?? await connectInboxDatabase()
  try {
    const schema = await db.query("select to_regclass('recruitment.turns') is not null and to_regclass('recruitment.applicants') is not null as installed")
    if (!schema.rows[0]?.installed) return new Set()
    const source = channel === 'messenger'
      ? `select mid as id, created_at, body from public.messenger_messages m
         where page_id=$1 and psid=$2 and mid=any($3::text[]) and ${messengerUpload}`
      : `select id, created_at, body from public.whatsapp_messages m
         where phone_number_id=$1 and wa_id=$2 and id=any($3::text[]) and ${whatsappUpload}`
    const { rows } = await db.query(`
      select f.id from (${source}) f
      join recruitment.turns t on t.channel=$4 and t.inbound_id=f.id and t.received=f.created_at
      join recruitment.applicants a on a.id=t.applicant_id and a.channel=t.channel
      where not t.restricted and a.contact=$2 and a.business=$5
        and t.body=coalesce(nullif(f.body,''),'[Attachment]')`, [owner, contact, ids, channel, business.code])
    return new Set(rows.map(row => row.id as string))
  } finally {
    if (!snapshot) await db.end().catch(() => {})
  }
}
