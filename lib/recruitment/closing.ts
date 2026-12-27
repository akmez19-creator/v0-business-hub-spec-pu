import { isWorkRegionAcknowledgement, workRegionLanguage } from './work-regions'
import { isTermsAcknowledgement } from './terms'

// Display only. Never treat a polite ending as consent, or erase the history.
export function isRecruitmentThanks(body: string | null | undefined): boolean {
  const text = body?.trim().replace(/\s+/gu, ' ') ?? ''
  return /^(?:(?:ok(?:ay)?|d['’]accord)(?:[,.!]? )?)?(?:thanks|thank you|merci|mersi)(?: very much| beaucoup)?[.! ]*(?:🙏[🏻-🏿]?\uFE0F?)?$|^(?:ok(?:ay)?|d['’]accord)[.!]*$/iu.test(text)
}

// A short acknowledgement after a complete answer is a closing. Keep the
// exact text so even one extra request in the previous reply stays visible.
const completedReplies = new Set([
  'You’re welcome. Nothing has been booked. You can check here for the next interview when you’re ready.',
  'You’re welcome. You can message us here with any other questions about the rider role.',
  'You’re welcome. Feel free to check here if your availability changes.',
  'You’re welcome. No visit has been booked. You can check here for the next available interview.',
  'You’re welcome. No visit has been booked yet. If you’d like to attend, please ask here for the current invitation.',
  'Thanks for letting us know. No interview has been booked. You can message us here if you’d like to check future dates.',
  'Of course. Nothing has been booked. Message us here when you’re ready and we can check the available times.',
  'Avec plaisir. Vous pourrez nous réécrire ici lorsque vous serez prêt.',
])

// Only known receipts and confirmations end a turn. A form, an invitation
// awaiting consent or even one outstanding follow-up question stays visible.
export function endsRecruitmentExchange(answer: string | null | undefined): boolean {
  const text = answer?.trim()
  if (!text) return false
  // The optional work preference does not require a reply after booking.
  if (completedReplies.has(text) || workRegionLanguage(text) || isWorkRegionAcknowledgement(text)) return true
  if (text.includes('?')) return false
  return text === 'Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.' ||
    (!/[\r\n]/u.test(text) && isTermsAcknowledgement(text)) ||
    /^(?:Thanks, your rider interview is confirmed for |Merci, votre entretien de livreur est confirmé pour le |Mersi, ou interview pou travay livreur konfirme pou le |You’re welcome to attend your confirmed rider interview )/u.test(text)
}
