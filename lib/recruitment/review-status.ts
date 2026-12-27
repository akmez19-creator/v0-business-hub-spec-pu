import { protectedInput, priorStop } from './protected-input'
import { isRecruitmentThanks } from './closing'
import { conversation } from './conversation'
import { maxWait, RECHECK, RECHECK_QUOTE, attachmentHold, CHECKED } from './pending'
import { classifyRecruitment, isRecruitmentApplyPrompt } from './routing'
import { topicCandidate } from './topic-candidate'
import type { Applicant } from './contract'
import type { Control, RecordRow, Turn } from './store'

// Run on every dashboard read, then again on submission and in the sender.
// No transcript, channel identifier, proposed reply or AI flag from the browser
// participates in this decision.
export function reviewStatus(a:RecordRow,turns:Turn[],c:Control,worker=false,context:'intake'|'exchange'|'weekday'='intake'):NonNullable<Applicant['aiReview']> {
  const t=turns[0]
  if (!t) return 'unclear'
  if (t.reviewProof==='failed' || turns.some(x=>x.status && x.status!=='sent' ||
      !x.status && (x.claimed || x.outbound_id || x.sent_at) || x.status==='sent' && (!x.outbound_id || !x.sent_at || !x.reply))) return 'delivery'
  if (a.owner_id || a.owner_name || a.details || !a.contact || a.channel==='manual' || t.unsafeHistory ||
      turns.some(x=>x.restricted || x.resolved)) return 'protected'
  if (c.settings.mode!=='automatic' || !c.settings.collect || c.settings.intake!=='open') return 'paused'
  const age=Date.now()-t.received.getTime()
  const scheduled=context==='exchange' && a.stage==='scheduled' && !!a.slot_id
  if ((!scheduled && (a.stage!=='new'||a.slot_id)) || t.received<=c.mode_since || age<0 || age>=maxWait) return 'closed'
  const verified=context==='exchange' ? t.recentExchange : t.reviewProof
  if (t.team || t.status || t.reply || !verified || turns.some(x=>x.team && (!x.team.form || !x.team.delivered))) return 'channel'
  if (t.reason===CHECKED) return 'unclear'
  const quoted=!!t.verifiedIntakeQuote
  if (worker ? t.reason!==(quoted ? RECHECK_QUOTE : RECHECK)
    : !!t.reason && !(quoted && t.reason===attachmentHold)) return 'channel'
  if (!worker && !quoted && t.storedReason===attachmentHold) return 'channel'
  if (turns.slice(1).some(x=>x.reason)) return 'channel'
  const clean=t.reason?[{...t,reason:null},...turns.slice(1)]:turns
  if (context==='weekday' && !t.weekdayPair) return 'channel'
  const {pending,previous}=context==='weekday' ? {pending:[clean[1],clean[0]],previous:clean[2]} : conversation(clean)
  if (context==='exchange' && (!previous || previous.team || pending.length>5)) return 'channel'
  if (!pending.length || pending.length>8 || pending.some(x=>x.received<=c.mode_since || x.status || x.team || x.reply)) return 'unclear'
  if (pending.some(x=>protectedInput(x.body)) ||
      turns.slice(pending.length).some(x=>priorStop(x.body))) return 'protected'
  if (pending.length===1 && isRecruitmentThanks(t.body)) return 'unclear'
  if (pending.some(x=>isRecruitmentApplyPrompt(x.body) && (x!==clean.at(-1) || t.reviewProof!=='registered'))) return 'unclear'
  if (previous) {
    const sent=previous.team?.at??previous.sent_at
    if (!sent || sent<=previous.received || sent>=pending[0].received ||
        +t.received-+previous.received>=7*86400_000) return 'channel'
  } else if (pending.length!==turns.length || (t.reviewProof!=='registered' &&
      !topicCandidate(pending[0].body) && classifyRecruitment({text:pending[0].body,recentJob:false})!=='job')) return 'unclear'
  return 'eligible'
}
