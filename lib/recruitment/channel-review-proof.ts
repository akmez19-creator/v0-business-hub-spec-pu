import { attachmentHold, CHECKED, CHANNEL_REVIEW, maxWait } from './pending'
import { protectedInput } from './protected-input'
import { isDirectRiderApplication, recruitmentGreetingLanguage } from './routing'
import type { Turn } from './store'

// The channel query binds events to the business, page/number and applicant.
// No raw media, URL, file name, transcript or candidate facts leave this check.
export type ChannelReviewEvent = {
  app:string, channel:string, available:boolean, id:string, direction:string,
  created_at:Date, body:string|null, delivered:boolean, failed:boolean, intact:boolean,
  reviewable:boolean, nativeText:boolean, original:boolean, registered:boolean,
  plainExchange:boolean, quote:string|null, quoteSender:string|null,
  verifiedMessengerQuote?:boolean, verifiedMedia?:boolean
}
type Proof = 'quoted'|'plain'|'attachment'
const day=86_400_000
const sensitive=/[<>@#\[\]{}]|\p{Cf}|https?:|www\.|(?:\d\D*){5}|\b(?:password|bank|passport|nic|id|identity|cv|brn|statement|document|attachment|deposit|prompt|system|forwarded|edited)\b/iu
const appointment=/\b(?:interview|entretien|appointment|rendez[- ]vous|booked|confirmation|reply yes|répondez oui|reponn wi)\b/iu
// A question about availability is distinct from acceptance, a request to
// reschedule, or an affirmative that happens to end with a question mark.
const visitQuestion=/^(?:(?:can|could|may) i (?:come|attend) (?:earlier|later)(?: (?:like|at|around) (?:0?[1-9]|1[0-2]) ?(?:am|pm))?|(?:on )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow)(?: morning| afternoon| evening)?,? is it possible|what time is the interview|(?:est[- ]ce que )?je peux venir (?:plus t[oô]t|plus tard)|(?:eski )?mo kapav vini pli (?:boner|tar)) *\??$/iu
const routineBeforeMedia=/^(?:i (?:have my own|own a) (?:vehicle|car|motorcycle|motorbike|van)|i have a valid driving licen[cs]e|(?:full|part)[- ]time)[.!]?$/i

function quotedAnswer(e:ChannelReviewEvent,prompt:ChannelReviewEvent,sender:string|undefined) {
  if (e.quote!==prompt.id || e.original || e.registered || e.plainExchange) return false
  if (e.channel==='messenger') return e.verifiedMessengerQuote===true
  return e.nativeText && !!sender && /^\d{5,15}$/.test(sender) && e.quoteSender===sender
}

