import type { Client } from 'pg'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import type { Turn } from './store'
import { verifiedAdTextSql } from './ad-text'
import { isStaffForm } from './staff-form'
import { recruitmentGreetingLanguage } from './routing'

// Compare the recent transcript to the original channel without importing sales
// messages into Recruitment. Only the exact team questionnaire can drive intake.
export async function channelHistory(db:Client, histories: Map<string,Turn[]>) {
  if (!histories.size) return
  const b=AUTOPILOT_BUSINESSES
  const events=await db.query(`
    select a.id as app, e.* from recruitment.applicants a
    cross join lateral (
      (select m.id, m.direction, m.created_at, m.body,
        coalesce(m.status in ('sent','delivered','read') and m.type='text',false) as delivered,
        coalesce((${verifiedAdTextSql}),false) as recovered
        from public.whatsapp_messages m where a.channel='whatsapp'
        and m.phone_number_id=case a.business when 'MBM' then $2 else $3 end and m.wa_id=a.contact
        order by m.created_at desc,m.id desc limit 32)
      union all
      (select mid,direction,created_at,body,true,false from public.messenger_messages
        where a.channel='messenger' and page_id=case a.business when 'MBM' then $4 else $5 end and psid=a.contact
        order by created_at desc,mid desc limit 32)
    ) e where a.id=any($1::uuid[]) order by a.id,e.created_at,e.id`,
    [[...histories.keys()],b.made_by_moris.phoneNumberId,b.destockage.phoneNumberId,b.made_by_moris.pageId,b.destockage.pageId])
  let inbound:Turn|undefined, app='',lastTime=0
  for (const m of events.rows) {
    if (app!==m.app) { inbound=undefined; app=m.app; lastTime=0 }
    const when=m.created_at.getTime()
    if (m.direction==='in') {
      inbound=histories.get(app)?.find(t=>t.inbound_id===m.id && t.received.getTime()===when && t.body===m.body && !t.restricted)
      if (inbound && m.recovered && recruitmentGreetingLanguage(inbound.body) &&
          !inbound.status && inbound.reason==='Check the original message and any attachments.') inbound.reason=null
    } else if (inbound && m.direction==='out' && m.id!==inbound.outbound_id) {
      const safe=m.delivered && when>lastTime && when-inbound.received.getTime()<86400000 &&
        !inbound.team && (!inbound.status || inbound.status==='sent')
      inbound.team={id:m.id,at:m.created_at,form:!!safe && isStaffForm(m.body??''),delivered:!!m.delivered}
    }
    lastTime=when
  }
}
