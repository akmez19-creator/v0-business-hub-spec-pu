import type { Client } from 'pg'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import type { Turn } from './store'
import { verifiedAdTextSql } from './ad-text'
import { WAITING } from './pending'
import { isRecruitmentThanks, endsRecruitmentExchange } from './closing'
import { listFacts, reviewAfterReply } from './follow-up-replies'
import { isStaffForm, staffFormFacts } from './staff-form'
import { classifyRecruitment, recruitmentGreetingLanguage } from './routing'

// Compare the recent transcript to the original channel without importing sales
// messages into Recruitment. Only the exact team questionnaire can drive intake.
export type ReplyEvidence = 'answered' | 'finished' | 'failed'

type Event = {
  registered:boolean
  reviewable:boolean
  available:boolean, opening:'ad'|'continuation'|null
  app:string, channel:string, quote:string|null, intact:boolean, intakeText:boolean
  id:string, direction:string, created_at:Date, body:string|null, delivered:boolean, original:boolean, failed:boolean
}

const replyReview='Reply sent. Check the requested terms or details with the applicant in the original conversation.'
const termsReview='Confirm the working terms with the applicant in the original conversation. Their question has been acknowledged.'
// Exact old replies for matching only. Never send them as templates.
const areaAnswer='You can apply here in this chat. Thanks for letting us know you’re available now. Our recruitment team has to confirm any start date. Which town do you live in, Vacoas or Quatre Bornes?'
const hoursAnswer='Thanks for explaining your schedule. I’ve noted your availability for our recruitment team to review. They’ll need to confirm which hours can work around it.'
const fuelAnswer='Thanks for asking about fuel. Our recruitment team needs to confirm this with you.'
const attachmentHold='Check the original message and any attachments.'
const adGreeting='Hello! Can I get more info on this?'
const continuations=['Hello','What are your shifts?','I have my own vehicle ,can I have an appointment, thanks.']

// Keep the queue marker and proposed text for the reservation to recheck.
function queuedDraft(t:Turn) {
  return t.reason===WAITING && !!t.reply?.trim() && !t.claimed && !t.sent_at && !t.status && !t.outbound_id
}

// A duplicate webhook may leave type=unsupported while the same message ID
// has its original text. Narrow this exception to a first, two-message contact.
function verifiedContinuation(turns:Turn[], events:Event[], i:number) {
  const [last,first]=turns, current=events[i], previous=events[i-1]
  return turns.length===2 && current.available && current.channel==='whatsapp' &&
    current.opening==='continuation' && previous?.app===current.app && previous.opening==='ad' &&
    events[i-2]?.app!==current.app && events[i+1]?.app!==current.app &&
    first.inbound_id===previous.id && first.body===adGreeting && +first.received===+previous.created_at &&
    last.inbound_id===current.id && last.body===current.body && continuations.includes(last.body) &&
    +last.received===+current.created_at && last.received>first.received && +last.received-+first.received<=60_000 &&
    ((last.reason===attachmentHold && !last.reply) || queuedDraft(last)) && !first.reason &&
    turns.every(t=>!t.team && !t.status && !t.restricted && !t.resolved && !t.claimed && !t.acknowledged &&
      (t===last || !t.reply) && !t.sent_at && !t.outbound_id && (!('channel' in t) || t.channel==='whatsapp'))
}

