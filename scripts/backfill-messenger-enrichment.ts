// One-time pass: fill name / page / ad on Messenger threads the history
// catch-up created bare. Reuses the app's own enrichMessengerConversation, which
// only ever writes into NULL columns, so nothing already set is overwritten.
// Run: pnpm exec tsx --conditions react-server scripts/backfill-messenger-enrichment.ts [days]
import { enrichMessengerConversation } from '@/lib/messenger/store'
import { connectInboxDatabase } from '@/lib/messenger/pg'

const days = Number(process.argv[2] ?? 3)

async function main() {
  const pg = await connectInboxDatabase()
  const { rows } = await pg.query<{ page_id: string; psid: string; need_name: boolean; need_ad: boolean }>(
    `SELECT c.page_id, c.psid,
            (c.customer_name IS NULL OR c.page_name IS NULL) AS need_name,
            (c.ad_id IS NULL AND EXISTS (SELECT 1 FROM messenger_ad_refs r
               WHERE r.page_id = c.page_id AND r.sender_id = c.psid AND r.ad_name IS NOT NULL)) AS need_ad
       FROM messenger_conversations c
      WHERE c.created_at > now() - make_interval(days => $1)
        AND (c.customer_name IS NULL OR c.page_name IS NULL OR c.ad_id IS NULL)`, [days])
  const todo = rows.filter((r) => r.need_name || r.need_ad)
  console.log(`[backfill] ${todo.length} conversations to enrich`)
  for (const [i, r] of todo.entries()) {
    await enrichMessengerConversation(r.page_id, r.psid, { name: r.need_name, attribution: r.need_ad })
    if ((i + 1) % 10 === 0) console.log(`[backfill] ${i + 1}/${todo.length}`)
  }
  await pg.end()
  console.log('[backfill] done')
}

main().catch((e) => { console.error(e); process.exit(1) })
