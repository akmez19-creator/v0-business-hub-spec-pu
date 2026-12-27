import { intakeConfirmation } from './intake'
import { licenceAndWork } from './licence-answer'
import type { Turn } from './store'
import { zoneForLocality } from '../ads-region-zones'

const opening='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const hours='Thanks for asking about the delivery job. Shift times haven’t been confirmed. What hours would work for you, and which town or village do you live in?'
const greeting='Hello! Can I get more info on this?'

// Only after the private sender has checked the original exchange. Preferences
// are not a shift assignment, a work pattern or consent to an interview.
export function availabilityReply(turns:Turn[],count:number):string|null {
  const prior=turns[count]
  if (turns[0]?.privateProof!=='text' || prior?.status!=='sent' ||
      turns.some(t=>t.team || t.acknowledged || t.resolved || t.restricted)) return null
  if (count===1 && turns.length===2 && prior.reply===opening && prior.body===greeting &&
      /^yes[ ,]+[il] +am +living +in /i.test(turns[0].body.trim())) {
    const answer=intakeConfirmation(opening,turns[0].body)
    return answer?.vehicle==='own' && answer.home ? licenceAndWork : null
  }
  if (count!==3 || prior.reply!==hours || prior.body!=='What are your shifts?' ||
      turns.length!==5 || turns[4].body!==greeting || turns[4].status) return null
  const place=/^i live in ([a-z '-]{2,50})[.!]?$/i.exec(turns[2].body.trim())?.[1]
  if (!place || !zoneForLocality(place) || /^(?:fuel|modern)$/i.test(place) ||
      !/^(?:i )?am available from (?:0?[1-9]|1[0-2])[.:][0-5]\d ?pm to 12[.:]00 ?am[.!]?$/i.test(turns[1].body.trim()) ||
      !/^every ?day[.!]?$/i.test(turns[0].body.trim())) return null
  return 'Thanks for sharing your availability. I can’t promise evening shifts. Do you have your own vehicle?'
}
