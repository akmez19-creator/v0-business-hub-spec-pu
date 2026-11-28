// Pure YYYY-MM-DD arithmetic. Dates in this module are Mauritius business
// dates already (see lib/business-date.ts); UTC is used only as a neutral
// calendar so no local timezone can shift the day.

export const WEEK_DAYS = 6 // Monday to Saturday - no deliveries on Sunday

/** The grid shows today's working day plus this many working days ahead. */
export const HORIZON_WORKING_DAYS = 10
export const VISIBLE_DAYS = HORIZON_WORKING_DAYS + 1

export function isYmd(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
}

export function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export function mondayOf(ymd: string): string {
  const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay()
  return addDays(ymd, -((dow + 6) % 7))
}

export function weekDays(monday: string): string[] {
  return Array.from({ length: WEEK_DAYS }, (_, i) => addDays(monday, i))
}

export function isWorkingDay(ymd: string): boolean {
  return new Date(`${ymd}T00:00:00Z`).getUTCDay() !== 0
}

/** The day itself, or Monday when it falls on a Sunday. */
export function nextWorkingDay(ymd: string): string {
  return isWorkingDay(ymd) ? ymd : addDays(ymd, 1)
}

/** `count` consecutive working days from `start`, Sundays skipped. */
export function workingDays(start: string, count = VISIBLE_DAYS): string[] {
  const out: string[] = []
  let d = nextWorkingDay(start)
  while (out.length < count) {
    if (isWorkingDay(d)) out.push(d)
    d = addDays(d, 1)
  }
  return out
}

/** Step `n` working days from `ymd` (negative steps back). Never lands on a Sunday. */
export function addWorkingDays(ymd: string, n: number): string {
  let d = nextWorkingDay(ymd)
  const step = n < 0 ? -1 : 1
  let left = Math.abs(n)
  while (left > 0) {
    d = addDays(d, step)
    if (isWorkingDay(d)) left -= 1
  }
  return d
}

export function formatDay(ymd: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric' }): string {
  return new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' })
}

export function formatWeekRange(monday: string): string {
  return formatRange(monday, addDays(monday, WEEK_DAYS - 1))
}

export function formatRange(first: string, last: string): string {
  const a = new Date(`${first}T00:00:00Z`)
  const b = new Date(`${last}T00:00:00Z`)
  const sameMonth = a.getUTCMonth() === b.getUTCMonth()
  const left = a.toLocaleDateString('en-GB', { day: 'numeric', ...(sameMonth ? {} : { month: 'short' }), timeZone: 'UTC' })
  const right = b.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  return `${left} – ${right}`
}
