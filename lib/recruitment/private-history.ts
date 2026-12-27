import type { Turn } from './store'
import { CHECKED, FOLLOWUP_HELD, CHANNEL_HELD, PRIVATE_REVIEW, attachmentHold, maxWait } from './pending'
import { isStaffForm } from './staff-form'
import { formLicencePrompt } from './licence-answer'
import { possiblePurchase } from './customer-request'
import { reviewAfterReply } from './follow-up-replies'

// The channel query has already scoped each event to the application's
// business, page/phone number and contact. No original content is returned.
export type PrivateEvent = {
  app:string, channel:string, unowned:boolean, id:string, direction:string,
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
function incoming(e:PrivateEvent,t:Turn,target:PrivateEvent|undefined,sender:string|undefined) {
  if (e.direction!=='in' || !e.reviewable || e.id!==t.inbound_id || e.body!==t.body ||
      +e.created_at!==+t.received || (e.channel==='whatsapp' && !e.nativeText)) return false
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
  turns:readonly Turn[], events:readonly PrivateEvent[], tail:number, sender:string|undefined,
):boolean {
  const latest=turns[0], last=events[tail], now=Date.now()
  const count=turns.findIndex(t=>t.status==='sent' || t.team)
  if (!last?.app || !last.unowned || events[tail+1]?.app===last.app ||
      (last.channel!=='whatsapp' && last.channel!=='messenger') ||
      count<1 || count>6 || turns.length>12 || !(+latest.received<=now && now-+latest.received<maxWait) ||
      +latest.received-+turns[count-1].received>15*60_000) return false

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
          t.body==='[Attachment]' || t.body==='[Recruitment and customer enquiry]' || unsafe(t.body))) return false
    if (t.status) {
      const marker=i===count+1 && t.reply===receipt && turns[count].inbound_id==='followup:'+t.outbound_id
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
  const prompt=events[tail-count], question=turns[count]
  if (!prompt || +latest.received-+prompt.created_at>=day) return false
  if (question.team) {
    const form=question.team
    if (!outgoing(prompt) || !prompt.externalProof || !isStaffForm(prompt.body??'') ||
        prompt.id!==form.id || +prompt.created_at!==+form.at || !(question.received<form.at && form.at<turns[count-1].received) ||
        +form.at-+question.received>=day) return false
  } else if (!tracked(prompt,question)) return false
  for (let i=0;i<count;i++) {
    const event=events[tail-i]
    if (!event || !incoming(event,turns[i],prompt,sender)) return false
  }

  // A legacy follow-up has two consecutive tracked outbound messages.
  // Match the original receipt too. The synthetic marker isn't an applicant.
  let index=count, cursor=tail-count-1
  if (question.inbound_id.startsWith('followup:')) {
    const original=turns[++index],ack=events[cursor--]
    if (!original || !ack || !tracked(ack,original) || original.reply!==receipt ||
        question.inbound_id!=='followup:'+original.outbound_id || +question.received!==+original.sent_at! ||
        +prompt.created_at-+original.received>=day) return false
  }
  // Some legacy applications have a real acknowledgement instead of a
  // synthetic marker. Independently recheck the whole exchange, including
  // the sender of the answer quoting this exact licence question.
  if (question.reply===legacyLicence) {
    const thanks=events[cursor--],ack=events[cursor--],original=turns[++index]
    if (count!==1 || last.quote!==prompt.id || question.body!=='Okay thanks' ||
        !thanks || thanks.quote || !incoming(thanks,question,undefined,sender) ||
        !ack || !original || original.reply!==receipt || !tracked(ack,original)) return false
  }
  const request=events[cursor], before=events[cursor-1], earlier=turns[index+1]
  if (!request || request.direction!=='in' || request.id!==turns[index].inbound_id ||
      request.body!==turns[index].body || +request.created_at!==+turns[index].received ||
      !request.reviewable || (request.channel==='whatsapp' && !request.nativeText)) return false
  const form=earlier?.team
  if (turns.some(t=>t.team && t!==earlier && t!==question) ||
      ((question.reply===formLicencePrompt || question.reply===legacyLicence) && !form) || (question.team && form)) return false
  if (form) {
    if (!before || !outgoing(before) || !before.externalProof || !isStaffForm(before.body??'') ||
        before.id!==form.id || +before.created_at!==+form.at || earlier.status ||
        !(earlier.received<form.at && form.at<request.created_at) || +form.at-+earlier.received>=day) return false
  }
  if (request.registered) {
    if (form || request.quote || request.quoteSender || request.verifiedMessengerQuote) return false
  } else {
    if (request.quote && (!before || !earlier || (!form && !tracked(before,earlier)))) return false
    if (!incoming(request,turns[index],before,sender)) return false
  }
  if (form || request.quote) cursor--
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
