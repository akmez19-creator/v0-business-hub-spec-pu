import type { Client } from 'pg'
import { PRESENCE_WINDOW_MS } from '../inbox-ai-agent/contract'
import { createHash } from 'node:crypto'
import { isRecruitmentThanks } from './closing'
import { readerPrompt } from './channel-reader'
import { isIntakePrompt } from './intake'
import { isStaffForm, staffFormFacts } from './staff-form'
import { receiptForm } from './staff-receipts'
import { formClarification } from './form-clarification'
import { privateHistory, type PrivateEvent } from './private-history'
import { protectedInput } from './protected-input'
import { isDirectRiderApplication, recruitmentGreetingLanguage } from './routing'
import { canReview, type SecondReviewInput } from './second-review'
import { CHECKED, FOLLOWUP_HELD, CHANNEL_HELD, PRIVATE_HELD, HELD_REVIEW, HELD_CHECKED, maxWait } from './pending'
import type { Control, RecordRow, Turn } from './store'

type Event=PrivateEvent & {available:boolean,deliveryReceipt:boolean,displayFile?:boolean,hasFile?:boolean}
export type HeldEvidence={inbound:string,body:string,received:Date,form:boolean,signature:string}
const priorHolds=new Set([CHECKED,FOLLOWUP_HELD,CHANNEL_HELD,PRIVATE_HELD])
const courtesy=(s:string)=>isRecruitmentThanks(s) || /^thanks? you+[.!]*$/i.test(s.trim())
const matches=(t:Turn,e:Event)=>t.inbound_id===e.id && t.body===e.body && +t.received===+e.created_at
const inputFor=(text:string,form:boolean):SecondReviewInput=>({bodies:[text],staffForm:form,previous:null,heldQuestion:true})

// Match the whole questionnaire and the two delivered receipts. A courtesy
// and the final question may still exist only on the private channel because
// the previous receipt wasn't a Recruitment send. Never import a form here.
function afterReceipt(turns:Turn[],rows:Event[]) {
  const [first,question]=rows
  if (first.channel!=='whatsapp' || !first.registered || !recruitmentGreetingLanguage(first.body!) ||
      !isStaffForm(question.body!) || question.direction!=='out' || +question.created_at-+first.created_at>=86400000 ||
      turns.some(t=>t.status || t.claimed || t.sent_at || t.outbound_id || t.reply)) return false
  // A direct work question in reply to the verified questionnaire does
  // not need a completed application. All its native turns must be tracked.
  if (rows.length===3 && turns.length===2 && matches(turns[1],first) && matches(turns[0],rows[2]) &&
      turns[1].team?.form && turns[1].team.delivered && turns[1].team.id===question.id &&
      !turns[0].team && +rows[2].created_at-+question.created_at<86400000) return true
  const i=rows.findIndex(e=>e.direction==='out' && e.body==='Noted')
  if (i<3 || rows[i+1]?.direction!=='out' || rows[i+1].body!=='Will get back to you' ||
      +rows[i+1].created_at-+rows[i].created_at>60000 || +rows[i].created_at-+rows[i-1].created_at>=86400000) return false
  const answers=rows.slice(2,i), pending=rows.slice(i+2)
  if (pending.length<1 || pending.length>2 || (pending.length===2 && !courtesy(pending[0].body!)) ||
      +pending[0].created_at-+rows[i+1].created_at>=86400000 || answers.length>6 ||
      [...answers,...pending].some(e=>e.direction!=='in' || !e.original || !e.plainExchange)) return false
  const recorded=turns.slice().reverse()
  if (![first,...answers].every((e,j)=>recorded[j] && matches(recorded[j],e)) ||
      recorded.slice(answers.length+1).some(t=>!pending.some(e=>matches(t,e)) || t.team) ||
      recorded[0].team?.id!==question.id || !recorded[0].team.form || !recorded[0].team.delivered ||
      recorded[answers.length].team?.id!==rows[i+1].id || !recorded[answers.length].team?.delivered ||
      recorded.slice(1,answers.length).some(t=>t.team)) return false
  const details=answers.map(e=>e.body).join('\n')
  const facts=staffFormFacts(details)
  return !!(receiptForm(details) || formClarification(details) ||
    (facts?.availability && Object.values(facts).filter(Boolean).length>=3))
}

