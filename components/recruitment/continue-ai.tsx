import { useId } from 'react'
import { Pause, Sparkles } from 'lucide-react'
import { MAURITIUS_TZ } from '@/lib/business-date'
import type { Applicant, Desk, Settings } from '@/lib/recruitment/contract'
import type { Save } from './applicants'
import s from './panel.module.css'

const reasons = {
  edit: ['Edited answer', 'WhatsApp shows an edit. AI couldn’t verify the corrected answer against the original message.'],
  removed: ['Deleted message', 'The sender removed a message. AI won’t act on the missing text.'],
  media: ['Photo or voice note', 'The original chat contains a photo or voice note. AI still needs enough context to reply.'],
  quoted: ['Reply to an earlier message', 'AI couldn’t confirm which earlier question the applicant answered.'],
  content: ['Content unavailable', 'AI couldn’t retrieve the message content. Check the original chat in Messenger or WhatsApp.'],
  reaction: ['Last event was a reaction', 'Earlier questions may still need a reply. A reaction cannot confirm an interview.'],
  receipt: ['Acknowledgement only', 'The chat shows an acknowledgement. AI couldn’t verify a follow-up.'],
  unverified: ['Unverified reply', 'AI couldn’t verify who sent the reply or whether it went through. Check the chat before replying again.'],
  response: ['Possible answer', 'Someone replied outside Recruitment. AI couldn’t confirm that the reply answered the applicant’s question.'],
  mixed: ['Possible customer issue', 'The chat may include a customer request. Check the original conversation before continuing recruitment.'],
  text: ['More context needed', 'AI verified the message text but couldn’t determine the next recruitment step.'],
  attachment: ['Original message needed', 'Recruitment could not verify this text or attachment. Check the original before replying.'],
  earlier: ['Earlier message unresolved', 'An earlier message or attachment still needs verification.'],
  outside: ['Outside activity', 'Someone replied outside Recruitment. Check the original chat to avoid a duplicate reply.'],
  scheduled: ['Booked follow-up', 'A message needs review after booking. The existing appointment stays in place.'],
  held: ['No verified reply', 'The review ended without a reply. The applicant is still visible.'],
  delivery: ['Check delivery', 'A send failed or delivery is uncertain. Check the original chat before retrying.'],
  channel: ['Check original chat', 'An attachment or activity outside Recruitment needs checking in Messenger or WhatsApp.'],
  paused: ['AI paused', 'Automatic recruitment replies are off.'],
  closed: ['Closed for AI review', 'The reply window, message date or application stage prevents an automatic reply.'],
  protected: ['Protected chat', 'AI paused for a takeover, opt-out, customer issue or a restriction in the application history.'],
  unclear: ['Unclear enquiry', 'There is too little context to confirm this is a recruitment request.'],
  unavailable: ['Status unavailable', 'Refresh to check whether AI review is available.'],
} as const
type Blocked = keyof typeof reasons
const limit = 500

export const needsAttention = (a: Applicant) => Boolean(a.reason || a.draft || a.canReply)
export function replyGroup(a: Applicant) {
  if (a.replyState === 'sending') return 'queued'
  if (a.replyState) return a.replyState
  // Older responses have no replyState. Keep their drafts and warnings visible.
  if (needsAttention(a) || a.sendStatus === 'failed' || a.sendStatus === 'unknown') return 'review'
  return a.sendStatus === 'sending' ? 'queued' : 'other'
}

// The server decides eligibility. Neither a draft nor the ability to reply
// manually is permission for the AI to continue a conversation.
function status(a: Applicant, mode: Settings['mode']): Blocked | 'eligible' | null {
  if (replyGroup(a) !== 'review') return null
  if (a.sendStatus === 'failed' || a.sendStatus === 'unknown' || a.sendStatus === 'sending') return 'delivery'
  if (!a.replyState || !a.aiReview) return 'unavailable'
  if (a.aiReview==='closed' && a.stage==='scheduled' && a.slotId && !a.reason?.startsWith('Reply window closed')) return 'scheduled'
  if (a.aiReview==='channel' || a.aiReview==='unclear') {
    if (a.sourceCheck && a.sourceCheck !== 'text') {
      if (a.sourceCheck === 'unavailable') return 'content'
      if (a.sourceCheck === 'activity') return 'outside'
      // An older tab may receive a newer source code. Keep the generic block.
      if (Object.hasOwn(reasons, a.sourceCheck)) return a.sourceCheck
    }
    if (a.reason?.startsWith('Automatic review ended') || a.reason?.startsWith('No reply sent.')) return 'held'
    if (a.reason?.startsWith('A reply outside Recruitment')) return 'outside'
    if (a.reason?.startsWith('Review earlier recruitment')) return 'earlier'
    if (a.sourceCheck === 'text') return 'text'
    if (a.reason?.startsWith('Check the original message and any attachments')) return 'attachment'
  }
  if (a.aiReview !== 'eligible') return a.aiReview
  if (mode !== 'automatic') return 'paused'
  if (a.owner || a.mine || a.channel === 'manual') return 'protected'
  return 'eligible'
}

