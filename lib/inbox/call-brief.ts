import { generateText, Output } from 'ai'
import { z } from 'zod'
import { withStandbyModel } from '@/lib/ai/standby'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import type { CallBrief } from '@/lib/inbox/call-list'

type Message = { id: string; direction: 'in' | 'out'; body: string | null; type: string; created_at: string; ad_headline: string | null }

const schema = z.object({
  brief: z.string().describe('Two short sentences, in English, for a colleague about to phone this customer: what they wanted (product, quantity, colour if said), then where the chat stopped (what we asked, that they went quiet). No greetings, no advice.'),
  product: z.string().nullable().describe('The product they are interested in, as named in the chat or the ad; null if none'),
  intent: z.enum(['wants-to-buy', 'asked-price', 'asked-info', 'unclear']),
})

const ASK_PLACE = /\b(delivery (place|address|location|locality)|where (do you|should we) deliver|which (area|region|locality)|votre (adresse|localit[eé]|r[eé]gion)|ki landrwa|ki plas|adresse de livraison|lokalite)\b/i
const ASK_CONFIRM = /\b(confirm|confirmer|confirmation|ok pou nou|shall we book|book (it|your order)|valider)\b/i

/**
 * Build (or reuse) the brief for one WhatsApp lead. Facts come straight from
 * the messages and ledgers; only the two-sentence summary is the model's.
 */
export async function buildCallBrief(thread: { key: string; phoneNumberId: string; waId: string }): Promise<CallBrief> {
  const db = await connectInboxDatabase()
  try {
    const [{ rows: messages }, { rows: ladder }, { rows: orders }, { rows: cached }] = await Promise.all([
      db.query<Message>(
        `SELECT id, direction, body, type, to_char(created_at AT TIME ZONE 'Indian/Mauritius', 'YYYY-MM-DD"T"HH24:MI') AS created_at, ad_headline FROM public.whatsapp_messages
         WHERE phone_number_id=$1 AND wa_id=$2 AND type<>'external' AND COALESCE(raw->>'imported','false')<>'true'
         ORDER BY created_at DESC, id DESC LIMIT 40`,
        [thread.phoneNumberId, thread.waId],
      ),
      db.query<{ step: number; state: string; sent_at: string | null }>(
        `SELECT step, state, sent_at FROM public.inbox_autopilot_followups
         WHERE channel='whatsapp' AND owner_id=$1 AND customer_id=$2 AND created_at>now()-interval '7 days' ORDER BY created_at DESC`,
        [thread.phoneNumberId, thread.waId],
      ),
      db.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM public.deliveries
         WHERE regexp_replace(coalesce(contact_1,''),'\\D','','g') LIKE '%' || right($1, 7)
            OR regexp_replace(coalesce(contact_2,''),'\\D','','g') LIKE '%' || right($1, 7)`,
        [thread.waId],
      ),
      db.query<{ brief: string; product: string | null; intent: string; last_message_at: string | null; generated_at: string }>(
        'SELECT brief, product, intent, last_message_at, generated_at FROM public.inbox_call_briefs WHERE thread_key=$1',
        [thread.key],
      ),
    ])
    const ordered = [...messages].reverse()
    const lastMessageAt = ordered.at(-1)?.created_at ?? null
    const sentReattacks = ladder.filter((r) => r.state === 'sent')
    const ours = ordered.filter((m) => m.direction === 'out')
    const lastOurText = [...ours].reverse().find((m) => m.body?.trim())?.body ?? ''
    const facts: CallBrief['facts'] = {
      customerMessages: ordered.filter((m) => m.direction === 'in').length,
      ourMessages: ours.length,
      reattacks: sentReattacks.length,
      lastReattackAt: sentReattacks[0]?.sent_at ?? null,
      weAskedFor: !lastOurText ? null : ASK_PLACE.test(lastOurText) ? 'delivery-place' : ASK_CONFIRM.test(lastOurText) ? 'confirmation' : 'other',
      previousOrders: Number(orders[0]?.n ?? 0),
    }

    const hit = cached[0]
    if (hit && (hit.last_message_at ?? null) === lastMessageAt) {
      return { brief: hit.brief, product: hit.product, intent: hit.intent as CallBrief['intent'], lastMessageAt, generatedAt: hit.generated_at, facts }
    }

    const adHeadline = ordered.find((m) => m.ad_headline)?.ad_headline ?? null
    const transcript = ordered
      .map((m) => `${m.direction === 'in' ? 'Customer' : 'Us'} (${m.created_at.slice(0, 16).replace('T', ' ')}): ${m.body?.trim() || (m.type === 'image' ? '[image]' : m.type === 'audio' ? '[voice note]' : `[${m.type}]`)}`)
      .join('\n')
      .slice(-6000)
    const { value } = await withStandbyModel((model) =>
      generateText({
        model,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(15_000),
        system: 'You summarise a WhatsApp sales chat for a colleague who is about to phone the customer because they stopped answering. Be factual and brief. Mauritian customers write in Creole, French or English; the brief is in English.',
        messages: [{ role: 'user', content: `${adHeadline ? `They came from the ad: "${adHeadline}".\n` : ''}Chat:\n${transcript}` }],
        experimental_output: Output.object({ schema }),
      }),
    )
    const out = value.experimental_output
    const brief = out.brief.trim().slice(0, 600)
    const generatedAt = new Date().toISOString()
    await db.query(
      `INSERT INTO public.inbox_call_briefs(thread_key, brief, product, intent, last_message_at, generated_at) VALUES($1,$2,$3,$4,$5,$6)
       ON CONFLICT (thread_key) DO UPDATE SET brief=EXCLUDED.brief, product=EXCLUDED.product, intent=EXCLUDED.intent, last_message_at=EXCLUDED.last_message_at, generated_at=EXCLUDED.generated_at`,
      [thread.key, brief, out.product, out.intent, lastMessageAt, generatedAt],
    )
    return { brief, product: out.product, intent: out.intent, lastMessageAt, generatedAt, facts }
  } finally {
    await db.end().catch(() => undefined)
  }
}
