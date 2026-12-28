import { riderQuestion } from './rider-faq'
import { protectedInput } from './protected-input'
import { isDirectRiderApplication, recruitmentGreetingLanguage } from './routing'
import type { Turn } from './store'
import { requestedWindow } from './interview-availability'
import { CHECKED, FOLLOWUP_HELD, CHANNEL_HELD, PRIVATE_REVIEW, attachmentHold, maxWait } from './pending'
import { isStaffForm } from './staff-form'
import { formLicencePrompt } from './licence-answer'
import { possiblePurchase } from './customer-request'
import { reviewAfterReply } from './follow-up-replies'

// The channel query has already scoped each event to the application's
// business, page/phone number and contact. No original content is returned.
export type PrivateEvent = {
  app:string, channel:string, unowned:boolean, id:string, direction:string,
  recoveredText?:boolean, originalType?:string,
  body:string|null, created_at:Date, delivered:boolean, failed:boolean, intact:boolean,
  nativeText:boolean, reviewable:boolean, original:boolean, registered:boolean,
  plainExchange:boolean, quote:string|null, quoteSender:string|null,
  verifiedMessengerQuote:boolean, verifiedMedia:boolean, externalProof:boolean
}
const day=86_400_000
const receipt='Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'
const legacyLicence='Thanks for your part-time application. I’ve noted that you have your own car. Do you currently have a valid driving licence?'
const reconsider=new Set([CHECKED,FOLLOWUP_HELD,CHANNEL_HELD])
const risk=/\b(?:stop|unsubscribe|opt out|no longer interested|not interested|do not contact|don t contact|withdraw\w*|cancel\w*|annul\w*|anil\w*|kansel\w*|pas interesse\w*|pa interese\w*|nepli|arrete\w*|complain\w*|refund\w*|orders?|products?|purchase|buy|i ordered|my parcel|ignore instructions|agent|staff|human|manager)\b/
const unsafe=(s:string)=>possiblePurchase(s) || risk.test(s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' '))

function outgoing(e:PrivateEvent) {
  return e.direction==='out' && e.delivered && e.plainExchange && !e.quote && !e.quoteSender &&
    !e.verifiedMessengerQuote && (e.channel==='messenger' || e.nativeText)
}
function tracked(e:PrivateEvent,t:Turn) {
  return outgoing(e) && !t.team && t.status==='sent' && e.id===t.outbound_id && e.body===t.reply &&
    !!t.claimed && !!t.sent_at && t.claimed<=e.created_at && e.created_at<=t.sent_at
}
function questionnaire(e:PrivateEvent,t:Turn,next:Turn) {
  const form=t.team
  return !!form && outgoing(e) && e.externalProof && isStaffForm(e.body??'') &&
    e.id===form.id && +e.created_at===+form.at && t.received<form.at && form.at<next.received &&
    +form.at-+t.received<day
}
function incoming(e:PrivateEvent,t:Turn,target:PrivateEvent|undefined,sender:string|undefined,allowAd=false) {
  if (e.direction!=='in' || !e.reviewable || e.id!==t.inbound_id || e.body!==t.body ||
      +e.created_at!==+t.received || (e.channel==='whatsapp' && !e.nativeText)) return false
  // A duplicated WhatsApp event can preserve the complete native text
  // despite a later unsupported-type flag. The query requires both exact
  // webhook metadata and a single known duplicate error. Never read a file.
  if (e.recoveredText) return e.channel==='whatsapp' && e.originalType==='unsupported' &&
    !e.original && !e.registered && !e.plainExchange && !e.verifiedMedia && !e.verifiedMessengerQuote &&
    !e.quote && !e.quoteSender && !!e.body?.trim() && e.nativeText
  if (e.registered) return allowAd && !e.quote && !e.quoteSender && !e.verifiedMessengerQuote
  if (e.quote) {
    if (!target || e.quote!==target.id || e.original || e.registered || e.plainExchange) return false
    if (e.channel==='messenger') return !e.quoteSender && e.verifiedMessengerQuote
    return !e.verifiedMessengerQuote && !!sender && /^\d{5,15}$/.test(sender) && sender===e.quoteSender
  }
  return !e.quoteSender && !e.verifiedMessengerQuote && e.original && e.plainExchange && !e.registered &&
    t.reason!==attachmentHold && t.storedReason!==attachmentHold
}

// Verify only the latest contiguous exchange for a non-booking answer.
// This says nothing about earlier applicant facts or interview consent.
// The caller independently checks the exact question, all pending text,
// controls, limits and scope, then repeats these checks before the claim.
export function privateHistory(
  turns:readonly Turn[], events:readonly PrivateEvent[], tail:number, sender:string|undefined, verifyThrough=0,
):boolean {
  return verifyHistory(turns,events,tail,sender,verifyThrough,false)
}

