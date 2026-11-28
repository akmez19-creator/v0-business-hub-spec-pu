import { endOf, hhmm, STANDARD_SLOTS } from './time-windows'

/**
 * THE TIME FACTOR OF A ROUND (owner, 16 Nov: "time factor taking in consideration").
 *
 * A round is judged against the delivery day, 09:00 to 18:00 Mauritius, the span of the three standard 3-hour
 * windows. An order is DUE once its locality's window has ended (Store Ops > Times); a locality with no saved
 * window is spread evenly over the day. "Behind" = due orders with no result yet.
 *
 * What the clock cannot see: riders often key in results in one go, in the evening (13 Nov: 135 of 205 results
 * entered after 18:00). A rider shown behind may have delivered and not yet entered it, so the wall says
 * "results due" and shows how long since his last result, instead of claiming parcels were not delivered.
 */

export const DAY_START = STANDARD_SLOTS[0]
export const DAY_END = endOf(STANDARD_SLOTS[STANDARD_SLOTS.length - 1])
export const QUIET_MINUTES = 120
/** `finishAt` when the pace so far would not finish before midnight. */
export const NOT_TODAY = 'not today'

export const toMinutes = (time: string) => { const [h, m] = hhmm(time).split(':').map(Number); return (h || 0) * 60 + (m || 0) }
export const fromMinutes = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.round(m) % 60).padStart(2, '0')}`
export const minutesMU = (iso: string) => {
  const [h, m] = new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Indian/Mauritius', hour: '2-digit', minute: '2-digit', hour12: false }).split(':').map(Number)
  return (h % 24) * 60 + m
}

export type ClockOrder = { rider_id: string | null; status: string; locality: string | null; delivered_at: string | null; status_updated_at: string | null }

export type RiderClock = {
  riderId: string
  /** Orders that should have a result by now. */
  due: number
  /** Results entered. */
  done: number
  /** Due with no result yet. */
  behind: number
  /** Due by now, 0-100 of his orders: where the "should be here" marker sits on his bar. */
  duePct: number
  /** Latest result entered (delivered / not reached / refused), Mauritius HH:MM. */
  lastResult: string | null
  /** Minutes since that result (or since the day started, if none), while orders are still out. */
  quietMinutes: number | null
  /** At his pace since 09:00, when the last order would get its result; null without a result yet. */
  finishAt: string | null
  /** Still out in a window that has already ended. */
  overdue: number
}

export type WindowLoad = { start: string; end: string; orders: number; done: number; out: number; state: 'done' | 'now' | 'later' }

export type RoundClock = {
  /** Minutes since midnight Mauritius, or null for a past round (judged as finished). */
  now: number | null
  start: string
  end: string
  /** Share of the delivery day gone, 0-100. */
  elapsedPct: number
  due: number
  done: number
  behind: number
  /** At the round's pace since 09:00, when the last result would be in. */
  finishAt: string | null
  windowsSaved: boolean
  /** Orders whose locality has no saved window (spread over the day). */
  noWindow: number
  windows: WindowLoad[]
  riders: RiderClock[]
}

/** A postponed order is a result too: the rider dealt with it and it left the day's round. */
const RESULT = new Set(['delivered', 'cms', 'nwd', 'postponed'])
const OPEN = new Set(['pending', 'assigned'])

/**
 * @param now minutes since midnight Mauritius for today's round, null for a past round
 * @param windowOf saved window start (HH:MM) for a locality, or null
 */
export function roundClock(orders: ClockOrder[], now: number | null, windowOf: (locality: string | null) => string | null): RoundClock {
  const start = toMinutes(DAY_START), end = toMinutes(DAY_END)
  const at = now == null ? end : Math.min(Math.max(now, start), end)
  const elapsed = (at - start) / (end - start)
  const live = orders.filter((o) => RESULT.has(o.status) || OPEN.has(o.status))

  type Tally = { orders: number; due: number; spread: number; done: number; overdue: number; last: number | null }
  const riders = new Map<string, Tally>()
  const windows = new Map<string, WindowLoad>()
  let spreadAll = 0, dueAll = 0, doneAll = 0, noWindow = 0

  for (const o of live) {
    const done = RESULT.has(o.status)
    const win = windowOf(o.locality)
    const t = o.rider_id ? (riders.get(o.rider_id) ?? { orders: 0, due: 0, spread: 0, done: 0, overdue: 0, last: null }) : null
    if (t && o.rider_id) { riders.set(o.rider_id, t); t.orders++ }
    if (done) {
      doneAll++
      if (t) {
        t.done++
        const stamp = o.delivered_at ?? o.status_updated_at
        if (stamp) t.last = Math.max(t.last ?? 0, minutesMU(stamp))
      }
    }
    if (win) {
      const w = windows.get(win) ?? { start: win, end: endOf(win), orders: 0, done: 0, out: 0, state: 'later' as const }
      windows.set(win, w)
      w.orders++
      if (done) w.done++; else w.out++
      const ended = at >= toMinutes(w.end)
      if (ended) { dueAll++; if (t) t.due++; if (!done && t) t.overdue++ }
    } else {
      noWindow++
      spreadAll++
      if (t) t.spread++
    }
  }
  dueAll += Math.round(spreadAll * elapsed)

  // A projection past midnight is reported as NOT_TODAY, never as a wrapped clock time (16 Nov: "03:03").
  // After the day's end (25 Nov, 20:11: "done by 18:27" and "done by 20:10" on the wall) a pace forecast is a
  // time already gone: results are keyed in later in one go, so there is no pace to project, only results due.
  const finish = (results: number, total: number): string | null => {
    if (now == null || now >= end || results === 0 || total === 0) return null
    if (results >= total) return null
    const minutesSoFar = Math.max(30, at - start)
    const projected = start + (total / results) * minutesSoFar
    return projected >= 24 * 60 ? NOT_TODAY : fromMinutes(projected)
  }

  const riderClocks: RiderClock[] = [...riders.entries()].map(([riderId, t]) => {
    const due = Math.min(t.orders, t.due + Math.round(t.spread * elapsed))
    const out = t.orders - t.done
    const quietFrom = t.last ?? start
    return {
      riderId,
      due,
      done: t.done,
      behind: Math.max(0, due - t.done),
      duePct: t.orders ? Math.round((due / t.orders) * 100) : 0,
      lastResult: t.last == null ? null : fromMinutes(t.last),
      quietMinutes: now != null && out > 0 && now > quietFrom ? now - quietFrom : null,
      finishAt: finish(t.done, t.orders),
      overdue: t.overdue,
    }
  })

  const nowState = (w: WindowLoad): WindowLoad['state'] => (at >= toMinutes(w.end) ? 'done' : at >= toMinutes(w.start) ? 'now' : 'later')
  return {
    now,
    start: DAY_START,
    end: DAY_END,
    elapsedPct: Math.round(elapsed * 100),
    due: Math.min(live.length, dueAll),
    done: doneAll,
    behind: Math.max(0, Math.min(live.length, dueAll) - doneAll),
    finishAt: finish(doneAll, live.length),
    windowsSaved: windows.size > 0,
    noWindow,
    windows: [...windows.values()].map((w) => ({ ...w, state: nowState(w) })).sort((a, b) => a.start.localeCompare(b.start)),
    riders: riderClocks,
  }
}
