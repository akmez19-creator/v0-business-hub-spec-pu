import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { DeliveriesTvWall } from '@/components/deliveries/deliveries-tv-wall'
import { CONFIRMATION_TV_ROLES } from '@/lib/confirmation-tv'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Operations TV | AKMEZ Business Hub' }

export default async function OperationsTvPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, approved').eq('id', user.id).single()
  if (!profile || (!profile.approved && profile.role !== 'admin')) redirect('/dashboard')

  const canSeeDeliveries = ['admin', 'manager', 'storekeeper'].includes(profile.role)
  const canSeeCalls = CONFIRMATION_TV_ROLES.includes(profile.role)
  if (!canSeeDeliveries && !canSeeCalls) redirect('/dashboard')

  const exitHref = profile.role === 'storekeeper' ? '/dashboard/storekeeper'
    : canSeeDeliveries ? '/dashboard/deliveries' : '/dashboard/inbox/confirmations'
  return <DeliveriesTvWall exitHref={exitHref} canSeeDeliveries={canSeeDeliveries} canSeeCalls={canSeeCalls} />
}
