import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { loadRiderOrders } from '@/lib/rider-orders'
import { RiderMobileLayout } from '@/components/rider/mobile-layout'
import { OrdersContent } from '@/components/orders/orders-content'

export default async function RiderOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; status?: string }>
}) {
  const params = await searchParams
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single()

  if (!profile) redirect('/auth/login')

  const screen = await loadRiderOrders(supabase, profile, params)
  if (!screen) {
    return (
      <div className="flex items-center justify-center h-64">
        <p className="text-muted-foreground">Rider profile not found</p>
      </div>
    )
  }

  return (
    <RiderMobileLayout
      profile={profile}
      level={screen.level}
      xp={screen.xpInCurrentLevel}
      xpToNextLevel={50}
    >
      <div className="px-4 py-4">
        <OrdersContent
          deliveries={screen.deliveries}
          availableDates={screen.availableDates}
          selectedDate={screen.selectedDate}
          riders={screen.riders}
          statusCounts={screen.statusCounts}
          totalCount={screen.totalCount}
          customTemplates={screen.customTemplates}
          riderJuicePolicies={screen.riderJuicePolicies}
        />
      </div>
    </RiderMobileLayout>
  )
}