// Even a name or other free-text field can contain a request to stop.
function declined(text:string) {
  const words=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' ')
  return /\b(?:leave me alone|no more|no further|don t|dont|do not|not now|opt ?out|uninterested|remove me|take me off|block me|delete me|quit|declin\w*|refus\w*|never|ne me|laissez moi|pa (?:anvoy|avoy|kontak|text|mesaz|anvi))\b/.test(words)
}

// The whole bounded native transcript is local evidence. Exclude ties,
// unsupported text, quoted/edited/deleted events, files and unrelated turns.
export function heldEvidence(turns:Turn[],rows:Event[]):HeldEvidence|undefined {
  const last=rows.at(-1), t=turns[0]
  if (!last?.available || !t || rows.length<3 || rows.length>24 || last.direction!=='in' ||
      !last.body || !last.original || !last.plainExchange || !canReview(inputFor(last.body,true),true) ||
      +last.created_at-+rows[0].created_at>=7*86400000 || new Set(rows.map(e=>e.id)).size!==rows.length ||
      rows.some((e,i)=>!e.id || e.id.startsWith('local-') || !e.intact || !e.unowned || !e.available || e.failed ||
        e.app!==last.app || e.channel!==last.channel || !e.body?.trim() || e.hasFile || e.displayFile ||
        e.quote || e.quoteSender || e.verifiedMedia || (i>0 && (e.registered || rows[i-1].created_at>=e.created_at)) ||
        e.channel==='whatsapp' && (!e.nativeText || e.originalType!=='text') ||
        (e.direction==='out' ? !e.delivered || !e.plainExchange ||
          e.channel==='whatsapp' && (!e.deliveryReceipt || !e.externalProof) :
          !e.reviewable || !(e.original && e.plainExchange || e.registered) || protectedInput(e.body) || declined(e.body))) ||
      turns.some(x=>x.restricted || x.resolved || x.unsafeHistory || x.acknowledged || x.reviewProof==='failed' ||
        x.hasUpload || x.correctedAnswer || ('channel' in x && x.channel!==last.channel) ||
        [x.reason,x.storedReason].some(reason=>reason && !priorHolds.has(reason) &&
          !(x===t && (reason===HELD_REVIEW || reason===HELD_CHECKED))))) return
  const form=afterReceipt(turns,rows)
  if (!form) {
    const count=turns.findIndex(x=>x.status==='sent')
    const previous=turns[count]
    if (!matches(t,last) || count<1 || count>2 || count===2 && !courtesy(turns[1].body) ||
        !previous.reply || !(isIntakePrompt(previous.reply) || readerPrompt(previous.reply)) || turns.some(x=>x.team ||
          x.reply && /interview|entretien|appointment|booked|order|refund|cancel|stop/i.test(x.reply)) ||
        !(rows[0].registered && recruitmentGreetingLanguage(rows[0].body!) || isDirectRiderApplication(rows[0].body!)) ||
        rows.length!==turns.length+turns.filter(x=>x.status==='sent').length ||
        !privateHistory([{...t,reason:null,storedReason:null},...turns.slice(1)],rows,rows.length-1,undefined,turns.length-1)) return
  }
  // An explicit refusal may be phrased without the standard stop words.
  // A negative form field for employment or experience isn't a refusal.
  if (!form && turns.slice(1).some(x=>/\b(?:not|no|non|never|refuse|decline|withdraw|uninterested|pas|nepli|pa|expired|invalid|suspended)\b/i.test(x.body))) return
  const signature=createHash('sha256').update(JSON.stringify(rows)).digest('hex')
  return {inbound:last.id,body:last.body,received:last.created_at,form,signature}
}

