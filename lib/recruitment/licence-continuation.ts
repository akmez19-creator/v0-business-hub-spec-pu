import { applicationReceipt } from './application'
import type { Slot } from './contract'
import { applicantFacts, conversation } from './conversation'
import { licenceAnswer } from './licence-answer'
import { licenceFormFacts } from './licence-form'
import { intakeQuestions, jobQuestion } from './questions'
import { reviewStatus } from './review-status'
import type { Control, RecordRow, Turn } from './store'

// Only a verified answer to our own intake prompt can take this path.
// Use the same proof on first receipt and when a skipped turn is reconsidered.
export function licenceContinuation(a:RecordRow,history:Turn[],c:Control,diary:Slot[]) {
  const [last,prior,earlier]=history
  if (!last || !prior?.reply || prior.status!=='sent' || !prior.outbound_id ||
      !prior.sent_at || prior.sent_at<=prior.received || prior.sent_at>=last.received ||
      +last.received-+prior.sent_at>=86400000 || prior.team || last.verifiedIntakeQuote ||
      last.verifiedLicenceQuote || (last.reviewProof!=='registered' && last.reviewProof!=='direct')) return null
  const reply=licenceAnswer(prior.reply,last.body)
  if (!reply || reviewStatus(a,history,c)!=='eligible' || conversation(history).previous!==prior ||
      history.some(t=>t.acknowledged || t.reply && /\b(?:appointment|interview|entretien|booked)\b/i.test(t.reply) ||
        /\b(?:not valid|invalid|expired|suspended|provisional|learner|no licen[cs]e|no vehicle|no longer|cannot|unless|maybe|my friend)\b/i.test(t.body) ||
        t.team && (reply!=='form' || t!==earlier))) return null
  if (reply==='form' && (!earlier?.team?.form || !earlier.team.delivered || earlier.team.at>=prior.received ||
      earlier.team.at<=earlier.received || !licenceFormFacts(prior.body))) return null
  if (reply==='repeat' && (!earlier?.reply || earlier.status!=='sent' || !earlier.sent_at ||
      earlier.sent_at>=prior.received || !['full','part'].includes(licenceAnswer(earlier.reply,prior.body)??''))) return null
  const facts=applicantFacts(history)
  if (facts.licence!=='valid' || facts.vehicle==='none') return null
  const settings=c.settings
  let draft:string|null=null
  if (reply==='question') {
    draft=jobQuestion({text:'Full-time or part-time?',previous:prior.reply,facts,settings,diary,acknowledged:false})
  } else {
    const next=intakeQuestions(facts,'en')[0]
    if (next) draft='Thanks for confirming. '+next
    else if (facts.vehicle==='own' && facts.availability && facts.home && settings.location.trim()) {
      const slot=diary.filter(s=>s.autoInvite && !s.paused && s.end && Date.parse(s.start)>Date.now()+3600000 &&
        Date.parse(s.end)>Date.parse(s.start)).sort((x,y)=>Date.parse(x.start)-Date.parse(y.start))[0]
      if (slot) draft=applicationReceipt(facts.availability==='part','en',slot,settings.location)
    }
  }
  return draft && !history.some(t=>t.reply===draft) ? draft : null
}
