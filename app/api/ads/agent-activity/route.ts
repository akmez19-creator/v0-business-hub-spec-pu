import { NextResponse } from 'next/server'
import { createClient, createAdminClient } from '@/lib/supabase/server'

// The day's entry ledger for the TV wall's cat comms box.
//
// Not just "entries in the last 10 minutes": the whole day in Mauritius time
// (00:00 MU to now) with the pace per hour, who logged what, the products
// being booked, how much it adds up to, and yesterday at the same hour so a
// slow or busy day is visible at a glance. The last 10 minutes stay as the
// live pulse. Auth-gated like the rest of the wall APIs.

const MU_OFFSET_MS = 4 * 60 * 60 * 1000
const LIVE_WINDOW_MS = 10 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

type Row = {
  created_by: string | null
  created_at: string
  products: string | null
  amount: number | string | null
  ad_id: string | null
  parent_delivery_id: string | null
}

const rs = (v: number | string | null | undefined) => {
  const n = typeof v === 'string' ? parseFloat(v) : v
  return Number.isFinite(n as number) ? (n as number) : 0
}

const muHour = (iso: string) => new Date(Date.parse(iso) + MU_OFFSET_MS).getUTCHours()

const HISTORY_DAYS = 30

export type HourCompare = {
  hour: number
  today: number
  yesterday: number
  avg30: number
  record: number
  recordDate: string | null
}

type HourlyHistory = {
  hourly: HourCompare[]
  // the best day of the last 30 and where it stood at this time of day
  recordDay: { date: string; entries: number; atThisHour: number } | null
  // the 3 consecutive hours that book the most entries on an average day
  bestWindow: { from: number; to: number; avgEntries: number } | null
  // today's current hour vs the record for that hour (partial hour, so
  // "breaking" only when already above it)
  currentHour: { hour: number; today: number; record: number; recordDate: string | null; breaking: boolean } | null
}

type HourRow = { h: number; yesterday: string; total30: string; record: string; record_date: string | null }
type DayRow = { d: string; n: string; at_hour: string }

// The 30-day history only changes when the day turns (it excludes today), so
// it is kept in memory per MU date and 5-minute slot (the record day's
// "at this hour" moves with the clock). The wall polls every 15 s for the
// live part; without this cache each poll would rescan a month of orders.
const HISTORY_TTL_MS = 5 * 60 * 1000
let historyCache: { key: string; at: number; hourRows: HourRow[]; dayRows: DayRow[] } | null = null

async function loadHistoryRows(todayDate: string, nowTime: string): Promise<{ hourRows: HourRow[]; dayRows: DayRow[] }> {
  const slot = `${todayDate}|${nowTime.slice(0, 4)}` // HH:M -> 10-min slot, refreshed by TTL anyway
  if (historyCache && historyCache.key === slot && Date.now() - historyCache.at < HISTORY_TTL_MS) {
    return historyCache
  }
  const { connectInboxDatabase } = await import('@/lib/messenger/pg')
  let client: Awaited<ReturnType<typeof connectInboxDatabase>> | null = null
  try {
    client = await connectInboxDatabase()
    const { rows: hourRows } = await client.query<HourRow>(
      `with base as (
         select (created_at at time zone 'Indian/Mauritius') as ts
         from deliveries
         where created_at >= ($1::date - $2::int) and created_at < now()
       ), byday as (
         select ts::date as d, extract(hour from ts)::int as h, count(*)::int as n
         from base where ts::date < $1::date group by 1, 2
       )
       select h,
         coalesce(sum(n) filter (where d = $1::date - 1), 0)::text as yesterday,
         coalesce(sum(n), 0)::text as total30,
         coalesce(max(n), 0)::text as record,
         (array_agg(d::text order by n desc, d desc))[1] as record_date
       from byday group by h order by h`,
      [todayDate, HISTORY_DAYS],
    )
    const { rows: dayRows } = await client.query<DayRow>(
      `with base as (
         select (created_at at time zone 'Indian/Mauritius') as ts
         from deliveries
         where created_at >= ($1::date - $2::int) and created_at < now()
       )
       select ts::date::text as d, count(*)::text as n,
              count(*) filter (where ts::time <= $3::time)::text as at_hour
       from base where ts::date < $1::date
       group by 1 order by count(*) desc limit 1`,
      [todayDate, HISTORY_DAYS, nowTime],
    )
    historyCache = { key: slot, at: Date.now(), hourRows, dayRows }
    return historyCache
  } finally {
    await client?.end().catch(() => {})
  }
}