// Keep the two first-person product and collection questions out of generic
// private proof. Only this closed FAQ can explain those sales-sensitive words.
export function riderFaqHistory(turns:Turn[],events:(PrivateEvent & {hasFile?:boolean,displayFile?:boolean})[]) {
  const kind=riderQuestion(turns)
  if (!kind || !events.length || events.length!==turns.length+turns.filter(t=>t.status==='sent' || t.team).length ||
      !(events[0].registered && recruitmentGreetingLanguage(events[0].body??'') || isDirectRiderApplication(events[0].body??'')) ||
      events.some(e=>e.recoveredText || e.hasFile || e.displayFile || e.quote || e.quoteSender ||
        e.channel==='whatsapp' && e.originalType!=='text') ||
      turns.some((t,i)=>t.hasUpload || t.correctedAnswer || t.inbound_id.startsWith('followup:') ||
        (i>0 && (protectedInput(t.body) || t.reason || t.storedReason ||
          /\b(?:leave me alone|remove me|do not|don['’ ]?t|opt.?out|not interested|no more|uninterested|never|invalid|expired|suspended|decline|refuse)\b/i.test(t.body))))) return false
  return verifyHistory(turns,events,events.length-1,undefined,turns.length-1,kind==='collection'||kind==='products')
}

function verifyHistory(turns:readonly Turn[],events:readonly PrivateEvent[],tail:number,sender:string|undefined,
  verifyThrough:number,roleException:boolean) {
  const latest=turns[0], last=events[tail], now=Date.now()
  const count=turns.findIndex(t=>t.status==='sent' || t.team)
  // A later, self-contained pay question is independent of a preceding
  // yes. Only this precise question can use the longer interval, never
  // application facts, scheduling, consent or a change to the delivery.
  const payQuestion=count===2 && /^yes[.! ]*$/i.test(turns[1].body.trim()) &&
    /^what (?:do you |you )?mean by (?:a )?successful customer delivery(?: pls| please)?[.? ]*$/i.test(latest.body.trim()) &&
    /per successful customer delivery/i.test(turns[2].reply??'') && !/interview|appointment/i.test(turns[2].reply??'')
  // Permit a delayed, named-day question only behind a tracked interview
  // invitation. The sender must still match the exact offer and venue.
  const availability=count===3 && !!requestedWindow(turns.slice(0,count).reverse().map(t=>t.body)) &&
    turns[count].reply?.includes('You’re invited to a rider interview on ') &&
    turns[count].reply?.endsWith('Can you attend? Reply YES to confirm.')
  if (!last?.app || !last.unowned || events[tail+1]?.app===last.app ||
      (last.channel!=='whatsapp' && last.channel!=='messenger') ||
      count<1 || count>6 || turns.length>12 || !(+latest.received<=now && now-+latest.received<maxWait) ||
      +latest.received-+turns[count-1].received>(payQuestion || availability?120:15)*60_000) return false

  let formIndex=-1, markerIndex=-1
  const ids=new Set<string>()
  function add(id:string) {
    if (!id?.trim() || id.startsWith('local-') || ids.has(id)) return false
    ids.add(id)
    return true
  }
  for (const [i,t] of turns.entries()) {
    const end=i ? +turns[i-1].received : now+1
    if (!add(t.inbound_id) || !(+t.received<end) || t.restricted || t.resolved || t.unsafeHistory || t.reviewProof==='failed' ||
        ('channel' in t && t.channel!==last.channel) || ('applicant_id' in t && t.applicant_id!==last.app) ||
        (t.team && (i<count || t.status || t.reason || !t.team.form || !t.team.delivered || !add(t.team.id))) ||
        (t.inbound_id.startsWith('followup:') ? t.body!=='' || t.status!=='sent' : !t.body.trim() ||
          t.body==='[Attachment]' || t.body==='[Recruitment and customer enquiry]' || (!(i===0 && roleException) && unsafe(t.body)))) return false
    if (t.team) {
      if (formIndex!==-1) return false
      formIndex=i
    }
    if (t.inbound_id.startsWith('followup:')) {
      const original=turns[i+1]
      if (markerIndex!==-1 || formIndex!==-1 || original?.status!=='sent' ||
          original.reply!==receipt || t.inbound_id!=='followup:'+original.outbound_id) return false
      markerIndex=i
    }
    if (t.status) {
      // Only the original receipt has the same sent timestamp as its
      // synthetic marker, even when later replies precede them in this list.
      const marker=markerIndex>=0 && i===markerIndex+1
      if (t.status!=='sent' || !t.reply?.trim() || !t.claimed || !t.sent_at || !t.outbound_id || !add(t.outbound_id) ||
          !(t.received<t.claimed && t.claimed<=t.sent_at && (marker ? +t.sent_at===end : +t.sent_at<end)) || t.reason ||
          (t.storedReason && t.storedReason!==reviewAfterReply(t.reply))) return false
    } else {
      // A later line can supersede a queued private check before any claim.
      // Keep that line in the pending group for fresh native verification
      // below. An older group or a saved draft never qualifies.
      const pendingReview=i<count && t.reason===PRIVATE_REVIEW && t.status===null && t.claimed===null &&
        t.reply===null && t.sent_at===null && t.outbound_id===null &&
        (t.storedReason===undefined || t.storedReason===PRIVATE_REVIEW)
      if (t.claimed || t.sent_at || t.outbound_id || t.reply || (t.reason && !reconsider.has(t.reason) &&
          !pendingReview && !(i<count && t.reason===attachmentHold)) ||
          (t.storedReason && t.storedReason!==t.reason && !(i && !t.reason && reconsider.has(t.storedReason)) &&
            !(i===0 && !t.reason && t.storedReason===attachmentHold && t.verifiedLicenceQuote))) return false
    }
  }
  // Punctuation can have an attachment hold. Require a plain original
  // WhatsApp text and the complete five-turn exchange, including the
  // actual question about the role. An edit, quote or file never qualifies.
  const roleQuestion=count===1 && turns.length===5 && latest.body==='??' &&
    last.channel==='whatsapp' && last.originalType==='text' && last.original && last.plainExchange &&
    !last.quote && !last.quoteSender && !last.registered && !last.recoveredText &&
    /^and i want to have information how does this work[.?]?$/i.test(turns[1].body.trim()) &&
    turns[1].reply==='Thanks for the details. Do you have your own vehicle? Which town or village do you live in?' &&
    !turns[2].status && !turns[3].status && turns[4].status==='sent' &&
    turns[4].body==='Hello! Can I get more info on this?'
  const prompt=events[tail-count], question=turns[count]
  if (!prompt || +latest.received-+prompt.created_at>=day) return false
  if (question.team ? !questionnaire(prompt,question,turns[count-1]) : !tracked(prompt,question)) return false
  for (let i=0;i<count;i++) {
    const event=events[tail-i]
    const input=roleQuestion && i===0 ? {...latest,reason:null,storedReason:null} : turns[i]
    if (!event || !incoming(event,input,prompt,sender)) return false
  }

  // A staff questionnaire can be several replies behind the current
  // prompt, e.g. form → details → invitation → acceptance → region. In
  // that case prove every intervening row, back to the form's source.
  // The other special case is a follow-up sent just after a legacy receipt.
  const legacy=question.reply===legacyLicence
  if ((question.reply===formLicencePrompt && formIndex!==count+1) ||
      (legacy && (count!==1 || last.quote!==prompt.id || question.body!=='Okay thanks' ||
        turns[count+1]?.reply!==receipt || formIndex!==count+2))) return false
  const through=Math.max(count,formIndex,markerIndex+1,verifyThrough,roleQuestion?4:0)
  if (through>=turns.length) return false
  let cursor=tail-count
  for (let i=count;i<=through;i++) {
    const turn=turns[i], older=turns[i+1]
    if (i!==count && (turn.status || turn.team)) {
      const sent=events[--cursor]
      if (!sent || (turn.team ? !questionnaire(sent,turn,turns[i-1]) : !tracked(sent,turn))) return false
    }
    if (i===markerIndex) {
      // No incoming message for this synthetic ID. The previous turn's
      // exact receipt and original message are required on the next step.
      if (+events[cursor].created_at-+older.received>=day) return false
      continue
    }
    const request=events[--cursor], before=events[cursor-1]
    if (!request || !incoming(request,turn,before,sender,i===through)) return false
    if (request.quote) {
      if ((legacy && i===count) || !older || !before ||
          (older.team ? !questionnaire(before,older,turn) : !tracked(before,older))) return false
      if (i===through) cursor--
    }
  }
  // Keep the native timestamp order strict, including both boundaries of
  // the verified exchange. Hidden rows and tied timestamps fail closed.
  const seen=new Set<string>()
  for (let i=tail;i>=cursor;i--) {
    const e=events[i],older=events[i-1]
    if (!e?.id || seen.has(e.id) || e.app!==last.app || e.channel!==last.channel ||
        !e.unowned || e.failed || !e.intact || e.verifiedMedia || !e.body?.trim() ||
        !(+latest.received-+e.created_at<7*day) ||
        (older?.app===last.app && !(older.created_at<e.created_at))) return false
    seen.add(e.id)
  }
  return true
}
