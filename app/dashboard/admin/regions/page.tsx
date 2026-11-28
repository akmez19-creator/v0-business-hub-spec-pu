import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { fetchAll } from '@/lib/supabase/fetch-all'
import { RegionsView, type RegionRow } from '@/components/admin/regions-view'

export default async function AdminRegionsPage() {
  const supabase = await createClient()
  const adminDb = createAdminClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

  const { data: currentProfile } = await adminDb.from('profiles').select('role').eq('id', user.id).single()
  if (!currentProfile || !['admin', 'manager'].includes(currentProfile.role)) redirect('/dashboard')

  const localities = await fetchAll<{
    id: string
    name: string
    district: string | null
    route_code: string | null
    contractor: { name: string } | { name: string }[] | null
    route: { name: string; sort_order: number } | { name: string; sort_order: number }[] | null
  }>((from, to) =>
    adminDb
      .from('localities')
      .select('id, name, district, route_code, contractor:contractors(name), route:delivery_routes(name, sort_order)')
      .eq('is_active', true)
      .order('name')
      .order('id')
      .range(from, to),
  )

  const one = <T,>(v: T | T[] | null) => (Array.isArray(v) ? v[0] ?? null : v)

  const regions: RegionRow[] = localities.map((l) => ({
    id: l.id,
    name: l.name,
    district: l.district,
    route_code: l.route_code,
    route_name: one(l.route)?.name ?? null,
    route_order: one(l.route)?.sort_order ?? null,
    contractor_name: one(l.contractor)?.name ?? null,
  }))

  return <RegionsView regions={regions} />
}
