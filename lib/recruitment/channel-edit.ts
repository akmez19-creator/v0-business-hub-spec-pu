import type { ChannelReviewEvent } from './channel-review-proof'
import { CHANNEL_REVIEW, attachmentHold, maxWait } from './pending'
import { protectedInput } from './protected-input'
import { intakeQuestions } from './questions'
import type { Turn } from './store'

// Populated only by the channel query after verifying the exact native edit
// envelope. Neither these metadata nor a guessed replacement enter a Turn.
export type EditEvent=ChannelReviewEvent & {editedBody:string|null,editTarget:string|null}
const [vehicle,home,licence,work]=intakeQuestions({vehicle:null,home:null,licence:null,availability:null},'en')
const introductions=['Thanks for the details.','Thanks for confirming.','Thanks for getting back to us.',
  'Thanks for getting in touch about rider recruitment.','You can apply right here in this chat.',
  'Thanks for sending your rider application details.']
const risk=/\b(?:interview|appointment|booked|confirm(?:ation)?|entretien|reply yes|offer|cancel|decline|reject|approve|hire)\b/i

function harmless(prompt:string,original:string,edited:string) {
  const prefix=introductions.find(p=>prompt.startsWith(p+' '))
  if (!prefix || original===edited || [original,edited].some(s=>s.length>140 ||
      !/^[a-z ,.!\r\n-]+$/i.test(s) || protectedInput(s))) return false
  const question=prompt.slice(prefix.length+1)
  const [before,after]=[original,edited].map(s=>s.trim().toLowerCase().replace(/[ .,\r\n!-]+/g,' ').trim())
  // Only one yes/no question. The new text must explicitly name ownership.
  if (question===vehicle || question===vehicle+' '+home) {
    const own=/^(?:yes )?i (?:do )?have my own vehicle$/
    return (before==='yes i do' || own.test(before)) && own.test(after)
  }
  // A spelling correction must preserve BOTH the work preference and the
  // statement of licence validity. No question, condition or category alone.
  if (question===licence+' '+work) {
    const answer=/^(full|part) time work my driving licen[cs]e is valid$/
    const first=answer.exec(before)
    return !!first && answer.exec(after)?.[1]===first[1]
  }
  return false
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
      !edit.editedBody || !harmless(prompt.body,target.body,edit.editedBody)) return
  return edit.editedBody
}
