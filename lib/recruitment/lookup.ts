import 'server-only'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { isRecruitmentAdName } from './routing'

type Reader = { query(sql: string, args?: unknown[]): Promise<{ rows: Record<string,unknown>[] }> }

// Use a specific turn or recent click, never a permanent flag on the contact.
export async function recruitmentSignal(input: {
  channel: string, inboundId: string | null, outboundId?: string | null, adId?: string | null, db?: Reader
}): Promise<boolean> {
  if (!input.inboundId && !input.outboundId && !input.adId) return false
  const owned = input.db ? null : await connectInboxDatabase().catch(() => null)
  const db = input.db ?? owned
  if (!db) return false
  try {
    // A restored database or rolling deployment may lack the optional schema.
    if (input.db && !(await db.query("select to_regclass('recruitment.turns') is not null as found")).rows[0]?.found) return false
    const hit=(await db.query(`with source as (
      select coalesce(m.raw#>>'{referral,ad_id}',m.raw#>>'{message,referral,ad_id}',r.ad_id) as ad,r.ad_name
      from public.messenger_messages m left join lateral (
        select ad_id,ad_name from public.inbox_ad_clicks k where k.channel='messenger' and k.page_id=m.page_id
        and k.customer_id=m.psid and k.clicked_at between m.created_at-interval '10 minutes' and m.created_at+interval '1 minute'
        order by clicked_at desc limit 1) r on true where $1='messenger' and m.mid=$2 and m.direction='in'
      union all
      select ad_id,ad_headline from public.whatsapp_messages where $1='whatsapp' and id=$2 and direction='in'
    ) select exists(select from recruitment.turns where channel=$1 and (inbound_id=$2 or outbound_id=$3))
      or exists(select from recruitment.control where settings->'adIds' ? $4::text
      or settings->'adIds' ? (select ad from source)) as found,(select ad_name from source) as label`,
      [input.channel,input.inboundId,input.outboundId ?? null,input.adId ?? null])).rows[0]
    return Boolean(hit?.found) || isRecruitmentAdName(typeof hit?.label==='string'?hit.label:null)
  } catch { return false }
  finally { await owned?.end().catch(() => {}) }
}
