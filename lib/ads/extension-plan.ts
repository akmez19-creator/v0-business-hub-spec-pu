/**
 * How extending a lifetime-budget campaign by N days changes its budget.
 * One function for the server (it writes the budget) and the wall (it shows
 * the preview), so the confirmation always says what Facebook will be told.
 *
 * Rule (owner, 1 Dec):
 *  - The campaign's current pace is what is left, spread over the days left.
 *  - Each extra day is funded at that pace...
 *  - ...unless the pace is under $1/day, then each extra day gets exactly $1.
 *    $1 is also Facebook's floor per scheduled day.
 *
 * Before this, an ended or fully spent campaign (0 days or $0 left) fell back
 * to its LIFETIME budget as the "pace", so +4 days could add the whole
 * original budget again. Now that case gets $1/day too.
 *
 * Everything is in USD minor units (cents), as Facebook stores it.
 */

export const MIN_EXTEND_DAYS = 4
export const MAX_EXTEND_DAYS = 60
/** Facebook's floor for a lifetime budget, and the owner's top-up rate: $1 per day. */
export const MIN_PER_DAY_MINOR = 100

export type ExtensionPlan = {
  lifetime: number
  remaining: number
  spent: number
  /** Whole days until the current end date (0 when it already ended). */
  daysLeft: number
  /** remaining / daysLeft, 0 when nothing is left to spread. */
  pace: number
  /** What each extra day is funded at: the pace, or $1 when the pace is under $1. */
  perDay: number
  /** True when the $1/day rule decided the rate. */
  minRate: boolean
  /** Money for the extra days only. */
  forNewDays: number
  /**
   * Extra money Facebook needs because the days ALREADY scheduled are funded
   * under $1 each - it refuses a schedule below $1/day. 0 in the normal case.
   */
  topUp: number
  /** Total added = forNewDays + topUp. */
  added: number
  /** New lifetime budget. */
  next: number
  /** New end date (ISO). */
  newEnd: string
}

export function planExtension(input: {
  lifetime: number
  remaining: number
  stopTime: string
  extraDays: number
  now?: number
  /**
   * false = "keep the budget" (owner, 1 Dec): only the date moves and what is
   * left is spread over more days. The one exception is Facebook's own floor
   * of $1 per scheduled day - below it the new date is refused - so a campaign
   * that cannot cover that gets exactly the shortfall, shown as catch-up.
   */
  addBudget?: boolean
}): ExtensionPlan | null {
  const { lifetime, extraDays } = input
  const addBudget = input.addBudget !== false
  const now = input.now ?? Date.now()
  const end = new Date(input.stopTime).getTime()
  if (!(lifetime > 0) || Number.isNaN(end) || !(extraDays > 0)) return null
  const remaining = Math.max(0, input.remaining)
  const spent = Math.max(0, lifetime - remaining)
  const daysLeft = Math.max(0, Math.ceil((end - now) / 86_400_000))

  const pace = daysLeft > 0 && remaining > 0 ? remaining / daysLeft : 0
  const minRate = addBudget && pace < MIN_PER_DAY_MINOR
  const perDay = addBudget ? (minRate ? MIN_PER_DAY_MINOR : pace) : remaining / Math.max(1, daysLeft + extraDays)
  const forNewDays = addBudget ? Math.round(perDay * extraDays) : 0

  const floor = spent + (daysLeft + extraDays) * MIN_PER_DAY_MINOR
  const next = Math.max(lifetime + forNewDays, floor)
  const added = next - lifetime

  // An ended campaign restarts from now; a running one keeps its own clock.
  const newEnd = new Date(Math.max(end, now) + extraDays * 86_400_000).toISOString()

  return {
    lifetime,
    remaining,
    spent,
    daysLeft,
    pace,
    perDay,
    minRate,
    forNewDays,
    topUp: added - forNewDays,
    added,
    next,
    newEnd,
  }
}