async function loadHourlyHistory(
  nowMu: Date,
  todayHours: { hour: number; entries: number; amountRs: number }[],
): Promise<HourlyHistory> {
  const empty: HourlyHistory = { hourly: [], recordDay: null, bestWindow: null, currentHour: null }
  const todayDate = nowMu.toISOString().slice(0, 10)
  const nowTime = nowMu.toISOString().slice(11, 19)
  try {
    const { hourRows, dayRows } = await loadHistoryRows(todayDate, nowTime)

    const byHour = new Map(hourRows.map((r) => [Number(r.h), r]))
    const hourly: HourCompare[] = []
    for (let h = 0; h < 24; h++) {
      const r = byHour.get(h)
      hourly.push({
        hour: h,
        today: todayHours[h]?.entries ?? 0,
        yesterday: r ? Number(r.yesterday) : 0,
        avg30: r ? Math.round((Number(r.total30) / HISTORY_DAYS) * 10) / 10 : 0,
        record: r ? Number(r.record) : 0,
        recordDate: r?.record_date ?? null,
      })
    }

    let bestWindow: HourlyHistory['bestWindow'] = null
    for (let h = 0; h <= 21; h++) {
      const avg = hourly[h].avg30 + hourly[h + 1].avg30 + hourly[h + 2].avg30
      if (!bestWindow || avg > bestWindow.avgEntries) {
        bestWindow = { from: h, to: h + 3, avgEntries: Math.round(avg * 10) / 10 }
      }
    }

    const nowHour = nowMu.getUTCHours()
    const cur = hourly[nowHour]
    const currentHour = cur
      ? { hour: nowHour, today: cur.today, record: cur.record, recordDate: cur.recordDate, breaking: cur.today > cur.record && cur.record > 0 }
      : null

    const best = dayRows[0]
    return {
      hourly,
      recordDay: best ? { date: best.d, entries: Number(best.n), atThisHour: Number(best.at_hour) } : null,
      bestWindow,
      currentHour,
    }
  } catch (error) {
    console.error('[agent-activity] hourly history unavailable:', error instanceof Error ? error.message : error)
    return empty
  }
}

