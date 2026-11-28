/**
 * Calibrates lib/inbox/confirmation-gate against what the agents actually did.
 *
 * Run: NODE_TLS_REJECT_UNAUTHORIZED=0 pnpm exec tsx --conditions react-server scripts/calibrate-confirmation-gate.ts
 *
 * Reads inbox_reply_audits (last 4 days) for drafts that carried the ORDER
 * CONFIRMATION template and splits them by outcome:
 *   ACCEPTED - the agent sent the template unchanged. A hold here is a false
 *              positive: it would have cost an automated reply. Target: 0.
 *   REJECTED - the agent threw the template away and typed something else.
 *              A hold here is a catch; the rest fall to the route's
 *              missing-phone / missing-locality guard, the product rule, or
 *              plain agent choice.
 * 8 Oct 2026: 0/167 accepted held, 8/33 rejected held.
 */

import { connectInboxDatabase } from '@/lib/messenger/pg'
import { confirmationHold } from '@/lib/inbox/confirmation-gate'

async function main() {
  const pg = await connectInboxDatabase()
  const { rows } = await pg.query<{ k: string; id: number; customer: string; sent: string | null; open: boolean }>(`
    select case when origin='ai' then 'A' else 'R' end k, id, coalesce(customer_text,'') customer,
      case when origin<>'ai' then left(regexp_replace(sent_text, '\\s+', ' ', 'g'), 70) end sent,
      (sent_order is not null and exists (
         select 1 from deliveries d where d.contact_1 = sent_order->>'contact1' and d.created_at < inbox_reply_audits.created_at and d.status in ('pending','assigned'))) as open
    from inbox_reply_audits
    where ai_draft ilike '%Order Confirmation%' and created_at > now() - interval '4 days'
      and (origin='ai' or (origin in ('ai_replaced','ai_edited') and sent_text not ilike '%Order Confirmation%'))
    order by k, id desc`)
  await pg.end()
  const short = (s: string) => s.replace(/\s+/g, ' ').slice(0, 80)
  let aHold = 0, aTotal = 0, rHold = 0, rTotal = 0
  console.log('== ACCEPTED (agent sent the confirmation as-is) - a hold here is a FALSE POSITIVE ==')
  for (const r of rows.filter((r) => r.k === 'A')) {
    aTotal++
    const h = confirmationHold(r.customer, { hasOpenOrder: r.open })
    if (h) { aHold++; console.log(`  FP? #${r.id} [${h}] open=${r.open} ${short(r.customer)}`) }
  }
  console.log(`  ${aHold}/${aTotal} accepted confirmations would be held`)
  console.log('\n== REJECTED (agent threw the confirmation away) ==')
  for (const r of rows.filter((r) => r.k === 'R')) {
    rTotal++
    const h = confirmationHold(r.customer, { hasOpenOrder: r.open })
    if (h) { rHold++; console.log(`  hold #${r.id} [${h}] open=${r.open} ${short(r.customer)}  => agent: ${r.sent}`) }
  }
  console.log(`  ${rHold}/${rTotal} rejected confirmations would be held (the rest: missing phone/locality guard, product rule, or agent choice)`)
  process.exit(aHold ? 1 : 0)
}
main().catch((e) => { console.error(e); process.exit(1) })