export function heldCandidate(a:RecordRow,turns:Turn[],c:Control,phase:'queue'|'read'|'claim') {
  const t=turns[0], proof=t?.heldEvidence, s=c.settings
  if (!proof || a.stage!=='new' || a.details || a.owner_name || a.owner_id || a.slot_id || !a.contact ||
      (a.channel!=='whatsapp' && a.channel!=='messenger') || s.mode!=='automatic' || !s.collect || !s.faq ||
      s.intake!=='open' || t.status || t.reply || t.claimed || t.sent_at || t.outbound_id ||
      proof.received<=c.mode_since || Date.now()-+proof.received<120000 || Date.now()-+proof.received>=maxWait ||
      t.reason!==t.storedReason || (phase==='queue' ? !!t.reason && !priorHolds.has(t.reason) :
        t.reason!==(phase==='read'?HELD_REVIEW:HELD_CHECKED) || t.inbound_id!==proof.inbound)) return null
  const source=JSON.stringify([a.id,a.business,a.channel,a.contact,s,c.mode_since,proof.signature])
  return {input:inputFor(proof.body,proof.form),source,proof}
}

// Recruitment ownership and an unchanged message alone cannot establish
// that the shared inbox is still available for an automatic reply.
export async function heldInbox(db:Client,a:RecordRow,t:Turn,owner:string,lock=false) {
  const key=[a.channel,owner,a.contact].join(':')
  const wa=a.channel==='whatsapp'
  const channel=wa ? `from public.whatsapp_conversations c
    join public.whatsapp_inbox_numbers n using(phone_number_id)
    where c.phone_number_id=$1 and c.wa_id=$2 and n.can_read and n.can_send
    and c.last_message_at=$3 and c.last_inbound_at=$3
    and not exists(select from public.deliveries d where d.status in ('pending','assigned') and
      (public.normalize_mru_phone(d.contact_1)=public.normalize_mru_phone($2) or
       public.normalize_mru_phone(d.contact_2)=public.normalize_mru_phone($2)))` :
    `from public.messenger_conversations c where c.page_id=$1 and c.psid=$2
    and c.last_message_at=$3 and c.last_from_customer and c.done_at is null`
  const result=await db.query(`select 1 ${channel}
    and not exists(select from public.inbox_ai_agent_thread_controls where thread_key=$4 and paused)
    and not exists(select from public.inbox_ai_agent_presence where thread_key=$4 and seen_at>=now()-$5::int*interval '1 millisecond')
    and not exists(select from public.inbox_autopilot_controls where channel=$6 and owner_id=$1 and customer_id=$2 and paused)
    and not exists(select from public.inbox_thread_marks where thread_key=$4)
    and not exists(select from public.inbox_thread_stars where thread_key=$4)
    and not exists(select from public.inbox_call_outcomes where thread_key=$4)
    and not exists(select from public.inbox_reply_audits where thread_key=$4 and created_at>=$3)
    and not exists(select from public.inbox_ai_agent_actions x where x.thread_key=$4
      and (x.created_at>=$3 or x.inbound_message_id=$7)
      and (x.inbound_message_id=$7 and x.decision='held' and x.reason='agent_has_it'
        and starts_with(x.reason_detail,'Recruitment enquiry.') and x.audit_id is null
        and x.provider_message_id is null and x.delivery_id is null and x."order" is null
        and x.flagged_at is null and x.flagged_by is null and x.followup is null
        and to_jsonb(x)->>'retry_requested_at' is null and to_jsonb(x)->>'retry_requested_by' is null) is not true)
    ${lock?'for share':''}`,[owner,a.contact,t.received,key,PRESENCE_WINDOW_MS,a.channel,t.inbound_id])
  return result.rows.length===1
}
