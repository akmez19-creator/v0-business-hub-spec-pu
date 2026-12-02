import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { muToday, SYSTEM_LIVE_FROM } from '@/lib/business-date'
import { addDays } from '@/lib/allocation/week'
import { NON_PAYOUT_SALES_TYPES } from '@/lib/types'

/**
 * Day-by-day paid deliveries for ONE month, for the signed-in contractor (all
 * his riders, at his contractor rate) or rider (himself, at his rate).
 *
 * Same rule as every pay screen (lib/paid-deliveries.ts): the day DELIVERED,
 * one paid delivery per client per rider per day, exchange / trade-in /
 * drop-off / refund / free item not paid, nothing before SYSTEM_LIVE_FROM.
 * Each day lists the clients behind its number so a rider can tick it against
 * his own notebook (owner, 2 Dec: Kavish's calendar).
 */

type OrderRow = {
  id: string
  order_code: string | null
  customer_name: string | null
  contact_1: string | null
  locality: string | null
  products: string | null
  qty: number | null
  amount: number | null
  delivery_date: string | null
  active_date: string
  rider_id: string
  sales_type: string | null
}

export type PayCalendarClient = {
  name: string
  phone: string
  locality: string | null
  rider: string | null
  paid: boolean
  orders: { code: string | null; products: string | null; qty: number | null; amount: number | null; booked: string | null; salesType: string | null }[]
}

export type PayCalendarDay = { paid: number; orders: number; amount: number; clients: PayCalendarClient[] }

export type PayCalendarResponse = {
  month: string
  liveFrom: string
  today: string
  minMonth: string
  maxMonth: string
  viewer: 'contractor' | 'rider'
  payMode: 'per_delivery' | 'daily'
  rate: number
  ridersCount: number
  days: Record<string, PayCalendarDay>
  totals: { paid: number; orders: number; amount: number; daysWorked: number }
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

export async function GET(req: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const today = muToday()
  const minMonth = SYSTEM_LIVE_FROM.slice(0, 7)
  const maxMonth = today.slice(0, 7)
  const asked = new URL(req.url).searchParams.get('month') || maxMonth
  if (!MONTH.test(asked)) return NextResponse.json({ error: 'month must be YYYY-MM' }, { status: 400 })
  const month = asked < minMonth ? minMonth : asked > maxMonth ? maxMonth : asked

  // Who is looking: a contractor sees all his riders, a rider only himself.
  let viewer: 'contractor' | 'rider'
  let riderIds: string[]
  let riderNames: Record<string, string> = {}
  let rate = 90
  let payMode: 'per_delivery' | 'daily' = 'per_delivery'

  const { data: contractor } = await supabase
    .from('contractors')
    .select('id, rate_per_delivery')
    .eq('profile_id', user.id)
    .maybeSingle()

  if (contractor) {
    viewer = 'contractor'
    const { data: riders } = await supabase.from('riders').select('id, name').eq('contractor_id', contractor.id)
    riderIds = (riders || []).map((r) => r.id)
    riderNames = Object.fromEntries((riders || []).map((r) => [r.id, r.name || 'Rider']))
    rate = Number(contractor.rate_per_delivery || 0) || 90
  } else {
    const { data: profile } = await supabase.from('profiles').select('rider_id').eq('id', user.id).maybeSingle()
    const { data: byLogin } = await supabase.from('riders').select('id, name').eq('profile_id', user.id).maybeSingle()
    const rider = byLogin || (profile?.rider_id
      ? (await supabase.from('riders').select('id, name').eq('id', profile.rider_id).maybeSingle()).data
      : null)
    if (!rider) return NextResponse.json({ error: 'No rider or contractor profile' }, { status: 403 })
    viewer = 'rider'
    riderIds = [rider.id]
    riderNames = { [rider.id]: rider.name || 'Rider' }
    const { data: ps } = await supabase
      .from('rider_payment_settings')
      .select('per_delivery_rate, payment_type, daily_rate')
      .eq('rider_id', rider.id)
      .order('effective_from', { ascending: false })
      .limit(1)
    const setting = ps?.[0]
    payMode = setting?.payment_type === 'daily' ? 'daily' : 'per_delivery'
    rate = payMode === 'daily' ? Number(setting?.daily_rate || 0) : Number(setting?.per_delivery_rate || 90)
  }

  const monthStart = `${month}-01`
  const from = monthStart < SYSTEM_LIVE_FROM ? SYSTEM_LIVE_FROM : monthStart
  const nextMonth = addDays(`${month}-28`, 7).slice(0, 7)
  const to = addDays(`${nextMonth}-01`, -1)

  const rows: OrderRow[] = []
  if (riderIds.length > 0) {
    for (let page = 0; ; page += 1) {
      const { data, error } = await supabase
        .from('deliveries')
        .select('id, order_code, customer_name, contact_1, locality, products, qty, amount, delivery_date, active_date, rider_id, sales_type')
        .in('rider_id', riderIds)
        .eq('status', 'delivered')
        .gte('active_date', from)
        .lte('active_date', to)
        .order('id')
        .range(page * 1000, page * 1000 + 999)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      rows.push(...((data || []) as OrderRow[]))
      if (!data || data.length < 1000) break
    }
  }

  const isPaid = (t: string | null) => !NON_PAYOUT_SALES_TYPES.includes(t as (typeof NON_PAYOUT_SALES_TYPES)[number])
  const days: Record<string, PayCalendarDay> = {}
  const groups = new Map<string, PayCalendarClient & { day: string }>()
  for (const r of rows) {
    const name = (r.customer_name || '').trim()
    const phone = (r.contact_1 || '').trim()
    const key = `${r.active_date}|${name.toLowerCase()}|${phone}|${r.rider_id}`
    let g = groups.get(key)
    if (!g) {
      g = { day: r.active_date, name: name || 'No name', phone, locality: r.locality, rider: viewer === 'contractor' && riderIds.length > 1 ? riderNames[r.rider_id] || null : null, paid: false, orders: [] }
      groups.set(key, g)
    }
    if (isPaid(r.sales_type)) g.paid = true
    g.orders.push({ code: r.order_code, products: r.products, qty: r.qty, amount: r.amount, booked: r.delivery_date, salesType: r.sales_type })
  }

  for (const { day, ...client } of groups.values()) {
    const d = (days[day] ||= { paid: 0, orders: 0, amount: 0, clients: [] })
    d.clients.push(client)
    d.orders += client.orders.length
    if (client.paid) d.paid += 1
  }
  for (const d of Object.values(days)) {
    d.amount = payMode === 'daily' ? (d.paid > 0 ? rate : 0) : d.paid * rate
    d.clients.sort((a, b) => Number(b.paid) - Number(a.paid) || (a.rider || '').localeCompare(b.rider || '') || a.name.localeCompare(b.name))
  }

  const totals = Object.values(days).reduce(
    (t, d) => ({ paid: t.paid + d.paid, orders: t.orders + d.orders, amount: t.amount + d.amount, daysWorked: t.daysWorked + (d.paid > 0 ? 1 : 0) }),
    { paid: 0, orders: 0, amount: 0, daysWorked: 0 },
  )

  const body: PayCalendarResponse = { month, liveFrom: SYSTEM_LIVE_FROM, today, minMonth, maxMonth, viewer, payMode, rate, ridersCount: riderIds.length, days, totals }
  return NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store' } })
}