// Only supersede a known historical acknowledgement after a verified new
// answer. Do not derive a home, availability, eligibility or consent from it.
// Keep checking the same evidence when a later intake question is answered.
function afterTerms(turns:Turn[], events:Event[], tail:number) {
  const last=turns[0], latest=events[tail]
  if (!latest.available || latest.direction!=='in' || !last || last.inbound_id!==latest.id ||
      last.status || last.team || last.claimed || last.sent_at || last.outbound_id || ((last.reason || last.reply) && !queuedDraft(last)) ||
      Date.now()<+last.received || Date.now()-+last.received>=86400_000) return
  const index=turns.findIndex(t=>t.reason===replyReview || t.reason===termsReview)
  const prior=turns[index]
  if (index<1 || !prior.sent_at || last.received<=prior.sent_at || +last.received-+prior.received>=7*86400_000 ||
      classifyRecruitment({text:prior.body,recentJob:true})!=='job' ||
      turns.some(t=>t.restricted || t.resolved || (t.status && t.status!=='sent') ||
        (t!==prior && t!==last && t.reason) || ('channel' in t && t.channel!==latest.channel))) return
  const detail=turns[index-1], formSource=turns[index+1]
  if (detail.received<=prior.sent_at) return
  const area=prior.reason===replyReview && prior.reply===areaAnswer && detail.body==='Both'
  const schedule=prior.reason===replyReview && prior.reply===hoursAnswer && detail.body==='Ok thanks' &&
    !detail.claimed && !detail.status && !detail.outbound_id && !detail.sent_at && !detail.reply &&
    turns[index-2]?.body.trim().replace(/ +/g,' ')==='But now till 10 january im on holiday so im at st pierre from morning till night'
  const fuel=prior.reason===termsReview && prior.reply===fuelAnswer && prior.body==='Concernig fuel' &&
    !!(staffFormFacts(detail.body) || listFacts(detail.body,true))
  if (!(area || schedule || fuel) || turns.some(t=>t.team && !(fuel && t===formSource && t.team.form && t.team.delivered))) return
  // Work backwards through the exact native transcript. Missing rows, extra
  // bubbles, staff activity and identical timestamps all leave the hold intact.
  let cursor=tail
  const take=()=>{
    const event=events[cursor], newer=events[cursor+1]
    cursor--
    return event?.app===latest.app && event.intact && !event.failed &&
      (!newer || newer.app!==latest.app || event.created_at<newer.created_at) ? event : null
  }
  for (const turn of turns.slice(0,index+1)) {
    if (turn!==last && !(schedule && turn===detail)) {
      const answer=take()
      if (!answer || answer.direction!=='out' || !answer.delivered || turn.status!=='sent' || !turn.sent_at ||
          answer.id!==turn.outbound_id || !turn.reply || answer.body!==turn.reply || turn.sent_at<=turn.received) return
    }
    const request=take()
    if (!request || request.direction!=='in' || request.id!==turn.inbound_id || request.body!==turn.body ||
        +request.created_at!==+turn.received || !request.original) return
  }
  const previous=events[cursor]
  if (previous?.app===latest.app && previous.created_at>=prior.received) return
  if (fuel && (!previous || previous.app!==latest.app || previous.direction!=='out' ||
      !previous.delivered || !previous.intact || !isStaffForm(previous.body??'') ||
      (formSource?.team && formSource.team.id!==previous.id))) return
  prior.reason=null
}

const legacyReceipt='Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'

const licencePrompt='Thanks for your part-time application. I’ve noted that you have your own car. Do you currently have a valid driving licence?'
const licenceAnswer='Yes i do hold a valid one'

// Only load this proof for the exact historical exchange. Each original text
// must match its webhook, including the business sender of any quoted message.
const intakeTextSql=`
  m.direction='in' and m.status is null and m.type='text' and m.ad_id is null and m.media_id is null
  and m.ad_headline is null and to_jsonb(m)->>'error' is null and m.created_at=date_trunc('second',m.created_at)
  and m.raw->'_inbox'='{"contentSource":"webhook","receiptOnly":false,"provisionalTimestamp":false}'::jsonb
  and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id')='string')
  and (m.raw-array['_inbox','from_user_id','context'])=jsonb_build_object('id',m.id,'type','text',
    'from',m.wa_id,'timestamp',extract(epoch from m.created_at)::bigint::text,'text',jsonb_build_object('body',m.body))
  and (not (m.raw ? 'context') or exists (
    select from public.whatsapp_conversations c where c.phone_number_id=m.phone_number_id and c.wa_id=m.wa_id
    and regexp_replace(c.display_phone,'[^0-9]','','g') ~ '^[0-9]{5,15}$'
    and m.raw->'context'=jsonb_build_object('id',m.raw#>>'{context,id}',
      'from',regexp_replace(c.display_phone,'[^0-9]','','g'))))`

