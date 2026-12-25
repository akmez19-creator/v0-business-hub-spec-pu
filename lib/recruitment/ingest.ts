import 'server-only'
import type { Client } from 'pg'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import { audit, control, type RecordRow } from './store'
import { classifyRecruitment, isRecruitmentAdName } from './routing'

const businesses = Object.values(AUTOPILOT_BUSINESSES)
export const ownerOf = (a: Pick<RecordRow,'business'|'channel'>) => {
  const business = businesses.find(x=>x.code===a.business)!
  return a.channel==='messenger'?business.pageId:business.phoneNumberId
}

// Keep the normal webhook acknowledgement and inbox writes independent. Only inspect
// the two configured businesses, from installation forward. Never import CSVs or receipts.
const incoming = `
with incoming as (
  select 'messenger' as channel,m.page_id as owner,m.psid as contact,m.mid as id,m.body,m.created_at,
    c.customer_name as name,coalesce(m.raw#>>'{referral,ad_id}',m.raw#>>'{message,referral,ad_id}',r.ad_id) as ad,
    r.ad_name as ad_name,coalesce(m.raw#>>'{message,mid}'=m.mid and m.raw#>>'{sender,id}'=m.psid
      and m.raw#>>'{message,text}'=m.body and m.raw#>'{message,attachments}' is null,false) as plain,
    prev.body as previous,prev.direction as prev_direction,prev.mid as previous_id
  from public.messenger_conversations c join public.messenger_messages m using(page_id,psid)
  left join lateral (select k.ad_id,k.ad_name from public.inbox_ad_clicks k where k.channel='messenger'
    and k.page_id=m.page_id and k.customer_id=m.psid
    and k.clicked_at between m.created_at-interval '10 minutes' and m.created_at+interval '1 minute'
    order by k.clicked_at desc limit 1) r on true
  left join lateral (select body,direction,mid from public.messenger_messages p where p.page_id=m.page_id and p.psid=m.psid
    and p.created_at between m.created_at-interval '7 days' and m.created_at and (p.created_at,p.mid)<(m.created_at,m.mid)
    order by p.created_at desc,p.mid desc limit 1) prev on true
  where c.last_message_at >= $1 and m.page_id=any($3::text[]) and m.direction='in'
    and m.created_at between $1 and $2 and coalesce(m.raw->>'imported','false')<>'true'
  union all
  select 'whatsapp',m.phone_number_id,m.wa_id,m.id,m.body,m.created_at,c.profile_name,m.ad_id,m.ad_headline,
    coalesce(m.type='text' and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id and m.raw#>>'{text,body}'=m.body
      and m.raw->'context' is null and coalesce(m.raw#>>'{_inbox,contentSource}','')='webhook',false),
    prev.body,prev.direction,prev.id
  from public.whatsapp_conversations c join public.whatsapp_messages m using(phone_number_id,wa_id)
  left join lateral (select body,direction,id from public.whatsapp_messages p where p.phone_number_id=m.phone_number_id
    and p.wa_id=m.wa_id and p.created_at between m.created_at-interval '7 days' and m.created_at
    and (p.created_at,p.id)<(m.created_at,m.id) and p.type<>'external' order by p.created_at desc,p.id desc limit 1) prev on true
  where c.last_message_at >= $1 and m.phone_number_id=any($4::text[]) and m.direction='in' and m.type<>'external'
    and m.created_at between $1 and $2 and coalesce(m.raw->>'imported','false')<>'true'
)
select i.*,exists(select from recruitment.turns t where t.channel=i.channel
  and (t.inbound_id=i.previous_id or t.outbound_id=i.previous_id)) as previous_job
from incoming i where not exists(select from recruitment.turns t where t.channel=i.channel and t.inbound_id=i.id)
order by i.created_at,i.id`

export async function ingest(db:Client):Promise<{id:string,inbound:string}[]> {
  const c=await control(db,true)
  const now = (await db.query('select now() as at')).rows[0].at as Date
  const from = new Date(Math.max(c.installed_at.getTime(),c.last_scan.getTime()-120000,now.getTime()-86400000))
  const rows=(await db.query(incoming,[from,now,businesses.map(b=>b.pageId),businesses.map(b=>b.phoneNumberId)])).rows
  const seen=new Set<string>()
  const latest=new Map<string,string>()
  for (const m of rows) {
    const business=businesses.find(b=>(m.channel==='messenger'?b.pageId:b.phoneNumberId)===m.owner)
    if (!business || !/^\d{5,30}$/.test(m.contact)) continue
    const jobAd= (!!m.ad && c.settings.adIds.includes(m.ad)) || isRecruitmentAdName(m.ad_name)
    const prev=classifyRecruitment({text:m.previous??'',recentJob:false})
    const recentJob=m.previous_job || seen.has(m.channel+':'+m.previous_id) || prev!=='other'
    const recentSales=prev==='mixed' || /\b(?:order|commande|delivery date|price|buy|product|refund|rs\.?\s*\d+)\b/i.test(m.previous??'') && prev!=='job' && !m.previous_job
    const kind=classifyRecruitment({text:m.body??'',jobAd,recentJob,recentSales})
    if (kind==='other') continue
    // A mixed request stays with staff even if the next bubble looks routine.
    const mixed=kind==='mixed'
    const name=m.name?.trim().slice(0,100)||'Applicant · '+m.contact.slice(-4)
    const a=(await db.query(`insert into recruitment.applicants(channel,business,contact,name,stage)
      values($1,$2,$3,$4,$5) on conflict(business,channel,contact) do update set updated_at=now()
      returning id,stage`,[m.channel,business.code,m.contact,name,c.settings.intake==='waitlist'?'waitlist':'new'])).rows[0]
    const reason=mixed?'Mixed enquiry. Coordinate with Lead Desk before replying.':!m.plain?'Check the original message and any attachments.':null
    await db.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,restricted,reason)
      values($1,$2,$3,$4,$5,$6,$7)`,[m.channel,m.id,a.id,m.created_at,mixed?'[Recruitment and customer enquiry]':m.body?.slice(0,4000)||'[Attachment]',mixed,reason])
    seen.add(m.channel+':'+m.id)
    latest.set(a.id,m.id)
    await audit(db,null,name+' · '+(mixed?'Mixed enquiry for review':'New '+m.channel+' enquiry'),a.id)
  }
  const failures=await db.query(`update recruitment.turns t set status='failed',resolved=false,
    reason='WhatsApp reported a failed send. Check the original conversation before following up.'
    from recruitment.applicants a,public.whatsapp_messages w where t.applicant_id=a.id and t.channel='whatsapp'
    and t.status='sent' and t.outbound_id=w.id and w.wa_id=a.contact and w.direction='out' and w.status='failed'
    and w.phone_number_id=case when a.business='MBM' then $1 else $2 end returning t.applicant_id`,
    [AUTOPILOT_BUSINESSES.made_by_moris.phoneNumberId,AUTOPILOT_BUSINESSES.destockage.phoneNumberId])
  for (const failure of failures.rows) await audit(db,null,'WhatsApp delivery failed',failure.applicant_id)
  await db.query('update recruitment.control set last_scan=$1 where singleton',[now])
  return c.settings.mode==='automatic'?[...latest].map(([id,inbound])=>({id,inbound})):[]
}
