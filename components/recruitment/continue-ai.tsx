import { useId } from 'react'
import { Pause, Sparkles } from 'lucide-react'
import { MAURITIUS_TZ } from '@/lib/business-date'
import type { Applicant, Desk } from '@/lib/recruitment/contract'
import type { Save } from './applicants'
import s from './panel.module.css'

import { reasons, limit, reviewSummary, attentionLabels, type AttentionFilter, type AttentionGroup } from '@/lib/mega-ai/applicant-reasons'
export { needsAttention, replyGroup, attentionLabels, attentionGroup, reviewLabel, reviewSummary,
  type AttentionGroup, type AttentionFilter } from '@/lib/mega-ai/applicant-reasons'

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
