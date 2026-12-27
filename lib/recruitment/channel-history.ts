import type { Client } from 'pg'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import type { Turn } from './store'
import { verifiedAdTextSql } from './ad-text'
import { isRecruitmentThanks, endsRecruitmentExchange } from './closing'
import { reviewAfterReply } from './follow-up-replies'
import { isStaffForm } from './staff-form'
import { recruitmentGreetingLanguage } from './routing'

// Compare the recent transcript to the original channel without importing sales
// messages into Recruitment. Only the exact team questionnaire can drive intake.
export type ReplyEvidence = 'answered' | 'finished' | 'failed'

type Event = {
  id:string, direction:string, created_at:Date, body:string|null, delivered:boolean, original:boolean, failed:boolean
}

// For the overview only. Never change eligibility, resolve an application,
// or import unrelated channel messages into the applicant transcript.
function latestEvidence(turns: Turn[], events: Event[]): ReplyEvidence | undefined {
  const [last, previous] = turns
  const [newest, before, earlier] = events
  const matches = (event:Event|undefined, turn:Turn) => event?.direction==='in' &&
    event.id===turn.inbound_id && event.body===turn.body && +event.created_at===+turn.received
  const tracked = (event:Event, request:Event, turn:Turn) => event?.direction==='out' && event.delivered &&
    !!event.body && event.id===turn.outbound_id && event.body===turn.reply && turn.status==='sent' &&
    !!turn.sent_at && !turn.restricted && !turn.team && matches(request,turn) && event.created_at>turn.received
  if (!last || !newest || last.restricted || last.team) return
  if (last.status==='sent' && newest.id===last.outbound_id && newest.direction==='out' && newest.failed) return 'failed'
  if (last.status==='sent' && last.reason && last.reply && tracked(newest,before,last) &&
      (last.reason===reviewAfterReply(last.reply) ||
       last.reason==='Reply sent. Check the requested terms or details with the applicant in the original conversation.')) return 'answered'

  if (!previous || !newest.original || !matches(newest,last) || last.status || last.claimed || last.reason ||
      last.sent_at || last.outbound_id || last.resolved || !isRecruitmentThanks(last.body) ||
      !tracked(before,earlier,previous) || !endsRecruitmentExchange(previous.reply) ||
      !previous.sent_at || last.received<=previous.sent_at || last.received<=before.created_at ||
      +last.received-+before.created_at>=7*86400_000 ||
      turns.slice(1).some(t=>!t.resolved && (t.reason || t.restricted || (t.status && t.status!=='sent')))) return
  return 'finished'
}

export async function channelHistory(db:Client, histories: Map<string,Turn[]>, evidence?:Map<string,ReplyEvidence>) {
  if (!histories.size) return
  const b=AUTOPILOT_BUSINESSES
  const events=await db.query(`
    select a.id as app, e.* from recruitment.applicants a
    cross join lateral (
      (select m.id, m.direction, m.created_at, m.body,
        coalesce(m.status in ('sent','delivered','read') and m.type='text',false) as delivered,
        coalesce((${verifiedAdTextSql}),false) as recovered,
        m.status='failed' as failed,
        m.type='text' and m.raw->>'type'='text' and m.ad_id is null and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id
          and m.raw#>>'{text,body}'=m.body and m.raw#>>'{_inbox,contentSource}'='webhook'
          and coalesce(m.raw->>'imported','false')<>'true'
          and not (m.raw ?| array['context','referral','audio','image','video','document','contacts','location','sticker','revoke']) as original
        from public.whatsapp_messages m where a.channel='whatsapp'
        and m.phone_number_id=case a.business when 'MBM' then $2 else $3 end and m.wa_id=a.contact
        order by m.created_at desc,m.id desc limit 32)
      union all
      (select mid,direction,created_at,body,true,false,false,
        raw#>>'{message,mid}'=mid and raw#>>'{sender,id}'=psid and raw#>>'{message,text}'=body
          and coalesce(raw->>'imported','false')<>'true' and raw->'referral' is null
          and not ((raw->'message') ?| array['attachments','reply_to','referral','is_deleted'])
        from public.messenger_messages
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
  if (evidence) {
    const latest = new Map<string,Event[]>()
    for (let i=events.rows.length-1;i>=0;i--) {
      const event=events.rows[i]
      const list=latest.get(event.app)??[]
      if (list.length<3) list.push(event)
      latest.set(event.app,list)
    }
    for (const [id,tail] of latest) {
      const state=latestEvidence(histories.get(id)??[],tail)
      if (state) evidence.set(id,state)
    }
  }
}