export const attentionLabels = {
  eligible: 'AI can continue',
  outside: 'Activity outside Recruitment',
  history: 'Message or attachment to verify',
  context: 'More context needed',
  reaction: 'Reactions',
  delivery: 'Failed or uncertain sends',
  protected: 'Protected or mixed chats',
  closed: 'Reply window or stage',
  scheduled: 'After booking',
  paused: 'AI paused',
  unavailable: 'Status unavailable',
} as const
export type AttentionGroup = keyof typeof attentionLabels
export type AttentionFilter = { attention?: AttentionGroup, onAttention?: (group?: AttentionGroup) => void }

// Use the same primary reason for the count, list filter and applicant detail.
// For instance a failed send takes precedence over a reaction in the thread.
function groupOf(reason: Blocked | 'eligible'): AttentionGroup {
  switch (reason) {
    case 'response': case 'receipt': case 'unverified': return 'outside'
    case 'edit': case 'removed': case 'media': case 'quoted': case 'earlier':
    case 'attachment': case 'content': case 'channel': return 'history'
    case 'text': case 'held': case 'unclear': return 'context'
    case 'mixed': return 'protected'
    default: return reason
  }
}

export function attentionGroup(a: Applicant, mode: Settings['mode']) {
  const reason = status(a, mode)
  return reason ? groupOf(reason) : null
}

export function reviewLabel(a: Applicant, mode: Settings['mode']) {
  const reason = status(a, mode)
  return reason === 'eligible' ? 'AI eligible' : reason ? reasons[reason][0] : null
}

export function reviewSummary(applicants: Applicant[], mode: Settings['mode']) {
  const counts = new Map<Blocked, number>()
  const breakdown: Partial<Record<AttentionGroup, number>> = {}
  const ids: string[] = []
  for (const applicant of applicants) {
    const reason = status(applicant, mode)
    if (!reason) continue
    const group = groupOf(reason)
    breakdown[group] = (breakdown[group] ?? 0) + 1
    if (reason === 'eligible') ids.push(applicant.id)
    else counts.set(reason, (counts.get(reason) ?? 0) + 1)
  }
  const blocked = Array.from(counts.values()).reduce((a, b) => a + b, 0)
  return { counts, blocked, breakdown, total: ids.length, ids: ids.slice(0, limit) }
}

export function continuationNotice(result: Desk['continued']) {
  return result
    ? 'AI review · ' + result.queued + ' queued · ' + result.skipped + ' skipped. Refresh to check progress. Queued chats may still need attention.'
    : 'Queue result unavailable. Refresh and check the chats before trying again.'
}

// Refresh is deliberate. A staff member editing a reply or application can
// cancel a refresh before replacing the form with a newer server copy.
export function hasDraft(root: HTMLFieldSetElement | null) {
  if (!root) return false
  for (const el of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('form textarea, form input')) {
    if (el.type === 'checkbox' && 'checked' in el) {
      if (el.checked !== el.defaultChecked) return true
    } else if (el.value !== el.defaultValue) return true
  }
  return false
}

function scope(count: number) {
  return count + ' eligible ' + (count === 1 ? 'chat' : 'chats') + ' across all filters'
}

export function askToContinue(ids: string[], save: Save, name?: string, editing = false) {
  if (!ids.length || ids.length > limit) return
  const who = name || scope(ids.length)
  const impact = 'Recruitment AI will recheck the latest messages. It may send real replies and book an interview after explicit acceptance. Some chats may be skipped.'
  const warning = editing ? '\n\nYour unsaved edits will not be sent and may be lost.' : ''
  if (window.confirm('Continue with AI for ' + who + '?\n\n' + impact + warning)) return save({ type: 'continueAI', ids })
}

const scanTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: MAURITIUS_TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
})

