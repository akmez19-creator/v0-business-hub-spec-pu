import type { EditEvent } from './channel-edit'
import { certificateGuidance } from './invitations'
import { attachmentHold, PRIVATE_REVIEW } from './pending'
import { privateHistory, type PrivateEvent } from './private-history'
import type { Turn } from './store'

const previous=/^I understand you need time to apply for your Certificate of Character\. I haven’t booked you for (?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\. You can check back here for another interview date when you’re ready\.$/
const correction='Or need the morality only then?'
const answer='You don’t need to wait for a certificate or an application receipt. '+certificateGuidance.en+' Please don’t send documents in chat.'

function matches(turns:readonly Turn[]) {
  const [latest,original,receipt,prior]=turns
  return prior?.status==='sent' && previous.test(prior.reply??'') &&
    latest.body==='[Attachment]' && original.body==='Or need the morality only thenV' &&
    /^okay thanks[ \r\n]+once i get the receipt of the morality application is it okay\?\?$/i.test(receipt.body.trim()) &&
    turns.slice(0,3).every(t=>t.status===null && !t.claimed && !t.sent_at && !t.outbound_id && !t.reply) &&
    // privateHistory verifies the exact delivered questionnaire, its
    // original request, and every intervening native event back to it.
    turns.every((t,i)=>(!t.team || (i>3 && t.team.form && t.team.delivered)) &&
      !t.restricted && !t.resolved && !t.unsafeHistory && t.reviewProof!=='failed' && t.reply!==answer)
}

// The channel query only sets editTarget for a complete native WhatsApp
// edit. Validate the original exchange unchanged, including both questions
// and the tracked reply, before accepting this single punctuation edit.
export function verifiedCertificateEdit(
  turns:readonly Turn[],events:readonly (EditEvent & PrivateEvent)[],tail:number,
):string|undefined {
  const latest=turns[0], edit=events[tail], target=events[tail-1]
  if (!matches(turns) || turns.length>12 || !edit?.app || !target || events[tail+1]?.app===edit.app ||
      (latest.reason!==attachmentHold && latest.reason!==PRIVATE_REVIEW) ||
      (latest.storedReason && latest.storedReason!==latest.reason) ||
      ('channel' in latest && latest.channel!=='whatsapp') ||
      ('applicant_id' in latest && latest.applicant_id!==edit.app) ||
      edit.channel!=='whatsapp' || !edit.available || !edit.unowned || edit.direction!=='in' ||
      edit.originalType!=='edit' || !edit.intact || edit.failed || edit.delivered || edit.externalProof ||
      edit.verifiedMedia || edit.verifiedMessengerQuote || edit.quote || edit.quoteSender ||
      edit.recoveredText || edit.reviewable || edit.nativeText || edit.original || edit.registered || edit.plainExchange ||
      (edit.body!==null && edit.body!=='') || edit.editedBody!==correction ||
      !edit.id?.trim() || /^(local-|followup:)/.test(edit.id) || edit.id!==latest.inbound_id ||
      turns.slice(1).some(t=>t.inbound_id===edit.id || t.outbound_id===edit.id || t.team?.id===edit.id) ||
      target.app!==edit.app || target.channel!==edit.channel || !target.available ||
      target.originalType!=='text' || !target.original || !target.plainExchange || target.id!==edit.editTarget ||
      !(+edit.created_at===+latest.received && +edit.created_at<=Date.now() && target.created_at<edit.created_at &&
        +edit.created_at-+target.created_at<=15*60_000)) return
  if (privateHistory(turns.slice(1),events.slice(0,tail),tail-1,undefined)) return correction
}

// A clarification only. No corrected message is treated as applicant data,
// consent to attend or a reason to change the calendar.
export function certificateEditReply(turns:readonly Turn[]):string|null {
  return matches(turns) && turns[0].privateProof==='text' && turns[0].correctedAnswer===correction ? answer : null
}
