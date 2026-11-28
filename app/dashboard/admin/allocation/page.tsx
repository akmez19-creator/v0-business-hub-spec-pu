import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { fetchAll } from '@/lib/supabase/fetch-all'
import { todayInMauritius } from '@/lib/business-date'
import { isYmd, nextWorkingDay, workingDays } from '@/lib/allocation/week'
import { AllocationContent } from '@/components/allocation/allocation-content'
import type { AllocContractor, AllocRegion, AllocRoute, DayOverride, OrderCounts } from '@/components/allocation/types'
import { regionKey } from '@/components/allocation/types'

export default async function AllocationPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; week?: string }>
}) {
  const supabase = await createClient()
  const adminDb = createAdminClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login?next=/dashboard/admin/allocation')

  const { data: profile } = await adminDb.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['admin', 'manager'].includes(profile.role)) redirect('/dashboard')

  const { from, week } = await searchParams
  const today = todayInMauritius()
  // `week` is the old bookmarkable param; honour it as a start date.
  const start = nextWorkingDay(isYmd(from) ? from : isYmd(week) ? week : today)
  const days = workingDays(start)
  const firstDay = days[0]
  const lastDay = days[days.length - 1]

  const [contractors, routes, regions, overrides, orders] = await Promise.all([
    adminDb.from('contractors').select('id, name').eq('is_active', true).order('name')
      .then(({ data, error }) => { if (error) throw new Error(error.message); return (data ?? []) as AllocContractor[] }),
    adminDb.from('delivery_routes').select('id, name').eq('is_active', true).order('sort_order').order('name')
      .then(({ data, error }) => { if (error) throw new Error(error.message); return (data ?? []) as AllocRoute[] }),
    fetchAll<AllocRegion>((from, to) =>
      adminDb.from('localities').select('id, name, district, route_code, route_id, contractor_id')
        .eq('is_active', true).order('name').order('id').range(from, to)),
    adminDb.from('region_day_assignments').select('place_date, locality_id, contractor_id')
      .gte('place_date', firstDay).lte('place_date', lastDay)
      .then(({ data, error }) => { if (error) throw new Error(error.message); return (data ?? []) as DayOverride[] }),
    fetchAll<{ locality: string | null; contractor_id: string | null; active_date: string }>((from, to) =>
      adminDb.from('deliveries').select('locality, contractor_id, active_date')
        .gte('active_date', firstDay).lte('active_date', lastDay)
        .neq('status', 'cancelled')
        .order('active_date').order('id').range(from, to)),
  ])

  const counts: OrderCounts = { byContractorDay: {}, byRegionDay: {}, unassignedByDay: {} }
  for (const o of orders) {
    const date = String(o.active_date).slice(0, 10)
    if (o.contractor_id) {
      const k = `${o.contractor_id}|${date}`
      counts.byContractorDay[k] = (counts.byContractorDay[k] ?? 0) + 1
    } else {
      counts.unassignedByDay[date] = (counts.unassignedByDay[date] ?? 0) + 1
    }
    if (o.locality) {
      const k = `${regionKey(o.locality)}|${date}`
      counts.byRegionDay[k] = (counts.byRegionDay[k] ?? 0) + 1
    }
  }

  return (
    <AllocationContent
      start={firstDay}
      today={today}
      contractors={contractors}
      routes={routes}
      regions={regions}
      overrides={overrides}
      counts={counts}
    />
  )
}
