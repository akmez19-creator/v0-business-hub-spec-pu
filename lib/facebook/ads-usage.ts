/**
 * Facebook's own account of how close an ad account is to being throttled.
 *
 * Every Marketing API answer carries `x-business-use-case-usage`
 * ({ "<account id>": [{ type: "ads_management", call_count, total_cputime,
 * total_time, estimated_time_to_regain_access }] }, percents and minutes) and
 * often `x-ad-account-usage` ({ acc_id_util_pct, reset_time_duration } with
 * seconds). Once a figure passes 100, Facebook refuses writes on that account
 * until `estimated_time_to_regain_access` minutes have passed.
 *
 * 4 Dec: MBM sat at 137-151% total_time with 14-17 min to wait (the app is on
 * the small development_access tier) while DBM answered instantly. Every
 * extend on MBM then spun "Extending 0/1" for ~2 min - three tries x the route's
 * own throttle retries - and changed nothing. Reading this header first lets
 * the route stop at once and say when to try again.
 */
export type AdsUsage = {
  /** Highest of call_count / total_cputime / total_time / acc_id_util_pct, in percent. */
  percent: number
  /** Minutes until Facebook accepts writes again; 0 = not throttled. */
  waitMinutes: number
  accountId: string | null
}

type BucEntry = { type?: string; call_count?: number; total_cputime?: number; total_time?: number; estimated_time_to_regain_access?: number }

export function parseAdsUsage(headers: Pick<Headers, 'get'>): AdsUsage | null {
  let percent = 0
  let waitMinutes = 0
  let accountId: string | null = null
  let seen = false

  const buc = headers.get('x-business-use-case-usage')
  if (buc) {
    try {
      const parsed = JSON.parse(buc) as Record<string, BucEntry[]>
      for (const [id, entries] of Object.entries(parsed)) {
        for (const e of entries ?? []) {
          if (e.type && e.type !== 'ads_management') continue
          seen = true
          const p = Math.max(Number(e.call_count) || 0, Number(e.total_cputime) || 0, Number(e.total_time) || 0)
          const w = Number(e.estimated_time_to_regain_access) || 0
          if (p >= percent || w > waitMinutes) accountId = id
          percent = Math.max(percent, p)
          waitMinutes = Math.max(waitMinutes, w)
        }
      }
    } catch {
      // An unreadable header says nothing; never block on it.
    }
  }

  const acc = headers.get('x-ad-account-usage')
  if (acc) {
    try {
      const parsed = JSON.parse(acc) as { acc_id_util_pct?: number; reset_time_duration?: number }
      seen = true
      const p = Number(parsed.acc_id_util_pct) || 0
      percent = Math.max(percent, p)
      if (p >= 100) waitMinutes = Math.max(waitMinutes, Math.ceil((Number(parsed.reset_time_duration) || 0) / 60))
    } catch {
      // see above
    }
  }

  return seen ? { percent, waitMinutes, accountId } : null
}

/** Facebook is refusing writes on this account right now. */
export const isPaused = (u: AdsUsage | null): u is AdsUsage => Boolean(u && u.waitMinutes > 0)