// Verify the quoted question only. No applicant facts or interview consent
// come from this marker. The old form, receipt and question must be adjacent.
function verifiedLicenceQuote(turns:Turn[],events:Event[],tail:number) {
  const [last,thanks,request,source]=turns, current=events[tail]
  if (!current.available || current.channel!=='whatsapp' || !current.quote || last?.body!==licenceAnswer ||
      thanks?.body!=='Okay thanks' || thanks.reply!==licencePrompt || request?.reply!==legacyReceipt ||
      last.status || last.claimed || last.outbound_id || last.sent_at ||
      !((last.reason===attachmentHold && !last.reply) || queuedDraft(last)) ||
      Date.now()<+last.received || Date.now()-+last.received>=86400_000 ||
      turns.some(t=>t.restricted || t.resolved || (t.status && t.status!=='sent') ||
        (t!==last && t.reason) || (t.team && t!==source) || ('channel' in t && t.channel!=='whatsapp'))) return false
  const chain=events.slice(Math.max(0,tail-5),tail+1)
  if (chain.length!==6 || chain.some((e,i)=>e.app!==current.app || !e.intact || e.failed ||
      (i>0 && e.created_at<=chain[i-1].created_at) || (i%2===0 ? !e.delivered || e.direction!=='out' : !e.intakeText))) return false
  const [form,details,receipt,ok,prompt]=chain, previous=events[tail-6]
  const matches=(e:Event,t:Turn)=>e.id===t.inbound_id && e.body===t.body && +e.created_at===+t.received
  const sent=(e:Event,t:Turn,next:Turn)=>t.status==='sent' && e.id===t.outbound_id && e.body===t.reply &&
    !!t.claimed && !!t.sent_at && t.claimed>t.received && t.sent_at>=t.claimed && t.sent_at<next.received
  return isStaffForm(form.body??'') && (!source || (source.team?.form && source.team.delivered && source.team.id===form.id)) &&
    (previous?.app!==current.app || previous.created_at<form.created_at) && +last.received-+form.created_at<7*86400_000 &&
    matches(details,request) && (details.original || details.quote===form.id) && sent(receipt,request,thanks) &&
    matches(ok,thanks) && ok.original && sent(prompt,thanks,last) && matches(current,last) && current.quote===prompt.id
}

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
       last.reason===replyReview)) return 'answered'

  if (!previous || !newest.original || !matches(newest,last) || last.status || last.claimed || last.reason ||
      last.sent_at || last.outbound_id || last.resolved || !isRecruitmentThanks(last.body) ||
      !tracked(before,earlier,previous) || !endsRecruitmentExchange(previous.reply) ||
      !previous.sent_at || last.received<=previous.sent_at || last.received<=before.created_at ||
      +last.received-+before.created_at>=7*86400_000 ||
      turns.slice(1).some(t=>!t.resolved && (t.reason || t.restricted || (t.status && t.status!=='sent')))) return
  return 'finished'
}

// Check the full context we would reuse for a delayed reply. Every stored
// message must still be on this same private thread in this exact order.
// Unseen staff activity, a new ad, edited messages and ties fail closed.
function traceReview(turns:Turn[],events:Event[],tail:number):Turn['reviewProof'] {
  const latest=events[tail]
  if (!latest.available || turns[0]?.status || latest.direction!=='in') return
  let i=tail
  let registered=false
  const take=()=>{
    const event=events[i--]
    if (!event || event.app!==latest.app || !event.intact ||
        (events[i]?.app===latest.app && events[i].created_at>=event.created_at)) return
    return event
  }
  for (const t of turns) {
    if (t.team) {
      const form=take()
      if (!t.team.form || !t.team.delivered || !form?.delivered || form.direction!=='out' ||
          form.id!==t.team.id || !isStaffForm(form.body??'')) return
    }
    if (t.status) {
      const sent=take()
      if (!sent || sent.id!==t.outbound_id || sent.direction!=='out' || sent.body!==t.reply) return
      if (!sent.delivered || sent.failed) return 'failed'
    }
    if (isFollowUpTurn(t)) continue
    const e=take()
    if (!e || !e.reviewable || e.direction!=='in' || t.inbound_id!==e.id || t.body!==e.body || +t.received!==+e.created_at) return
    if (e.registered && t===turns.at(-1)) registered=true
    else if (!e.original && !(e.quote && events[i]?.id===e.quote && events[i].direction==='out' &&
        events[i].app===latest.app && events[i].delivered && events[i].intact &&
        (t.status==='sent' || t.verifiedLicenceQuote))) return
  }
  if (events[i]?.app===latest.app && events[i].direction==='in' && +latest.created_at-+events[i].created_at<7*86400_000) return
  return registered?'registered':'direct'
}