function ReviewProgress({ review, eligible, blocked }: {
  review: NonNullable<Desk['background']>, eligible: number, blocked: number,
}) {
  const scanned = Date.parse(review.lastScan)
  return <div aria-live="polite" aria-atomic="true">
    <dl className={s.reviewTotals} aria-label="AI review across all filters">
      <div><dt>Eligible</dt><dd>{eligible}</dd></div>
      <div><dt>Queued for review</dt><dd>{review.queued}</dd></div>
      <div><dt>Blocked</dt><dd>{blocked}</dd></div>
    </dl>
    <small>
      {Number.isFinite(scanned)
        ? <>Last scan <time dateTime={review.lastScan}>{scanTime.format(scanned)}</time> · Mauritius</>
        : 'Last scan unavailable'}
      {' · All filters · Lists update every minute while open. Use Refresh to check now.'}
    </small>
    {review.checked > 0 && <small>
      AI review sent no reply in {review.checked} {review.checked === 1 ? 'chat' : 'chats'}.
    </small>}
  </div>
}

export function PauseRecruitmentAI({ desk, save }: { desk: Desk, save: Save }) {
  if (desk.role !== 'admin' || desk.settings.mode === 'paused') return null
  return <button type="button" onClick={() => void save({ type: 'pause' })}><Pause size={16} /> Pause recruitment AI</button>
}

export function ContinueAI({ desk, person, save, attention, onAttention }: AttentionFilter & { desk: Desk, person?: Applicant, save: Save }) {
  const description = useId()
  const admin = desk.role === 'admin'
  const { counts, blocked, breakdown, total, ids } = reviewSummary(person ? [person] : desk.applicants, desk.settings.mode)
  const count = ids.length
  const background = person ? undefined : desk.background
  const automatic = background?.enabled && desk.settings.mode === 'automatic'
  if (person && !total && !blocked) return null
  const singleBlock = person ? counts.keys().next().value : undefined
  const label = background ? 'Automatic review · ' + (automatic ? 'On' : 'Off')
    : singleBlock ? reasons[singleBlock][0] : person ? 'AI review available' : total + ' eligible for AI review'
  return <section className={s.continueAI} aria-label="Continue recruitment conversations">
    <div className={s.spread}>
      <div className={s.grow}>
        <h3>{label}</h3>
        <small id={description}>
          {background ? automatic
            ? 'Every minute, AI checks eligible chats after two minutes without a new message. It checks the original Messenger or WhatsApp conversation before replying.'
            : 'Automatic review is off. Check the current recruitment settings.'
            : singleBlock ? reasons[singleBlock][1]
            : count ? (person ? '' : 'Across all filters. ') + 'AI checks the latest messages and may send a reply.'
            : blocked ? 'Review the reasons below before following up.' : 'No applications need AI review right now.'}
        </small>
      </div>
      {admin && !singleBlock && <button type="button" disabled={!count} className={s.primary} aria-describedby={description}
        aria-label={(background ? 'Continue now with AI for ' : 'Continue with AI for ') + (person?.name || scope(count))}
        onClick={e => void askToContinue(ids, save, person?.name, hasDraft(e.currentTarget.closest('fieldset')))}>
        <Sparkles size={16} aria-hidden />{background ? 'Continue now' : 'Continue with AI'}{!person && <span className={s.actionCount}>{count}</span>}
      </button>}
    </div>
    {background && <ReviewProgress review={background} eligible={total} blocked={blocked} />}
    {!person && (total + blocked > 0 || attention) && <div className={s.attention}>
      <h3>Needs attention · {total + blocked}</h3>
      <small>Each chat appears once. Queued chats are separate.{blocked > 0 && ' Some blocked chats may already have a reply.'}</small>
      <div className={s.attentionGroups} role="group" aria-label="Filter by reason for attention">
        {(Object.keys(attentionLabels) as AttentionGroup[]).map(group => {
          const n = breakdown[group] ?? 0
          if (!n && attention !== group) return null
          const label = <>{attentionLabels[group]} <strong>{n}</strong></>
          return onAttention
            ? <button type="button" key={group} aria-pressed={attention === group} data-ready={group === 'eligible'}
                onClick={() => onAttention(attention === group ? undefined : group)}>{label}</button>
            : <span key={group}>{label}</span>
        })}
      </div>
    </div>}
    {admin && total > count && <small>First {count} of {total} eligible chats. Refresh after this batch to continue with the rest.</small>}
    {!person && blocked > 0 && <details>
      <summary>{background ? 'Why chats are blocked' : blocked + (blocked === 1 ? ' chat needs' : ' chats need') + ' a separate check'}
      </summary>
      <dl className={s.reviewReasons}>{Array.from(counts, ([key, n]) => <div key={key}>
        <dt>{reasons[key][0]} <strong>{n}</strong></dt><dd>{reasons[key][1]}</dd>
      </div>)}</dl>
    </details>}
  </section>
}
