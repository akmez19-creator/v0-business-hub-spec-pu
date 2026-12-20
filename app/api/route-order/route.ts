import { NextResponse } from 'next/server'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { checkedDispatchRows, type AddressCandidate } from '@/lib/dispatch-address'
import { dayLabels } from '@/lib/list-labels'
import { mergeStops, sameStopSet, standardStops, stopKey } from '@/lib/route-order'
import { fetchAll } from '@/lib/supabase/fetch-all'
import { verifiedAddress, type DeliveryAddressFields } from '@/lib/delivery-address'
import { routeBrief, suggestRoute } from '@/lib/openai-route'
import { distanceDraft, guessRoute, RouteGuessError } from '@/lib/guess-route'
import { canDispatchOrder, ROUND_ASSIGNABLE_STATUSES, ROUND_DISPATCH_FIELDS, type RoundDispatchOrder } from '@/lib/stock/live-opening-rows'

export const maxDuration = 30

const STORE_ROLES = ['storekeeper', 'admin', 'manager']
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v)
type Named = { name?: string } | { name?: string }[] | null
type RouteDelivery = DeliveryAddressFields & { id: string; customer_name: string | null; locality: string | null; rte: string | null; qty: number | null; products: string | null; rider_id: string; riders: Named; contractors: Named }

async function roundRows<T>(db: ReturnType<typeof createAdminClient>, date: string, columns: string, contractorId: string | null, riderId?: string): Promise<T[]> {
  const rows = await fetchAll<T & RoundDispatchOrder & AddressCandidate>(async (from, to) => {
    let query = db.from('deliveries').select(`${columns}, id, locality, rider_id, stock_out, delivery_verified_addresses(detail, locality, verified_at), ${ROUND_DISPATCH_FIELDS}`).eq('active_date', date)
      .in('status', ROUND_ASSIGNABLE_STATUSES).not('rider_id', 'is', null).not('no_stock', 'is', true)
    if (contractorId) query = query.eq('contractor_id', contractorId)
    if (riderId) query = query.eq('rider_id', riderId)
    const { data, error } = await query.order('id').range(from, to)
    return { data: data as unknown as (T & RoundDispatchOrder & AddressCandidate)[] | null, error }
  })
  return date < muToday() ? rows : checkedDispatchRows(db, rows.filter(canDispatchOrder), date)
}

/** Who is asking, and which contractor's riders they may see: null = every rider (store roles). */
async function scope() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, approved, contractor_id').eq('id', user.id).single()
  if (!profile || (!profile.approved && profile.role !== 'admin') || user.email?.toLowerCase() === 'ai-agent@akmez.system') return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  if (STORE_ROLES.includes(profile.role)) return { db, userId: user.id, contractorId: null as string | null }
  if (profile.role !== 'contractor') return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  const { data: own } = await db.from('contractors').select('id').eq('profile_id', user.id).maybeSingle()
  const contractorId = (own?.id as string | undefined) ?? (profile.contractor_id as string | null)
  if (!contractorId) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  return { db, userId: user.id, contractorId }
}