export async function channelHistory(db:Pick<Client, 'query'>, histories: Map<string,Turn[]>, evidence?:Map<string,ReplyEvidence>) {
  if (!histories.size) return
  const b=AUTOPILOT_BUSINESSES
  const checkLicence=[...histories.values()].some(([last,prior])=>last?.body===licenceAnswer && prior?.reply===licencePrompt)
  const events=await db.query<Event & {recovered:boolean}>(`
    select a.id as app, a.channel,
      a.stage='new' and a.owner_id is null and a.owner_name is null and a.slot_id is null and a.details='' as available, e.* from recruitment.applicants a
    cross join lateral (
      (select m.id, m.direction, m.created_at, m.body,
        coalesce(m.status in ('sent','delivered','read') and m.type='text',false) as delivered,
        coalesce((${verifiedAdTextSql}),false) as recovered,
        m.status='failed' as failed,
        ${checkLicence?intakeTextSql:'false'} as "intakeText",
        case when m.direction='in' and m.status is null and m.body=any($6::text[])
          and m.created_at between now()-interval '24 hours' and now()
          and m.raw#>>'{_inbox,contentSource}'='webhook' and m.raw->>'type'='text'
          and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id
          and m.raw->>'timestamp'=extract(epoch from m.created_at)::bigint::text
          and m.created_at=date_trunc('second',m.created_at)
          and (m.raw->'_inbox')-array['contentSource','provisionalTimestamp','receiptOnly']='{}'::jsonb
          and m.raw#>'{_inbox,receiptOnly}'='false'::jsonb
          and m.raw#>'{_inbox,provisionalTimestamp}'='false'::jsonb
          and m.raw->'text'=jsonb_build_object('body',m.body)
          and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id')='string')
          and (m.raw-array['_inbox','id','from','from_user_id','timestamp','type','text','errors','unsupported','referral'])='{}'::jsonb
          and to_jsonb(m)->>'media_id' is null and to_jsonb(m)->>'error' is null
          and ((m.type='unsupported' and m.raw->'unsupported'='{"type":"unknown","raw_type":"unknown"}'::jsonb and jsonb_typeof(m.raw->'errors')='array'
               and m.raw#>'{errors,0,code}'='131060'::jsonb and m.raw#>'{errors,1}' is null)
             or (m.type='text' and not (m.raw ?| array['errors','unsupported'])))
          then case when m.body=$7 and m.ad_id=m.raw#>>'{referral,source_id}' and m.raw#>>'{referral,source_type}' in ('ad','post')
              and exists(select from recruitment.control rc where rc.singleton and rc.settings->'adIds' ? m.ad_id) then 'ad'
            when m.body<>$7 and m.type='unsupported' and m.ad_id is null and to_jsonb(m)->>'ad_headline' is null
              and not (m.raw ? 'referral') then 'continuation' end
          end as opening,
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
          and not (m.raw ?| array['context','referral','audio','image','video','document','contacts','location','sticker','revoke']) as original,
        (m.type='text' or (${verifiedAdTextSql})) and m.raw->>'type'='text' and m.raw->>'id'=m.id
          and m.raw->>'from'=m.wa_id and m.raw#>>'{text,body}'=m.body and m.raw#>>'{_inbox,contentSource}'='webhook'
          and not (m.raw ?| array['context','audio','image','video','document','contacts','location','sticker','revoke'])
          and m.ad_id=m.raw#>>'{referral,source_id}' and m.raw#>>'{referral,source_type}' in ('ad','post')
          and exists(select from recruitment.control c where c.singleton and c.settings->'adIds' ? m.ad_id) as registered,
        not (m.raw ?| array['edit','reaction','interactive','button','revoke']) and to_jsonb(m)->>'media_id' is null
          and coalesce(m.raw#>>'{_inbox,provisionalTimestamp}','false')='false'
          and coalesce(m.raw#>>'{_inbox,receiptOnly}','false')='false' as reviewable
        from public.whatsapp_messages m where a.channel='whatsapp'
        and m.phone_number_id=case a.business when 'MBM' then $2 else $3 end and m.wa_id=a.contact
        order by m.created_at desc,m.id desc limit 32)
      union all
      (select mid,direction,created_at,body,true,false,false,false,null,
        coalesce(raw->>'imported','false')<>'true' and raw#>'{message,is_deleted}' is null
          and raw#>'{message,attachments}' is null,
        case when raw#>>'{message,mid}'=mid and raw#>>'{sender,id}'=psid and raw#>>'{message,text}'=body
          and coalesce(raw->>'imported','false')<>'true' and raw->'referral' is null
          and not ((raw->'message') ?| array['attachments','referral','is_deleted'])
          then raw#>>'{message,reply_to,mid}' end,
        raw#>>'{message,mid}'=mid and raw#>>'{sender,id}'=psid and raw#>>'{message,text}'=body
          and coalesce(raw->>'imported','false')<>'true' and raw->'referral' is null
          and not ((raw->'message') ?| array['attachments','reply_to','referral','is_deleted']),
        raw#>>'{message,mid}'=mid and raw#>>'{sender,id}'=psid and raw#>>'{message,text}'=body
          and not ((raw->'message') ?| array['attachments','reply_to','is_deleted'])
          and (raw#>>'{referral,ad_id}' is null or raw#>>'{message,referral,ad_id}' is null
            or raw#>>'{referral,ad_id}'=raw#>>'{message,referral,ad_id}')
          and exists(select from recruitment.control c where c.singleton and
            c.settings->'adIds' ? coalesce(raw#>>'{referral,ad_id}',raw#>>'{message,referral,ad_id}')),
        (raw#>>'{recipient,id}' is null or raw#>>'{recipient,id}'=page_id)
          and coalesce(to_jsonb(m)->'attachments','null'::jsonb) in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb)
          and not ((raw->'message') ?| array['is_edited','edit','is_deleted','is_echo'])
        from public.messenger_messages m
        where a.channel='messenger' and page_id=case a.business when 'MBM' then $4 else $5 end and psid=a.contact
        order by created_at desc,mid desc limit 32)
    ) e where a.id=any($1::uuid[]) order by a.id,e.created_at,e.id`,
    [[...histories.keys()],b.made_by_moris.phoneNumberId,b.destockage.phoneNumberId,b.made_by_moris.pageId,b.destockage.pageId,
      [adGreeting,...continuations],adGreeting])
  let inbound:Turn|undefined, app='',lastTime=0
  const verified=new Set<Turn>()
  for (const [i,m] of events.rows.entries()) {
    if (app!==m.app) { inbound=undefined; app=m.app; lastTime=0 }
    const when=m.created_at.getTime()
    if (m.direction==='in') {
      inbound=histories.get(app)?.find(t=>t.inbound_id===m.id && t.received.getTime()===when && t.body===m.body && !t.restricted)
      if (inbound && m.recovered && recruitmentGreetingLanguage(inbound.body) &&
          !inbound.status && inbound.reason===attachmentHold) inbound.reason=null
      if (inbound && (inbound.reason===attachmentHold || inbound.reason===WAITING) &&
          verifiedContinuation(histories.get(app)!,events.rows,i)) {
        histories.get(app)![1].verifiedJobSource=true
        if (inbound.reason===attachmentHold) inbound.reason=null
      }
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
    if (m.direction==='in' && events.rows[i+1]?.app!==m.app) {
      const turns=histories.get(app)!
      if (inbound && checkLicence && verifiedLicenceQuote(turns,events.rows,i)) {
        inbound.verifiedLicenceQuote=true
        if (inbound.reason===attachmentHold) inbound.reason=null
      }
      afterTerms(turns,events.rows,i)
      const proof=traceReview(turns,events.rows,i)
      if (proof) turns[0].reviewProof=proof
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