// Recruitment turns are newest first. Original channel events are grouped by
// applicant, oldest first. Verify the sequence again at reservation time.
// This result cannot establish consent, resolve a hold or authorize a send.
export function channelReviewProof(
  turns:readonly Turn[], events:readonly ChannelReviewEvent[], tail:number,
  sender:string|undefined, verifiedQuestion:(body:string)=>boolean,
):Proof|undefined {
  const last=events[tail], latest=turns[0], now=Date.now()
  if (!last?.available || !last.app || !latest || turns.length>12 || turns.some(t=>!t.body?.trim() || t.body.length>400) ||
      (last.channel!=='whatsapp' && last.channel!=='messenger') ||
      last.direction!=='in' || events[tail+1]?.app===last.app ||
      !(+latest.received<=now && now-+latest.received<maxWait)) return
  const previousIndex=turns.findIndex(t=>t.status==='sent')
  const opening=previousIndex<0, pending=opening ? turns.length : previousIndex
  const visit=!opening && appointment.test(turns[pending].reply??'')
  if (opening && (last.channel!=='whatsapp' || latest.reviewProof!=='registered' ||
      turns.some(t=>!recruitmentGreetingLanguage(t.body)))) return
  if (visit) {
    const alternative=pending===2 && /^(?:on )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday) is it possible *\?$/i.test(turns[1].body.trim()) &&
      /^or (?:tomorrow|(?:on )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)) (?:morning|afternoon|evening) *\??$/i.test(latest.body.trim())
    if (!alternative && (pending!==1 || !visitQuestion.test(latest.body.trim()))) return
  }
  if (pending<1 || pending>5 || +latest.received-+turns[pending-1].received>60_000 ||
      turns.some((t,i)=>t.restricted || t.team || t.resolved || (!visit && t.acknowledged) || t.unsafeHistory || t.reviewProof==='failed' ||
        ('channel' in t && t.channel!==last.channel) || ('applicant_id' in t && t.applicant_id!==last.app) ||
        (t.storedReason && t.storedReason!==t.reason) ||
        (t.reason && !(i<pending && t.reason===attachmentHold) &&
          !(i===0 && (t.reason===CHECKED || t.reason===CHANNEL_REVIEW))) ||
        (t.status ? t.status!=='sent' || !t.claimed || !t.sent_at || !t.outbound_id || !t.reply || (!visit && appointment.test(t.reply)) :
          t.claimed || t.sent_at || t.outbound_id || t.reply))) return

  const ids=new Set<string>()
  let cursor=tail, newer=now+1
  function take(direction:'in'|'out',id:string) {
    const e=events[cursor--]
    if (!e || e.app!==last.app || e.channel!==last.channel || !e.available ||
        !id?.trim() || id.startsWith('local-') || id.startsWith('followup:') || ids.has(id) ||
        e.id!==id || e.direction!==direction || e.failed || !(+e.created_at<newer) ||
        +latest.received-+e.created_at>=7*day) return
    ids.add(id)
    newer=+e.created_at
    return e
  }

  let proof:Proof='plain'
  for (const [i,t] of turns.entries()) {
    if (t.status) {
      if (!t.claimed || !t.sent_at || !t.reply || !t.outbound_id ||
          !(t.received<t.claimed && t.claimed<=t.sent_at && +t.sent_at<newer) ||
          (i===pending && !verifiedQuestion(t.reply))) return
      const sent=take('out',t.outbound_id)
      if (!sent?.intact || !sent.delivered || !sent.plainExchange || sent.body!==t.reply ||
          (last.channel==='whatsapp' && !sent.nativeText) ||
          sent.created_at<t.claimed || sent.created_at>t.sent_at) return
    } else if (i>=pending) return

    const incoming=take('in',t.inbound_id)
    if (!incoming || +incoming.created_at!==+t.received) return
    if (incoming.verifiedMedia) {
      // A single new, captionless native attachment can only prompt a request
      // for a text reply. Earlier text must independently be unambiguous.
      if (i!==0 || t.body!=='[Attachment]' || (incoming.body!==null && incoming.body!=='') ||
          incoming.quote || incoming.quoteSender || incoming.original || incoming.registered || incoming.plainExchange ||
          (last.channel==='whatsapp' && !incoming.intact) ||
          (t.reason!==attachmentHold && t.reason!==CHANNEL_REVIEW)) return
      proof='attachment'
    } else {
      if (!incoming.intact || !incoming.reviewable || t.body!==incoming.body ||
          sensitive.test(t.body) || protectedInput(t.body) ||
          (last.channel==='whatsapp' && !incoming.nativeText)) return
      if (proof==='attachment' && i<pending && !routineBeforeMedia.test(t.body.trim())) return
      if (incoming.quote) {
        const previous=turns[i<pending ? pending : i+1]
        const prompt=events[cursor-(i<pending ? pending-i-1 : 0)]
        if (!prompt || !previous?.outbound_id || previous.outbound_id!==prompt.id || !previous.reply ||
            !verifiedQuestion(previous.reply) ||
            !quotedAnswer(incoming,prompt,sender)) return
        if (i<pending && proof!=='attachment') proof='quoted'
      } else {
        if (incoming.quoteSender || t.reason===attachmentHold || incoming.verifiedMessengerQuote) return
        const source=opening ? i===turns.length-1 : i>=pending
        if (incoming.registered) {
          const repeat=!opening && i===0 && pending===1 && !visit && last.body===turns.at(-1)?.body
          if ((!source && !repeat) || last.channel!=='whatsapp' || !recruitmentGreetingLanguage(t.body)) return
        } else if (!incoming.original || !incoming.plainExchange) return
        // A later explicit new application can stand on its own. Never use
        // an older conversation to supply missing fields or skip a hold.
        if (source && (incoming.registered || (!opening && isDirectRiderApplication(t.body)))) {
          const before=events[cursor]
          if (before?.app===last.app && (!(before.created_at<incoming.created_at) || (
              +latest.received-+before.created_at<7*day &&
              (before.direction!=='out' || !before.delivered || before.failed || !before.intact ||
               before.id!==turns[i+1]?.outbound_id || before.body!==turns[i+1]?.reply)))) return
          return proof
        }
      }
    }
    // All bubbles in the latest group must follow this exact question. A
    // response to a previous question cannot be moved to a later one.
    if (!opening && i+1>=pending) {
      const previous=turns[i+1]
      if (!previous?.sent_at || +t.received-+previous.sent_at>=day) return
    }
  }
}
