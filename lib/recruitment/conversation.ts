import { receiptForm } from './staff-receipts'
import { licenceFormFacts } from './licence-form'
import { formLicencePrompt, licenceAnswer } from './licence-answer'
import { isFollowUpTurn } from './channel-history'
import { listFacts } from './follow-up-replies'
import { classifyRecruitment } from './routing'
import type { Turn } from './store'
import { explanationLanguage, isProgressQuestion, receiptLanguage } from './application'
import { contextualFollowUp } from './followup'
import type { Lang } from './invitations'
import { intakeFacts, isFormQuestion } from './intake'
import { containsStaffFormField, staffFormFacts } from './staff-form'

// Keep the original team questions alongside applicant answers. A generic
// "yes" only has meaning inside its own uninterrupted recruitment exchange.
export function applicantFacts(turns: Turn[]) {
  const messages: {role:'team'|'applicant',text:string}[] = []
  for (const [i,t] of turns.entries()) {
    const blocked = t.restricted || t.resolved || t.reason || (t.status && t.status!=='sent' && t.status!=='sending') ||
      turns[0].received.getTime()-t.received.getTime()>=7*86400_000
    if (t.team?.form) {
      // Only an exact, uninterrupted staff form can supply a new intake
      // baseline. Never interpret raw form labels as free-text statements.
      const after = messages.reverse()
      const firstQuestion = after.findIndex(m=>m.role==='team')
      const count = firstQuestion<0 ? after.length : firstQuestion
      const verified = !blocked && t.team.delivered && i>0 && t.team.at>t.received && turns[i-1].received>t.team.at
      const source=after.slice(0,count).map(m=>m.text).join('\n')
      if (verified && count===1 && after[count]?.text===formLicencePrompt) {
        // Category and current validity are different facts. Never assume
        // either from an unrecognised form or an answer to a later prompt.
        const form=licenceFormFacts(source)
        const answer=after[count+1]
        if (form && answer?.role==='applicant' && licenceAnswer(formLicencePrompt,answer.text)==='form')
          return intakeFacts(after.slice(count+2),{...form,licence:'valid'})
        return form ?? intakeFacts([])
      }
      const seed = verified ? (count===1 && turns[i-1].staffReceipts ? receiptForm(source)?.facts : null)
        ?? staffFormFacts(source) ?? listFacts(source,true) : null
      return intakeFacts(after.slice(count),seed ?? undefined)
    }
    if (blocked || t.team) break
    if (t.status==='sent' && t.reply && t.outbound_id) messages.push({role:'team',text:t.reply})
    // Outside the staff form flow, never feed an unlabelled list through
    // free-text inference. Only use the fields verified for continuation.
    if (t.status==='sent' && t.reply && isFormQuestion(t.reply) &&
        (t.body.split('\n').length>=5 || containsStaffFormField(t.body)) &&
        !turns.slice(i+1).some(before=>before.team?.form)) {
      const seed=listFacts(t.body,false)
      return intakeFacts(messages.reverse(),seed??undefined)
    }
    if (!t.hasUpload && !isFollowUpTurn(t)) messages.push({role:'applicant',text:t.body})
  }
  return intakeFacts(messages.reverse())
}

// Only link separated questions when every intervening turn is an unanswered
// nudge about a confirmed receipt. sameExchange rechecks this entire sequence
// against the original channel before sending anything.
function progressExchange(turns: Turn[]) {
  const current = turns[0]
  if (!current?.acknowledged) return null
  for (const [i,t] of turns.entries()) {
    if (t.restricted || t.resolved || t.reason || current.received.getTime()-t.received.getTime() >= 86400_000) break
    if (t.status) {
      if (!i || t.status !== 'sent' || !t.outbound_id || !t.reply) break
      // A generic "already applied" answer can also follow an invitation.
      // Only follow it back to an actual receipt without an offer.
      const prior = turns[i+1]
      const followUp = receiptLanguage(t.reply) ?? (
        prior?.status === 'sent' && prior.outbound_id && !prior.resolved && !prior.reason && !prior.restricted &&
        receiptLanguage(prior.reply) ? explanationLanguage(t.reply) : undefined)
      if (followUp) return { pending:turns.slice(0,i).reverse(), previous:t, followUp }
      break
    }
    if (i >= 8 || !isProgressQuestion(t.body)) break
  }
  return null
}

