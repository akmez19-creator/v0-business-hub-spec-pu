/**
 * DELIVERY TIME WINDOWS (owner, 15 Nov: "for rider batch region a logic time frame of 3 hrs is needed ... the
 * storekeeper has the ideal scenario of 600 deliveries"). Each locality of a route gets a 3-hour window in the
 * rider's run order, so an agent on a confirmation call can tell the client when the rider comes.
 *
 * Pure helpers only: the page and the Lead Desk share them.
 */

export const IDEAL_DAY_ORDERS = 600
export const WINDOW_HOURS = 3
/** The three standard windows of a day; the storekeeper may also shift a window by half-hours. */
export const STANDARD_SLOTS = ['09:00', '12:00', '15:00'] as const
/** Start times offered in the picker: 08:00 to 16:00 every 30 minutes. */
export const START_TIMES: string[] = Array.from({ length: 17 }, (_, i) => {
  const minutes = 8 * 60 + i * 30
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
})

export function endOf(start: string): string {
  const [h, m] = start.split(':').map(Number)
  const minutes = h * 60 + m + WINDOW_HOURS * 60
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

/** "09:00" -> "9am", "12:30" -> "12:30pm" - how an agent says it on the phone. */
export function spoken(time: string): string {
  const [h, m] = time.split(':').map(Number)
  const hour = h % 12 === 0 ? 12 : h % 12
  return `${hour}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`
}

export function windowLabel(start: string, end: string = endOf(start)): string {
  return `${spoken(start)} - ${spoken(end)}`
}

/** Run order inside a route: by stop code (MAP01, MAP02 ... MAP10), then by name. */
export function runOrder<T extends { route_code: string | null; name: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => (a.route_code ?? '~').localeCompare(b.route_code ?? '~', undefined, { numeric: true }) || a.name.localeCompare(b.name))
}

/**
 * Split a route's localities, in run order, into the three standard windows so each window carries about a third
 * of the route's orders on a typical day. A locality is never split across two windows.
 */
export function autoSplit(stops: { localityId: string; orders: number }[]): Record<string, string> {
  const total = stops.reduce((n, s) => n + s.orders, 0)
  const out: Record<string, string> = {}
  let running = 0
  for (const s of stops) {
    const middle = total > 0 ? (running + s.orders / 2) / total : 0
    const slot = Math.min(STANDARD_SLOTS.length - 1, Math.floor(middle * STANDARD_SLOTS.length))
    out[s.localityId] = STANDARD_SLOTS[slot]
    running += s.orders
  }
  return out
}

/** Postgres TIME "09:00:00" -> "09:00". */
export const hhmm = (value: string | null | undefined) => (value ?? '').slice(0, 5)
