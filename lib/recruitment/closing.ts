import { isWorkRegionAcknowledgement, workRegionLanguage } from './work-regions'
import { isTermsAcknowledgement } from './terms'

// Display only. Never treat a polite ending as consent, or erase the history.
export function isRecruitmentThanks(body: string | null | undefined): boolean {
  const text = body?.trim().replace(/\s+/gu, ' ') ?? ''
  return /^(?:(?:ok(?:ay)?|d['’]accord)(?:[,.!]? )?)?(?:thanks|thank you|merci|mersi)(?: very much| beaucoup)?[.! ]*(?:🙏[🏻-🏿]?\uFE0F?)?$|^(?:ok(?:ay)?|d['’]accord)[.!]*$/iu.test(text)
}

// Only known receipts and confirmations end a turn. A form, an invitation
// awaiting consent or even one outstanding follow-up question stays visible.
export function endsRecruitmentExchange(answer: string | null | undefined): boolean {
  const text = answer?.trim()
  if (!text) return false
  // The optional work preference does not require a reply after booking.
  if (workRegionLanguage(text) || isWorkRegionAcknowledgement(text)) return true
  if (text.includes('?')) return false
  return text === 'Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.' ||
    (!/[\r\n]/u.test(text) && isTermsAcknowledgement(text)) ||
    /^(?:Thanks, your rider interview is confirmed for |Merci, votre entretien de livreur est confirmé pour le |Mersi, ou interview pou travay livreur konfirme pou le |You’re welcome to attend your confirmed rider interview )/u.test(text)
}
