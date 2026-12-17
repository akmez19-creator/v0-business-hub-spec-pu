import { todayInMauritius } from './business-date'

export const CMS_WINDOW_MS = 48 * 60 * 60 * 1000

export function cmsWindow(at = new Date()) {
  const today = todayInMauritius(at)
  const midnight = new Date(today + 'T00:00:00+04:00').toISOString()
  return {
    today, midnight, now: at.toISOString(),
    cutoff: new Date(at.getTime() - CMS_WINDOW_MS).toISOString(),
    nextMidnight: Date.parse(midnight) + 24 * 60 * 60 * 1000,
  }
}

type CmsCase = {
  id: string
  delivery_date: string
  delivery_notes?: string | null
  status_updated_at?: string | null
  created_at?: string | null
  rescheduled_to?: string | null
  reschedule_requested_to?: string | null
  reschedule_at?: string | null
  reschedule_validated_at?: string | null
  reschedule_declined_at?: string | null
}

function time(value?: string | null) {
  const ms = value ? Date.parse(value) : NaN
  return Number.isFinite(ms) ? ms : -Infinity
}

// A new failed attempt supersedes the approval for the previous attempt.
// A fresh rider proposal still needs a decision even if an older stamp remains.
export function cmsStage(d: CmsCase) {
  const isReviewed = !!d.delivery_notes?.startsWith('[REVIEWED]')
  const proposal = d.reschedule_requested_to
  const moved = d.rescheduled_to && d.rescheduled_to !== d.delivery_date ? d.rescheduled_to : null
  const validation = time(d.reschedule_validated_at)
  const failedAt = time(d.status_updated_at)
  const oldApproval = moved && validation !== -Infinity && validation < failedAt &&
    todayInMauritius(new Date(failedAt)) >= moved
  if (proposal) return { kind: 'validate' as const, postponedTo: proposal, isProposal: true, isReviewed }
  if (moved && !oldApproval) {
    return { kind: d.reschedule_validated_at ? 'scheduled' as const : 'validate' as const,
      postponedTo: moved, isProposal: false, isReviewed }
  }
  return { kind: isReviewed ? 'reviewed' as const : 'pending' as const,
    postponedTo: null, isProposal: false, isReviewed }
}

export function cmsWork<T extends CmsCase>(rows: T[], reviewedAt: Map<string, string>, window: ReturnType<typeof cmsWindow>, history = false) {
  const cutoff = Date.parse(window.cutoff)
  const midnight = Date.parse(window.midnight)
  const now = Date.parse(window.now)
  return rows.map(d => {
    const stage = cmsStage(d)
    const treated = stage.kind === 'reviewed' || stage.kind === 'scheduled'
    // An unrelated edit (updated_at) must never reset the 48-hour clock.
    const at = stage.kind === 'reviewed' ? time(reviewedAt.get(d.id))
      : stage.kind === 'scheduled' ? Math.max(time(d.reschedule_validated_at), stage.isReviewed ? time(reviewedAt.get(d.id)) : -Infinity)
      : Math.max(time(d.status_updated_at ?? d.created_at), time(d.reschedule_at), time(d.reschedule_declined_at))
    return { d: { ...d, cmsActivityAt: Number.isFinite(at) ? at : undefined }, stage, at, treated }
  }).filter(row => history || (row.at <= now && row.at >= (row.treated ? midnight : cutoff)))
    .sort((a, b) => b.at - a.at)
}