/** Each rider's round for a day as an ordered list of regions, with the check and print state. */
export async function GET(request: Request) {
  const s = await scope()
  if ('error' in s) return s.error
  const { db } = s
  const url = new URL(request.url)
  const date = isDate(url.searchParams.get('date')) ? url.searchParams.get('date')! : muToday()
  const contractorId = s.contractorId ?? url.searchParams.get('contractor')
  let list: RouteDelivery[]
  try {
    list = await roundRows<RouteDelivery>(db, date, 'customer_name, address_pin_recheck, rte, qty, products, riders(name), contractors(name)', contractorId)
  } catch {
    return NextResponse.json({ error: 'Could not load the routes' }, { status: 500 })
  }
  const nameOf = (v: Named) => (Array.isArray(v) ? v[0]?.name : v?.name) ?? ''
  const label = dayLabels(list)
  const riderIds = [...new Set(list.map((r) => r.rider_id))]

  const [{ data: saved }, { data: issues }] = riderIds.length
    ? await Promise.all([
        db.from('rider_route_orders').select('rider_id, stops, checked_at, checked_by').eq('sheet_date', date).in('rider_id', riderIds),
        db.from('rider_sheet_issues').select('rider_id, issued_at').eq('sheet_date', date).in('rider_id', riderIds).order('issued_at', { ascending: false }),
      ])
    : [{ data: [] }, { data: [] }]
  const savedBy = new Map((saved ?? []).map((r) => [r.rider_id as string, r]))
  const printedAt = new Map<string, string>()
  for (const i of issues ?? []) if (!printedAt.has(i.rider_id as string)) printedAt.set(i.rider_id as string, i.issued_at as string)
  const checkerIds = [...new Set((saved ?? []).map((r) => r.checked_by as string | null).filter((v): v is string => Boolean(v)))]
  const { data: checkers } = checkerIds.length ? await db.from('profiles').select('id, name').in('id', checkerIds) : { data: [] }
  const checkerName = new Map((checkers ?? []).map((p) => [p.id as string, (p.name as string | null) ?? '']))

  const riders = riderIds.map((riderId) => {
    const mine = list.filter((r) => r.rider_id === riderId)
    const standard = standardStops(mine)
    const row = savedBy.get(riderId)
    const savedStops = row && Array.isArray(row.stops) ? (row.stops as string[]) : null
    const order = savedStops ? mergeStops(savedStops, standard) : standard
    const known = new Set(savedStops ?? [])
    const stops = order.map((key) => {
      const here = mine.filter((r) => stopKey(r.locality) === key)
      return {
        key,
        locality: here[0]?.locality?.trim() || 'No region',
        rte: here[0]?.rte ?? null,
        orders: here.length,
        units: here.reduce((n, r) => n + Number(r.qty ?? 1), 0),
        addedSinceCheck: Boolean(savedStops) && !known.has(key),
        clients: here
          .map((r) => ({ id: r.id, name: r.customer_name ?? '', product: label(r.products) || (r.products ?? ''), qty: Number(r.qty ?? 1), address: verifiedAddress(r)?.detail ?? null, pinRecheck: !!r.address_pin_recheck }))
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
      }
    })
    return {
      riderId,
      rider: nameOf(mine[0]?.riders) || 'Rider',
      contractor: nameOf(mine[0]?.contractors),
      orders: mine.length,
      units: mine.reduce((n, r) => n + Number(r.qty ?? 1), 0),
      stops,
      standard,
      checkedAt: (row?.checked_at as string | undefined) ?? null,
      checkedBy: row?.checked_by ? checkerName.get(row.checked_by as string) || null : null,
      printedAt: printedAt.get(riderId) ?? null,
    }
  }).sort((a, b) => a.rider.localeCompare(b.rider))

  return NextResponse.json({ date, editable: date >= muToday(), allowAI: !s.contractorId, riders }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(request: Request) {
  const s = await scope()
  if ('error' in s) return s.error
  const { db, userId } = s
  const body = (await request.json().catch(() => null)) as { date?: unknown; riderId?: unknown; stops?: unknown; reset?: unknown; action?: unknown } | null
  if (!body || !isDate(body.date) || !isUuid(body.riderId)) return NextResponse.json({ error: 'Missing day or rider' }, { status: 400 })
  const { date, riderId } = body
  if (body.date < muToday()) return NextResponse.json({ error: 'That day is closed' }, { status: 409 })

  const { data: rider } = await db.from('riders').select('id, contractor_id').eq('id', riderId).maybeSingle()
  if (!rider) return NextResponse.json({ error: 'Rider not found' }, { status: 404 })
  if (s.contractorId && rider.contractor_id !== s.contractorId) return NextResponse.json({ error: 'Not your rider' }, { status: 403 })

  const ai = body.action === 'openai'
  if (ai && s.contractorId) return NextResponse.json({ error: 'Store access required' }, { status: 403 })
  const guessing = ai || body.action === 'guess'
  if (!guessing && body.action !== undefined) return NextResponse.json({ error: 'Refresh Route Check and try again' }, { status: 400 })
  if (!guessing && body.reset === true) {
    const { error } = await db.from('rider_route_orders').delete().eq('sheet_date', date).eq('rider_id', riderId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  let rows: { locality: string | null; rte: string | null }[]
  try {
    rows = await roundRows<(typeof rows)[number]>(db, date, 'rte', s.contractorId, riderId)
  } catch {
    return NextResponse.json({ error: 'Could not load this rider’s regions' }, { status: 500 })
  }
  const standard = standardStops(rows)

  if (ai) {
    if (standard.length < 2 || standard.length > 50) return NextResponse.json({ error: 'Choose a route with 2–50 regions.' }, { status: 422 })
    if (!process.env.OPENAI_API_KEY) return NextResponse.json({ error: 'OpenAI is unavailable. Try Guess route.' }, { status: 503 })
    try {
      const [places, slots] = await Promise.all([
        db.from('localities').select('id,name'),
        db.from('locality_time_windows').select('locality_id,start_time'),
      ])
      if (places.error || slots.error) throw new Error('Time windows unavailable')
      const starts = new Map(slots.data.map(slot => [slot.locality_id, slot.start_time]))
      const windows = new Map<string, string>()
      for (const place of places.data) {
        const time = starts.get(place.id)
        if (typeof time === 'string') windows.set(stopKey(place.name), time)
      }
      const brief = routeBrief(standard, rows, windows)
      const stops = await suggestRoute(standard, brief)
      return NextResponse.json({ stops, missing: brief.regions.filter(region => !region.name).length }, { headers: { 'Cache-Control': 'no-store' } })
    } catch {
      return NextResponse.json({ error: 'OpenAI could not suggest a complete route. Try again or use Guess route.' }, { status: 502 })
    }
  }

  if (guessing) {
    try {
      if (!process.env.OPENROUTESERVICE_API_KEY?.trim()) {
        return NextResponse.json(distanceDraft(standard), { headers: { 'Cache-Control': 'no-store' } })
      }
      const stops = await guessRoute(standard, process.env.OPENROUTESERVICE_API_KEY)
      return NextResponse.json({ stops }, { headers: { 'Cache-Control': 'no-store' } })
    } catch (error) {
      if (error instanceof RouteGuessError) return NextResponse.json({ error: error.message }, { status: error.status })
      return NextResponse.json({ error: 'The road service is not responding. Keep the current order or try again.' }, { status: 502 })
    }
  }

  if (!standard.length || !sameStopSet(standard, body.stops)) {
    return NextResponse.json({ error: 'The rider’s regions have changed. Refresh the route and check it again.' }, { status: 409 })
  }
  const { error } = await db
    .from('rider_route_orders')
    .upsert({ sheet_date: date, rider_id: riderId, stops: body.stops, checked_by: userId, checked_at: new Date().toISOString() }, { onConflict: 'sheet_date,rider_id' })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
