import { classifyRecruitment, isRecruitmentAdName } from './routing'
import { recruitmentSignal, freshJobClue } from './lookup'
import { explicitRiderEnquiry, jobInterestClue } from './rider-intent'
import { liveCandidate } from './live-opening'
import { topicCandidate } from './topic-candidate'

type Message = {
  text?: string | null, fromBusiness?: boolean, direction?: 'in' | 'out', from?: string,
  createdAt?: string | null, at?: number | string
}

const time = (m: Message) => typeof m.at === 'number' ? m.at : Date.parse(m.createdAt ?? m.at ?? '')
// Match the recruitment intake window. Older history alone is not an active application.
const gap = (previous: Message, current: Message) => time(current) - time(previous) > 7 * 86_400_000

export function previousReplyId(messages: readonly (Message & { id: string })[]) {
  const previous = messages.at(-2)
  if (!previous || !(previous.fromBusiness || previous.direction === 'out') || gap(previous, messages.at(-1)!)) return null
  return previous.id
}

/**
 * A thread can contain both topics. Keep prior purchase evidence, drop the job
 * exchange (especially phone/address replies), and let an explicit purchase
 * or order enquiry reopen sales. Never infer a purchase from an interview RSVP.
 * Input is oldest first, as in the existing draft and follow-up pipelines.
 */
export function salesView<T extends Message>(messages: readonly T[]) {
  let held = false
  const sales: T[] = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (held && gap(messages[i - 1], m)) held = false
    const out = m.fromBusiness || m.direction === 'out' || m.from === 'business' || m.from === 'agent' || m.from === 'out'
    if (!(out && held)) {
      const text = typeof m.text === 'string' ? m.text : ''
      // A deployment cannot turn an application back into a sale. This
      // only protects the Sales context. Recruitment still verifies dates,
      // eligibility and channel evidence independently before any send.
      held = classifyRecruitment({ text, recentJob: held }) !== 'other' ||
        (!out && (topicCandidate(text) || explicitRiderEnquiry(text)))
    }
    if (!held) sales.push(m)
  }
  return { held, messages: sales }
}

/** Exact-turn fallback covers "Interested" from the job ad and replies to a
 * staff takeover without putting a permanent recruitment flag on the person. */
export async function jobReply(input: Parameters<typeof recruitmentSignal>[0] & {
  text: string | null, adName?: string | null, campaignName?: string | null
}) {
  // Explicit applications and mixed requests do not depend on an ad lookup or
  // the next recruitment scan. Only ambiguous short replies need that context.
  const text = input.text ?? ''
  if ((input.channel==='whatsapp' || input.channel==='messenger') && (jobInterestClue(text) || liveCandidate(text))) {
    if (explicitRiderEnquiry(text)) return true
    if (!input.adId && !input.adName && !input.campaignName && !input.outboundId &&
        await freshJobClue(input)) return true
  }
  if (classifyRecruitment({ text, recentJob: false }) !== 'other' || topicCandidate(text)) return true
  if (classifyRecruitment({ text, recentJob: true }) === 'other') return false
  return isRecruitmentAdName(input.adName) || isRecruitmentAdName(input.campaignName) || recruitmentSignal(input)
}
