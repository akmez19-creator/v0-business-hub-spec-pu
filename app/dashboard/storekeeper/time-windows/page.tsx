import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { SYSTEM_LIVE_FROM } from '@/lib/business-date'
import { IDEAL_DAY_ORDERS, hhmm, runOrder } from '@/lib/time-windows'
import { TimeWindowsContent, type RouteWindows } from '@/components/storekeeper/time-windows-content'

export const metadata = { title: 'Delivery time windows | AKMEZ Business Hub' }

/**
 * Storekeeper > Time windows. Every locality of a route gets a 3-hour window in the rider's run order, sized on
 * the ideal 600-order day. The agent reads it on the confirmation call ("the rider passes between 12pm and 3pm").
 */
export default async function TimeWindowsPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) redirect('/dashboard')

  const [{ data: routes }, { data: localities }, { data: windows }] = await Promise.all([
    db.from('delivery_routes').select('id, name, sort_order').eq('is_active', true).order('sort_order'),
    db.from('localities').select('id, name, route_code, route_id').eq('is_active', true).not('route_id', 'is', null).limit(2000),
    db.from('locality_time_windows').select('locality_id, start_time').limit(2000),
  ])
  // Paged: the API returns at most 1000 rows per request.
  const volume: { locality: string | null }[] = []
  for (let from = 0; from < 50000; from += 1000) {
    const { data: page } = await db.from('deliveries').select('locality').gte('active_date', SYSTEM_LIVE_FROM).neq('status', 'cancelled').order('id').range(from, from + 999)
    volume.push(...(page ?? []))
    if (!page || page.length < 1000) break
  }

  // How the live days so far spread over the localities, scaled to the ideal 600-order day.
  const counts = new Map<string, number>()
  for (const d of volume) {
    const k = String(d.locality ?? '').trim().toLowerCase()
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  const routed = new Set((localities ?? []).map((l) => l.name.trim().toLowerCase()))
  const totalRouted = [...counts.entries()].filter(([k]) => routed.has(k)).reduce((n, [, v]) => n + v, 0)
  const scale = totalRouted > 0 ? IDEAL_DAY_ORDERS / totalRouted : 0
  const startOf = new Map((windows ?? []).map((w) => [w.locality_id as string, hhmm(w.start_time as string)]))

  const data: RouteWindows[] = (routes ?? [])
    .map((r) => ({
      routeId: r.id as string,
      name: r.name as string,
      stops: runOrder((localities ?? []).filter((l) => l.route_id === r.id) as { id: string; name: string; route_code: string | null }[]).map((l) => ({
        localityId: l.id,
        name: l.name,
        code: l.route_code,
        orders: Math.round((counts.get(l.name.trim().toLowerCase()) ?? 0) * scale * 10) / 10,
        start: startOf.get(l.id) ?? null,
      })),
    }))
    .filter((r) => r.stops.length > 0)

  return <TimeWindowsContent routes={data} />
}