export async function GET() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const adminDb = createAdminClient()
    const now = Date.now()
    const nowMu = new Date(now + MU_OFFSET_MS)
    const startOfDayMu = Date.UTC(nowMu.getUTCFullYear(), nowMu.getUTCMonth(), nowMu.getUTCDate()) - MU_OFFSET_MS
    const startOfYesterdayMu = startOfDayMu - 24 * HOUR_MS
    const sameTimeYesterday = now - 24 * HOUR_MS
    const liveSince = now - LIVE_WINDOW_MS
    const hourSince = now - HOUR_MS

    const { data, error } = await adminDb
      .from('deliveries')
      .select('created_by, created_at, products, amount, ad_id, parent_delivery_id')
      .gte('created_at', new Date(startOfYesterdayMu).toISOString())
      .order('created_at', { ascending: false })
      .limit(5000)
    if (error) throw error
    const rows = (data ?? []) as Row[]

    const today = rows.filter((r) => Date.parse(r.created_at) >= startOfDayMu)
    const yesterdaySoFar = rows.filter((r) => {
      const t = Date.parse(r.created_at)
      return t >= startOfYesterdayMu && t <= sameTimeYesterday
    })
    const yesterdayFull = rows.filter((r) => Date.parse(r.created_at) < startOfDayMu)
    const live = today.filter((r) => Date.parse(r.created_at) > liveSince)
    const lastHour = today.filter((r) => Date.parse(r.created_at) > hourSince)

    // Resolve agent names in one shot
    const ids = [...new Set(today.map((r) => r.created_by).filter(Boolean))] as string[]
    const names: Record<string, string> = {}
    if (ids.length > 0) {
      const { data: profs } = await adminDb.from('profiles').select('id, name').in('id', ids)
      for (const p of profs ?? []) names[p.id] = p.name || 'Unknown'
    }
    const agentOf = (r: Row) => (r.created_by && names[r.created_by]) || 'Unknown'

    // Per agent: whole day + live pulse
    type AgentActivity = {
      agent: string
      entries: number
      entriesLive: number
      amountRs: number
      products: string[]
      lastEntryAt: string
    }
    const byAgent = new Map<string, AgentActivity>()
    for (const r of today) {
      const agent = agentOf(r)
      const cur: AgentActivity =
        byAgent.get(agent) ?? { agent, entries: 0, entriesLive: 0, amountRs: 0, products: [], lastEntryAt: r.created_at }
      cur.entries += 1
      cur.amountRs += rs(r.amount)
      if (Date.parse(r.created_at) > liveSince) cur.entriesLive += 1
      const prod = (r.products || '').trim()
      if (prod && !cur.products.includes(prod) && cur.products.length < 4) cur.products.push(prod)
      if (r.created_at > cur.lastEntryAt) cur.lastEntryAt = r.created_at
      byAgent.set(agent, cur)
    }
    const agents = [...byAgent.values()].sort((a, b) => b.entriesLive - a.entriesLive || b.entries - a.entries)

    // Per hour of the day (MU): entries and Rs, so the pace is readable
    const hours: { hour: number; entries: number; amountRs: number }[] = []
    for (let h = 0; h <= nowMu.getUTCHours(); h++) hours.push({ hour: h, entries: 0, amountRs: 0 })
    for (const r of today) {
      const slot = hours[muHour(r.created_at)]
      if (slot) {
        slot.entries += 1
        slot.amountRs += rs(r.amount)
      }
    }
    const busiest = hours.reduce<{ hour: number; entries: number } | null>(
      (best, h) => (h.entries > 0 && (!best || h.entries > best.entries) ? { hour: h.hour, entries: h.entries } : best),
      null,
    )

    // Products booked today, most entries first
    const byProduct = new Map<string, { product: string; entries: number; amountRs: number }>()
    for (const r of today) {
      const product = (r.products || '').trim() || 'Unknown'
      const cur = byProduct.get(product) ?? { product, entries: 0, amountRs: 0 }
      cur.entries += 1
      cur.amountRs += rs(r.amount)
      byProduct.set(product, cur)
    }
    const products = [...byProduct.values()].sort((a, b) => b.entries - a.entries).slice(0, 8)

    const sum = (list: Row[]) => list.reduce((acc, r) => acc + rs(r.amount), 0)
    const lastEntryAt = today.length ? today[0].created_at : null
    const minutesSinceLast = lastEntryAt ? Math.round((now - Date.parse(lastEntryAt)) / 60000) : null

    // 30-day hourly history: for every hour, yesterday, the 30-day average,
    // and the record (best day for that hour), plus the record DAY and where
    // it stood at this time of day. This is what lets the cat say "14h is
    // ahead of yesterday but 30% under the record" instead of a bare count.
    const history = await loadHourlyHistory(nowMu, hours)

    return NextResponse.json({
      success: true,
      windowMinutes: 10,
      generatedAt: new Date(now).toISOString(),
      // live pulse (kept for the terminal header)
      totalEntries: live.length,
      agents,
      // the whole day in MU time
      day: {
        entries: today.length,
        amountRs: Math.round(sum(today)),
        fromAds: today.filter((r) => r.ad_id).length,
        additions: today.filter((r) => r.parent_delivery_id).length,
        lastHour: lastHour.length,
        lastEntryMinutesAgo: minutesSinceLast,
        lastEntryAt,
        firstEntryAt: today.length ? today[today.length - 1].created_at : null,
        busiestHour: busiest,
        hours,
        products,
        yesterdaySameTime: { entries: yesterdaySoFar.length, amountRs: Math.round(sum(yesterdaySoFar)) },
        yesterdayFull: { entries: yesterdayFull.length, amountRs: Math.round(sum(yesterdayFull)) },
        ...history,
      },
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to load agent activity' },
      { status: 500 },
    )
  }
}
