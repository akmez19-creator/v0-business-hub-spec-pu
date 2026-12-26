import type { Turn } from './store'
import { explanationLanguage, isProgressQuestion, receiptLanguage } from './application'
import { contextualFollowUp } from './followup'
import type { Lang } from './invitations'
import { intakeFacts } from './intake'

// Keep the original team questions alongside applicant answers. A generic
// "yes" only has meaning inside its own uninterrupted recruitment exchange.
export function applicantFacts(turns: Turn[]) {
  const messages: {role:'team'|'applicant',text:string}[] = []
  for (const t of turns) {
    if (t.restricted || t.resolved || t.reason || (t.status && t.status!=='sent' && t.status!=='sending') ||
        turns[0].received.getTime()-t.received.getTime()>=7*86400_000) break
    if (t.status==='sent' && t.reply && t.outbound_id) messages.push({role:'team',text:t.reply})
    messages.push({role:'applicant',text:t.body})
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
  const contextual=contextualFollowUp(turns)
  if (contextual) return contextual
  const progress = progressExchange(turns)
  if (progress) return progress
  const current = turns[0]
  let n = 1
  while (n < turns.length) {
    const t = turns[n]
    if (t.status || t.resolved || t.restricted || t.reason ||
        current.received.getTime() - t.received.getTime() > 60_000) break
    n++
  }
  const prior = turns[n]
  const previous = prior?.status === 'sent' && prior.outbound_id && !prior.restricted &&
    current.received.getTime() - prior.received.getTime() < 7 * 86400_000 ? prior : null
  return { pending:turns.slice(0,n).reverse(), previous, followUp:undefined }
}

export function dialogueMessages(turns: Turn[]) {
  const { pending, previous } = conversation(turns)
  const context = []
  if (previous) {
    // No account identifiers, staff notes, sales messages or attachments.
    const recent = turns.slice(pending.length, pending.length + 5)
    const end = recent.findIndex(t=>t.restricted || t.reason || t.resolved ||
      turns[0].received.getTime()-t.received.getTime()>7*86400_000)
    for (const t of recent.slice(0,end<0?recent.length:end).reverse()) {
      context.push({role:'applicant' as const,text:t.body,pending:false})
      if (t.status==='sent' && t.outbound_id && t.reply) context.push({role:'team' as const,text:t.reply,pending:false})
    }
  }
  return [...context,...pending.map(t=>({role:'applicant' as const,text:t.body,pending:true}))]
}
