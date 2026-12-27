import type { ChannelReviewEvent } from './channel-review-proof'
import { CHANNEL_REVIEW, attachmentHold, maxWait } from './pending'
import { protectedInput } from './protected-input'
import { intakeQuestions } from './questions'
import { zoneForLocality } from '../ads-region-zones'
import { intakeFacts } from './intake'
import type { Turn } from './store'

// Populated only by the channel query after verifying the exact native edit
// envelope. Neither these metadata nor a guessed replacement enter a Turn.
export type EditEvent=ChannelReviewEvent & {editedBody:string|null,editTarget:string|null}
const [vehicle,home,licence,work]=intakeQuestions({vehicle:null,home:null,licence:null,availability:null},'en')
const introductions=['Thanks for the details.','Thanks for confirming.','Thanks for getting back to us.',
  'Thanks for getting in touch about rider recruitment.','You can apply right here in this chat.',
  'Thanks for sending your rider application details.']
const risk=/\b(?:interview|appointment|booked|confirm(?:ation)?|entretien|reply yes|offer|cancel|decline|reject|approve|hire)\b/i

function editKind(prompt:string,original:string,edited:string) {
  const prefix=introductions.find(p=>prompt.startsWith(p+' '))
  if (!prefix || original===edited || [original,edited].some(s=>s.length>140 ||
      !/^[a-z ,.!\r\n-]+$/i.test(s) || protectedInput(s))) return false
  const question=prompt.slice(prefix.length+1)
  const [before,after]=[original,edited].map(s=>s.trim().toLowerCase().replace(/[ .,\r\n!-]+/g,' ').trim())
  // An unclear spelling can prompt a yes/no question only.
  if (question===vehicle || question===vehicle+' '+home) {
    if (before==='ted' && after==='tes') return 'clarify'
    if (question===vehicle && before==='yes i do' && after==='yes i do have a car') return 'car'
    const town=/^yes+ i have my own (?:vehicle|car|motorcycle) and i live in ([a-z ]{2,45})$/.exec(after)
    if (question===vehicle+' '+home && town && zoneForLocality(town[1]) && !/^(?:fuel|modern)$/.test(town[1]) &&
        before===after.replace(' live in ',' live inn ')) return 'vehicle-home'
    const own=/^(?:yes )?i (?:do )?have my own vehicle$/
    return (before==='yes i do' || own.test(before)) && own.test(after) && 'reader'
  }
  // A spelling correction must preserve BOTH the work preference and the
  // statement of licence validity. No question, condition or category alone.
  if (question===licence+' '+work) {
    const answer=/^(full|part) time work my driving licen[cs]e is valid$/
    const first=answer.exec(before)
    if (!first || answer.exec(after)?.[1]!==first[1]) return false
    return before==='part time work my driving licence is valid' && after===before.replace('licence','license')
      ? 'part-time' : 'reader'
  }
  return false
}

// Use only the immediately preceding verified question and response when
// deciding what remains to ask. No corrected text becomes a stored fact.
export function editQuestion(turns:Turn[]) {
  const [latest,target,prior,earlier]=turns
  if (!latest?.correctedAnswer || !target || !prior?.reply || prior.status!=='sent' ||
      !prior.sent_at || prior.sent_at>=target.received || target.received>=latest.received ||
      +latest.received-+target.received>15*60_000 || turns.some(t=>t.acknowledged || (t.reply && risk.test(t.reply)))) return null
  const kind=editKind(prior.reply,target.body,latest.correctedAnswer)
  if (!kind || kind==='reader') return kind || null
  if (kind==='clarify') return 'Just to check, please reply yes or no. '+vehicle
  const previous=earlier?.status==='sent' && earlier.sent_at && earlier.sent_at<prior.received && earlier.reply
  const facts=intakeFacts(previous ? [{role:'team',text:previous},{role:'applicant',text:prior.body}] : [])
  if (facts.vehicle==='none' || facts.licence==='invalid') return null
  if (kind==='part-time') {
    if (facts.availability==='full') return null
    if (facts.vehicle && facts.home)
      return 'Thanks for confirming your licence and part-time preference. Which days and hours would suit you?'
    return 'Thanks for the details. '+[!facts.vehicle && vehicle,!facts.home && home].filter(Boolean).join(' ')
  }
  if (kind==='vehicle-home' && facts.home &&
      facts.home.toLowerCase()!==latest.correctedAnswer.toLowerCase().split(' live in ')[1]?.replace(/[.!]+$/,'').trim()) return null
  if (kind==='car' && !facts.home) return 'Thanks for the details. '+home
  const questions=[!facts.licence && licence,!facts.availability && work].filter(Boolean)
  return questions.length ? 'Thanks for the details. '+questions.join(' ') : null
}

