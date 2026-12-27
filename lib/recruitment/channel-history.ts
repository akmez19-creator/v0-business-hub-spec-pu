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
  app:string, channel:string, quote:string|null, intact:boolean
  id:string, direction:string, created_at:Date, body:string|null, delivered:boolean, original:boolean, failed:boolean
}

const legacyReceipt='Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'

export function isFollowUpTurn(turn:Pick<Turn,'inbound_id'|'body'>) {
  return turn.body==='' && turn.inbound_id.startsWith('followup:')
}

// A follow-up records a second outbound, never another applicant message.
// Relate it only to the unchanged, uninterrupted channel exchange. A quote
// on the original application must be a reply to the actual staff form.
function verifiedFollowUp(turns:Turn[], receipt:Turn, events:Event[], index:number) {
  const marker=turns[turns.indexOf(receipt)-1]
  if (!marker || !isFollowUpTurn(marker) || !receipt.outbound_id ||
      marker.inbound_id!=='followup:'+receipt.outbound_id || receipt.reply!==legacyReceipt ||
      receipt.team || (receipt.reason && receipt.reason!==reviewAfterReply(legacyReceipt)) ||
      !receipt.sent_at || receipt.sent_at<=receipt.received || +marker.received!==+receipt.sent_at ||
      marker.team || marker.reason ||
      !marker.claimed || marker.claimed<=marker.received || !marker.sent_at || marker.sent_at<marker.claimed) return
  const sent=events[index], ack=events[index-1], request=events[index-2], previous=events[index-3], after=events[index+1]
  const tracked=(e:Event,t:Turn)=>e.app===sent.app && e.direction==='out' && e.delivered && e.intact &&
    t.status==='sent' && !t.restricted && !t.resolved && t.outbound_id===e.id && !!t.reply && t.reply===e.body &&
    (!('channel' in t) || t.channel===sent.channel)
  if (!request || request.app!==sent.app || request.direction!=='in' || request.id!==receipt.inbound_id ||
      request.body!==receipt.body || +request.created_at!==+receipt.received ||
      (previous?.app===sent.app && previous.created_at>=request.created_at) ||
      (!request.original && !(request.quote && previous?.app===sent.app && previous.id===request.quote &&
        previous.direction==='out' && previous.delivered && previous.intact && isStaffForm(previous.body??''))) ||
      !tracked(ack,receipt) || !tracked(sent,marker) || ack.created_at<=request.created_at ||
      sent.created_at<=ack.created_at || sent.created_at<=marker.received ||
      +sent.created_at-+request.created_at>=86400_000 ||
      (after?.app===sent.app && (after.created_at<=sent.created_at || after.created_at<=marker.sent_at))) return
  return marker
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

export async function channelHistory(db:Pick<Client, 'query'>, histories: Map<string,Turn[]>, evidence?:Map<string,ReplyEvidence>) {
  if (!histories.size) return
  const b=AUTOPILOT_BUSINESSES
  const events=await db.query<Event & {recovered:boolean}>(`
    select a.id as app, a.channel, e.* from recruitment.applicants a
    cross join lateral (
      (select m.id, m.direction, m.created_at, m.body,
        coalesce(m.status in ('sent','delivered','read') and m.type='text',false) as delivered,
        coalesce((${verifiedAdTextSql}),false) as recovered,
        m.status='failed' as failed,
        coalesce(m.raw->>'imported','false')<>'true' as intact,
        case when m.type='text' and m.raw->>'type'='text' and m.ad_id is null and m.raw->>'id'=m.id
          and m.raw->>'from'=m.wa_id and m.raw#>>'{text,body}'=m.body and m.raw#>>'{_inbox,contentSource}'='webhook'
          and coalesce(m.raw->>'imported','false')<>'true'
          and not (m.raw ?| array['referral','audio','image','video','document','contacts','location','sticker','revoke'])
          and m.raw->'context'=jsonb_build_object('id',m.raw#>>'{context,id}','from',m.raw#>>'{context,from}')
          then m.raw#>>'{context,id}' end as quote,
        m.type='text' and m.raw->>'type'='text' and m.ad_id is null and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id
          and m.raw#>>'{text,body}'=m.body and m.raw#>>'{_inbox,contentSource}'='webhook'
          and coalesce(m.raw->>'imported','false')<>'true'
          and not (m.raw ?| array['context','referral','audio','image','video','document','contacts','location','sticker','revoke']) as original
        from public.whatsapp_messages m where a.channel='whatsapp'
        and m.phone_number_id=case a.business when 'MBM' then $2 else $3 end and m.wa_id=a.contact
        order by m.created_at desc,m.id desc limit 32)
      union all
      (select mid,direction,created_at,body,true,false,false,
        coalesce(raw->>'imported','false')<>'true' and raw#>'{message,is_deleted}' is null
          and raw#>'{message,attachments}' is null,
        case when raw#>>'{message,mid}'=mid and raw#>>'{sender,id}'=psid and raw#>>'{message,text}'=body
          and coalesce(raw->>'imported','false')<>'true' and raw->'referral' is null
          and not ((raw->'message') ?| array['attachments','referral','is_deleted'])
          then raw#>>'{message,reply_to,mid}' end,
        raw#>>'{message,mid}'=mid and raw#>>'{sender,id}'=psid and raw#>>'{message,text}'=body
          and coalesce(raw->>'imported','false')<>'true' and raw->'referral' is null
          and not ((raw->'message') ?| array['attachments','reply_to','referral','is_deleted'])
        from public.messenger_messages
        where a.channel='messenger' and page_id=case a.business when 'MBM' then $4 else $5 end and psid=a.contact
        order by created_at desc,mid desc limit 32)
    ) e where a.id=any($1::uuid[]) order by a.id,e.created_at,e.id`,
    [[...histories.keys()],b.made_by_moris.phoneNumberId,b.destockage.phoneNumberId,b.made_by_moris.pageId,b.destockage.pageId])
  let inbound:Turn|undefined, app='',lastTime=0
  const verified=new Set<Turn>()
  for (const [i,m] of events.rows.entries()) {
    if (app!==m.app) { inbound=undefined; app=m.app; lastTime=0 }
    const when=m.created_at.getTime()
    if (m.direction==='in') {
      inbound=histories.get(app)?.find(t=>t.inbound_id===m.id && t.received.getTime()===when && t.body===m.body && !t.restricted)
      if (inbound && m.recovered && recruitmentGreetingLanguage(inbound.body) &&
          !inbound.status && inbound.reason==='Check the original message and any attachments.') inbound.reason=null
    } else if (inbound && m.direction==='out' && m.id!==inbound.outbound_id) {
      const marker=inbound.reply===legacyReceipt && verifiedFollowUp(histories.get(app)!,inbound,events.rows,i)
      if (marker) {
        verified.add(marker)
        inbound=marker
        lastTime=when
        continue
      }
      if (inbound.team && histories.get(app)?.some(t=>isFollowUpTurn(t) && t.outbound_id===m.id)) {
        lastTime=when
        continue
      }
      const safe=m.delivered && when>lastTime && when-inbound.received.getTime()<86400000 &&
        !inbound.team && (!inbound.status || inbound.status==='sent')
      inbound.team={id:m.id,at:m.created_at,form:!!safe && isStaffForm(m.body??''),delivered:!!m.delivered}
    }
    lastTime=when
  }
  for (const turns of histories.values()) for (const t of turns) {
    if (t.inbound_id.startsWith('followup:') && !verified.has(t) && !t.resolved && !t.reason && t.status!=='sending')
      t.reason='Check the original application and follow-up in the conversation before replying.'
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
  return verified
}
