import 'server-only'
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
