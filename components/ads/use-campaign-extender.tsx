'use client'

import { useRef, useState, type ReactNode } from 'react'
import { ExtendDialog, type ExtendTarget } from '@/components/ads/extend-dialog'
import { planExtension } from '@/lib/ads/extension-plan'

/**
 * Extending campaigns, shared by the TV wall and the Ads dashboard so both do
 * exactly the same thing: one dialog (tick several campaigns, days or calendar,
 * add budget or keep it), one campaign at a time on Facebook, and safe retries.
 *
 * Safety (1 Dec): each campaign is sent the TARGET end date the dialog showed.
 * The server writes nothing when the campaign already ends on/after it, so a
 * retry after a lost answer can never add the days - or the budget - twice.
 */

// `paused`: Facebook is refusing edits on the whole ad account for minutes
// (4 Dec, MBM): retrying in seconds only spins the dialog, so stop and say when.
type ExtendFailure = { error: string; budgetRaised: boolean; rateLimited: boolean; lost: boolean; paused: boolean }

export type ExtendResult = { note: string; newStopTime: string | null }

export function useCampaignExtender({
  candidates,
  onExtended,
  onUncertain,
  blocked: unavailable = false,
  snapshotAt,
  tablet = false,
}: {
  /** Use the touch layout on Sales TV 2.0 only. */
  tablet?: boolean
  /** Stop new confirmations if the displayed ad information has gone stale. */
  blocked?: boolean
  /** A paused campaign can be pinned in the dialog even after a refresh replaces the source list. */
  snapshotAt?: number
  /** Lock this campaign pending fresh data after a partial or unconfirmed write. */
  onUncertain?: (campaignId: string) => void
  /** Every campaign that can be extended (running, lifetime budget, end date). */
  candidates: ExtendTarget[]
  /** Called once per campaign Facebook confirmed. */
  onExtended?: (id: string, result: ExtendResult) => void
}) {
  const [openWith, setOpenWith] = useState<string[] | null>(null)
  const openedAt = useRef<number | undefined>(undefined)
  const blocked = unavailable || (tablet && openWith !== null && openedAt.current !== snapshotAt)
  // A campaign opened from its own row that is not in `candidates` (paused).
  const [extra, setExtra] = useState<ExtendTarget[]>([])
  const pool = [...new Map([...extra, ...candidates].map((c) => [c.id, c])).values()]
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const running = useRef(false)

  const request = async (c: ExtendTarget, extraDays: number, targetEnd: string, dateOnly: boolean, keepBudget: boolean): Promise<ExtendFailure | null> => {
    try {
      const res = await fetch('/api/facebook-ads/budget', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ campaignId: c.id, extendDays: extraDays, targetEnd, dateOnly, keepBudget }),
        signal: AbortSignal.timeout(75_000),
      })
      const json = await res.json().catch(() => null)
      if (!json) return { error: `Facebook took too long to answer (HTTP ${res.status})`, budgetRaised: false, rateLimited: false, lost: true, paused: false }
      if (!res.ok || !json.success) {
        // A gateway error or a timed-out Meta write may arrive as JSON. Even
        // budgetRaised:false cannot prove that a timed-out write was rejected.
        const noWrite = json.budgetRaised === false && /nothing was changed/i.test(json.error)
        const timeout = res.status === 408 || res.status === 504 ||
          /no connection|did not answer|timed? ?out|unknown outcome/i.test(json.error)
        const lost = tablet && !noWrite && (timeout || (res.ok && json.success !== false) ||
          (json.budgetRaised === undefined && (res.status >= 500 || json.rateLimited === true)))
        return { error: json.error || 'Facebook rejected the budget change', budgetRaised: json.budgetRaised === true || dateOnly, rateLimited: json.rateLimited === true, lost, paused: json.paused === true }
      }
      if (tablet && (json.success !== true || json.campaignId !== c.id || !Number.isFinite(Date.parse(json.newStopTime)) ||
        Date.parse(json.newStopTime) < Date.parse(targetEnd) - 60_000)) {
        return { error: 'Meta did not confirm the requested end date.', budgetRaised: false, rateLimited: false, lost: true, paused: false }
      }
      const ends = json.newStopTime ? new Date(json.newStopTime).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: tablet ? 'Indian/Mauritius' : undefined }) : null
      const note = json.alreadyExtended
          ? `Already extended${ends ? ` \u00b7 ends ${ends}` : ''}`
          : `+${json.extendDays ?? extraDays}d${json.added ? ` \u2192 $${Number(json.next).toLocaleString()}` : ' \u00b7 same budget'}${ends ? ` \u00b7 ends ${ends}` : ''}`
      onExtended?.(c.id, {
        // The route rounds amounts to whole dollars. A small top-up can read
        // as zero, and a repaired date says nothing about the first charge.
        note: tablet ? `End confirmed for ${ends}${dateOnly ? ' · check the budget in Meta' : ''}` : note,
        newStopTime: json.newStopTime ?? null,
      })
      return null
    } catch {
      return { error: 'No answer from Facebook (connection or timeout)', budgetRaised: false, rateLimited: false, lost: true, paused: false }
    }
  }

  // At most 3 tries, ~35 s of waiting, then a clear error. A lost or half-done
  // try is retried date-only with the same target end date.
  const withRetry = async (c: ExtendTarget, extraDays: number, targetEnd: string, keepBudget: boolean): Promise<string | null> => {
    let dateOnly = false
    let failure: ExtendFailure | null = null
    const waits = [10_000, 25_000]
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt > 0) {
        for (let left = Math.round(waits[attempt - 1] / 1000); left > 0; left -= 1) {
          setStatus(`${c.name}: ${failure?.rateLimited ? 'Facebook is busy' : 'no answer yet'} - checking again in ${left}s (try ${attempt + 1} of 3)`)
          await new Promise((r) => setTimeout(r, 1000))
        }
      }
      setStatus(attempt === 0 ? `${c.name}: ${keepBudget ? 'moving the end date on Facebook…' : 'raising the budget, then moving the end date on Facebook…'}` : `${c.name}: checking Facebook again (try ${attempt + 1} of 3)…`)
      failure = await request(c, extraDays, targetEnd, dateOnly, keepBudget)
      if (!failure) { setStatus(null); return null }
      if (failure.budgetRaised || failure.lost) dateOnly = true
      if (failure.paused) break
      if (!failure.rateLimited && !failure.budgetRaised && !failure.lost) break
    }
    setStatus(null)
    if (failure && dateOnly) {
      onUncertain?.(c.id)
      if (tablet) return 'The budget or end date may have changed. Check Meta and refresh before trying again.'
    }
    return failure ? failure.error : null
  }

  const targetEndFor = (c: ExtendTarget, extraDays: number) => {
    const plan = planExtension({ lifetime: c.lifetime, remaining: c.remaining, stopTime: c.stopTime, extraDays })
    if (plan) return plan.newEnd
    const end = new Date(c.stopTime).getTime()
    return new Date(Math.max(Number.isNaN(end) ? Date.now() : end, Date.now()) + extraDays * 86_400_000).toISOString()
  }

  const run = async (ids: string[], extraDays: number, addBudget: boolean) => {
    // The ref also covers a second touch before React disables the button.
    // A stale refresh during an accepted batch must not interrupt its repairs.
    if (blocked || running.current) return
    const byId = new Map(pool.map((c) => [c.id, c]))
    const targets = Array.from(new Set(ids)).map((id) => byId.get(id)).filter((c): c is ExtendTarget => Boolean(c))
    if (!targets.length) return
    // Fixed now, from the dates the dialog showed.
    const targetEnds = new Map(targets.map((c) => [c.id, targetEndFor(c, extraDays)]))
    running.current = true
    setProgress({ done: 0, total: targets.length })
    const failures: string[] = []
    try {
      for (let i = 0; i < targets.length; i += 1) {
        const c = targets[i]
        // Breathing room: back-to-back writes trip Facebook's throttle (15 Oct).
        if (i > 0) await new Promise((r) => setTimeout(r, 4_000))
        setBusyId(c.id)
        const error = await withRetry(c, extraDays, targetEnds.get(c.id)!, !addBudget)
        if (error) failures.push(`${c.name}: ${error}`)
        setProgress({ done: i + 1, total: targets.length })
      }
    } finally {
      running.current = false
      setBusyId(null)
      setProgress(null)
      setOpenWith(null)
    }
    if (failures.length) {
      const heading = tablet ? 'Could not confirm' : 'Not extended'
      alert(targets.length === 1 ? failures[0] : `${targets.length - failures.length}/${targets.length} extended.\n\n${heading}:\n${failures.join('\n')}`)
    }
  }

  const dialog: ReactNode = openWith ? (
    <ExtendDialog
      key={openWith.join(',')}
      tablet={tablet}
      blocked={blocked}
      candidates={pool}
      initialSelected={openWith}
      open
      busy={progress !== null}
      progress={progress}
      status={status}
      onOpenChange={(v) => { if (!v) setOpenWith(null) }}
      onConfirm={(days, ids, addBudget) => void run(ids, days, addBudget)}
    />
  ) : null

  return {
    /** Open the dialog with these campaigns ticked (`also`: ones not in candidates). */
    openFor: (ids: string[], also: ExtendTarget[] = []) => { openedAt.current = snapshotAt; setExtra(also); setOpenWith(ids) },
    dialog,
    /** The campaign being written right now, for a row spinner. */
    busyId,
    busy: progress !== null,
  }
}