// One applicant can send several bubbles before the minute watcher runs. Never
// cross a manual resolution, a delivery attempt, a protected turn or a long gap.
export function conversation(turns: Turn[]): {
  pending:Turn[], previous:Turn|null, followUp?:Lang, homeDraft?:string, alternateDate?:boolean
} {
  const teamIndex=turns.findIndex(t=>t.team)
  // A separate staff message breaks the preceding AI exchange, including
  // any invitation that came before it. Do not use that invitation for consent.
  if (teamIndex>0 && turns.slice(0,teamIndex).every(t=>!t.status && !t.resolved)) {
    const pending=turns.slice(0,teamIndex).reverse(), prior=turns[teamIndex]
    const fresh=!prior.team?.form && pending.length===1 && prior.team?.delivered &&
      classifyRecruitment({text:pending[0].body,recentJob:false})==='job'
    return {pending,previous:fresh?null:prior}
  }
  if (teamIndex>=0) turns=turns.slice(0,Math.max(1,teamIndex))
  const contextual=contextualFollowUp(turns)
  if (contextual) return contextual
  const progress = progressExchange(turns)
  if (progress) return progress
  const current = turns[0]
  // A person asking to move an existing visit can explain the conflict
  // over several lines. Never extend the interval for a booking decision.
  const afterConfirmation=current?.recentExchange && turns.find(t=>t.status==='sent')?.reply?.startsWith('Thanks, your rider interview is confirmed for ')
  let n = 1
  while (n < turns.length) {
    const t = turns[n]
    if (t.status || t.resolved || t.restricted || t.reason ||
        current.received.getTime() - t.received.getTime() > (afterConfirmation ? 180_000 : 60_000)) break
    n++
  }
  const prior = turns[n]
  const previous = prior?.status === 'sent' && prior.outbound_id && !prior.restricted &&
    current.received.getTime() - prior.received.getTime() < 7 * 86400_000 ? prior : null
  return { pending:turns.slice(0,n).reverse(), previous, followUp:undefined }
}

export function dialogueMessages(turns: Turn[]) {
  const { pending, previous } = conversation(turns)
  // The original form can contain contact information or other private
  // details even in a short response. Never give those turns to a provider.
  const boundary = turns.findIndex(t=>t.team)
  const visible = boundary<0 ? turns : turns.slice(0,boundary)
  const form = turns[boundary]?.team?.form
  const firstReply = form ? visible.map(t=>t.status).lastIndexOf('sent') : -1
  const labelled = (t:Turn)=>t.hasUpload || containsStaffFormField(t.body) ||
    t.reply?.startsWith('Thanks for sending your rider application details.') || t.body.split('\n').length>=5
  if (pending.length>visible.length || (form && firstReply<pending.length) || pending.some(t=>isFollowUpTurn(t) || labelled(t))) return []
  const context = []
  if (previous) {
    // No account identifiers, staff notes, sales messages or attachments.
    const recent = visible.slice(pending.length, Math.min(pending.length + 5,form ? firstReply+1 : visible.length))
    const end = recent.findIndex(t=>t.restricted || t.reason || t.resolved ||
      turns[0].received.getTime()-t.received.getTime()>7*86400_000)
    for (const t of recent.slice(0,end<0?recent.length:end).reverse()) {
      if (t===visible[firstReply] || labelled(t)) context.length = 0
      else if (!isFollowUpTurn(t)) context.push({role:'applicant' as const,text:t.body,pending:false})
      if (t.status==='sent' && t.outbound_id && t.reply) context.push({role:'team' as const,text:t.reply,pending:false})
    }
  }
  return [...context,...pending.map(t=>({role:'applicant' as const,text:t.body,pending:true}))]
}
