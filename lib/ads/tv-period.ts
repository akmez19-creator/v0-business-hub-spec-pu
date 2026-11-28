// The period the Ads wall is looking at. Spend (Facebook insights) and
// clients (deliveries by entry_date) are always scoped to the SAME window so
// the cost per client on every row is spend-of-the-period / clients-of-the-
// period, whether that is today, one past day, a week, a month or everything.
//
// Dates are YYYY-MM-DD in Mauritius time (the business day the team works
// in), never the browser's clock.

export type TvPeriod =
  | { kind: 'today' }
  | { kind: 'yesterday' }
  | { kind: 'last_7d' }
  | { kind: 'this_month' }
  | { kind: 'all' }
  | { kind: 'day'; date: string } // YYYY-MM-DD
  | { kind: 'month'; month: string } // YYYY-MM

export type EntryWindow = {
  // null/null = every delivery on file; date/null = that single day;
  // date/date = inclusive range
  entryDate: string | null
  entryTo: string | null
}

export function mruToday(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'Indian/Mauritius' })
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function monthBounds(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number)
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` }
}

/** Deliveries window (by entry_date) for a period. */
export function periodWindow(period: TvPeriod, today: string = mruToday()): EntryWindow {
  switch (period.kind) {
    case 'today':
      return { entryDate: today, entryTo: null }
    case 'yesterday':
      return { entryDate: addDays(today, -1), entryTo: null }
    case 'last_7d':
      return { entryDate: addDays(today, -6), entryTo: today }
    case 'this_month':
      return { entryDate: `${today.slice(0, 7)}-01`, entryTo: today }
    case 'all':
      return { entryDate: null, entryTo: null }
    case 'day':
      return { entryDate: period.date, entryTo: null }
    case 'month': {
      const b = monthBounds(period.month)
      // Never ask for days that have not happened yet
      return { entryDate: b.from, entryTo: b.to < today ? b.to : today }
    }
  }
}

/**
 * What the Facebook fetch needs for the same window. `today` keeps the fast
 * cached path; `lifetime` maps to date_preset=maximum; everything else is a
 * custom since/until so spend and clients cover exactly the same days
 * (Facebook's own last_7d / this_month presets count days differently).
 */
export function periodFacebookRange(
  period: TvPeriod,
  today: string = mruToday(),
): { preset: 'today' | 'lifetime' } | { preset: 'custom'; since: string; until: string } {
  if (period.kind === 'today') return { preset: 'today' }
  if (period.kind === 'all') return { preset: 'lifetime' }
  const w = periodWindow(period, today)
  return { preset: 'custom', since: w.entryDate as string, until: w.entryTo ?? (w.entryDate as string) }
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
// Hand-rolled: en-GB Intl prints "Sept", and the label must match the wall's
// other date chips ("Thu 15 Oct").
const DAY_FMT = {
  format(d: Date) {
    return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
  },
}
const MONTH_FMT = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })

/** Short label for tiles ("Today", "Yesterday", "7 days", "Oct 2026", "All time"). */
export function periodLabel(period: TvPeriod): string {
  switch (period.kind) {
    case 'today':
      return 'Today'
    case 'yesterday':
      return 'Yesterday'
    case 'last_7d':
      return '7 days'
    case 'this_month':
      return 'This month'
    case 'all':
      return 'All time'
    case 'day':
      return DAY_FMT.format(new Date(`${period.date}T00:00:00Z`))
    case 'month':
      return MONTH_FMT.format(new Date(`${period.month}-01T00:00:00Z`))
  }
}

/** Sentence fragment for tooltips: "for orders entered today" etc. */
export function periodPhrase(period: TvPeriod): string {
  const w = periodWindow(period)
  if (!w.entryDate) return 'over every order on file'
  if (!w.entryTo) return period.kind === 'today' ? 'for orders entered today' : `for orders entered on ${periodLabel(period)}`
  return `for orders entered ${w.entryDate} to ${w.entryTo}`
}

export function isLivePeriod(period: TvPeriod): boolean {
  return period.kind === 'today'
}