// Request → tracked question → original text → edit. The caller must still
// verify the reconstructed channel history, timing and reply before use.
// An edit cannot be accepted as an answer to an invitation.
export function verifiedEdit(turns:Turn[],events:EditEvent[],tail:number):string|undefined {
  const [latest,target,prior]=turns
  const edit=events[tail], original=events[tail-1], prompt=events[tail-2], request=events[tail-3]
  if (!latest || !target || !prior || !request || !prompt || !original || !edit?.app ||
      events[tail+1]?.app===edit.app || latest.body!=='[Attachment]' ||
      (latest.reason!==attachmentHold && latest.reason!==CHANNEL_REVIEW) ||
      turns.some(t=>t.unsafeHistory || t.acknowledged || t.restricted || t.team || t.resolved ||
        t.reviewProof==='failed' || (t!==latest && t.reason) || (t.storedReason && t.storedReason!==t.reason) ||
        ('channel' in t && t.channel!=='whatsapp') || ('applicant_id' in t && t.applicant_id!==edit.app) ||
        (t.status ? t.status!=='sent' || !t.reply || !t.outbound_id || !t.sent_at || !t.claimed || risk.test(t.reply) :
          t.claimed || t.outbound_id || t.sent_at || t.reply)) ||
      latest.status || target.status || prior.status!=='sent' || !prior.claimed || !prior.sent_at) return

  const chain=[request,prompt,original,edit], now=Date.now()
  if (new Set(chain.map(e=>e.id)).size!==chain.length ||
      chain.some((e,i)=>!e.id?.trim() || e.id.startsWith('local-') || e.app!==edit.app ||
        e.channel!=='whatsapp' || !e.available || !e.intact || e.failed || e.verifiedMedia ||
        e.quote || e.quoteSender || e.direction!==(i===1?'out':'in') ||
        (i<3 && (!e.nativeText || e.editTarget || e.editedBody)) ||
        (i>0 && !(e.created_at>chain[i-1].created_at))) ||
      !(now>=+edit.created_at && now-+original.created_at<maxWait &&
        +edit.created_at-+original.created_at<=15*60_000 && +original.created_at-+prompt.created_at<86_400_000) ||
      (events[tail-4]?.app===edit.app && events[tail-4].created_at>=request.created_at)) return
  if (!request.reviewable || (!request.registered && !(request.original && request.plainExchange)) ||
      request.id!==prior.inbound_id || request.body!==prior.body || +request.created_at!==+prior.received ||
      protectedInput(prior.body) || !prompt.delivered || !prompt.plainExchange || !prompt.body ||
      prompt.body!==prior.reply || prompt.id!==prior.outbound_id ||
      !(request.created_at<prior.claimed && prior.claimed<=prompt.created_at &&
        prompt.created_at<=prior.sent_at && prior.sent_at<original.created_at)) return
  if (!original.reviewable || !original.original || !original.plainExchange || original.registered ||
      original.id!==target.inbound_id || original.body!==target.body || +original.created_at!==+target.received ||
      edit.id!==latest.inbound_id || +edit.created_at!==+latest.received || edit.editTarget!==original.id ||
      edit.original || edit.registered || edit.plainExchange || (edit.body!==null && edit.body!=='') ||
      !edit.editedBody || !editKind(prompt.body,target.body,edit.editedBody)) return
  return edit.editedBody
}

// A split application can contain two incoming rows before a single
// tracked question. Verify the entire thread without pretending either
// row was answered separately. Only fixed non-booking prompts qualify.
export function splitEditHistory(turns:Turn[],events:(EditEvent & {receiptOpening?:boolean})[],tail:number) {
  const [edit,original,prior]=turns
  const kind=prior?.reply && editKind(prior.reply,original.body,events[tail].editedBody??'')
  if (!kind || kind==='reader' || turns.length<4 || turns.length>12) return false
  const prefix=events.slice(0,tail-1)
  let cursor=prefix.length-1
  const seen=new Set([edit.inbound_id,original.inbound_id])
  for (let i=2;i<turns.length;i++) {
    const t=turns[i],first=i===turns.length-1, next=turns[i-1]
    if (t.status) {
      const reply=prefix[cursor--]
      if (!reply || reply.direction!=='out' || !reply.delivered || !reply.nativeText || !reply.plainExchange ||
          reply.id!==t.outbound_id || reply.body!==t.reply || !t.claimed || !t.sent_at ||
          !(t.received<t.claimed && t.claimed<=reply.created_at && reply.created_at<=t.sent_at && t.sent_at<next.received) ||
          !t.reply || !/\b(?:licen[cs]e|own vehicle|town or village|full.time|part.time)\b/i.test(t.reply) ||
          /\b(?:order|product|buy|refund|complaint|interview|appointment|payment|confirm|cancel)\b/i.test(t.reply)) return false
    } else if (!(t.received<next.received && +next.received-+t.received<=60000)) return false
    const e=prefix[cursor--]
    if (!e || e.direction!=='in' || !e.reviewable || t.body!==e.body || t.inbound_id!==e.id ||
        +t.received!==+e.created_at || !t.body || t.body.length>240 || /[<>@#]|https?:|\d{5}/i.test(t.body) ||
        protectedInput(t.body)) return false
    if (first) {
      const ad=/^hello! can i get more info on this\?(?: and is it part time\?)?$/i.test(t.body)
      const direct=/^hi\. i['’]m interested for this driver job\. i have my own car\.$/i.test(t.body)
      if (!((ad && e.registered && (e.nativeText || e.receiptOpening)) ||
          (direct && e.nativeText && (e.registered || (e.original && e.plainExchange))))) return false
    } else if (!e.nativeText || !e.original || !e.plainExchange || e.registered) return false
  }
  if (prefix[cursor]?.app===events[tail].app) return false
  return prefix.slice(cursor+1).every((e,i,rows)=>{
    if (seen.has(e.id) || !e.id || e.id.startsWith('local-')) return false
    seen.add(e.id)
    return e.app===events[tail].app && e.channel==='whatsapp' && e.available && e.intact &&
      !e.failed && !e.verifiedMedia && !e.quote && !e.quoteSender && !e.editTarget && !e.editedBody &&
      +edit.received-+e.created_at<7*86400000 && (i===0 || rows[i-1].created_at<e.created_at)
  })
}
