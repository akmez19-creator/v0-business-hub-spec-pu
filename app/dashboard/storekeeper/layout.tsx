import { SYSTEM_LIVE_FROM } from '@/lib/business-date'
import React from 'react'
import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { StorekeeperMobileLayout } from '@/components/storekeeper/mobile-layout'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export default async function StorekeeperLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const supabase = await createClient()
  const adminDb = createAdminClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')

  const { data: profile } = await adminDb
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single()

  if (!profile || (profile.role !== 'storekeeper' && profile.role !== 'admin')) {
    redirect('/dashboard')
  }

  // Get pending cash total FROM SUMMARY VIEW (avoids 1000 row limit)
  const { data: cashSummary } = await adminDb
    .from('cash_collection_summary')
    .select('pending_cash')
    .gt('pending_count', 0)

  // Pending = cash still on the riders + shortages collected deliberately and not yet settled
  // ("Divesh returns it tonight"): the money is still owed, so it must not vanish from the chip.
  const { data: openShortages } = await adminDb
    .from('cash_collection_sessions')
    .select('shortage')
    .eq('status', 'short')
    .gt('shortage', 0)
  const totalOpenShortage = openShortages?.reduce((s, r) => s + Number(r.shortage || 0), 0) || 0
  const totalPendingCash = (cashSummary?.reduce((s, d) => s + Number(d.pending_cash || 0), 0) || 0) + totalOpenShortage

  // Header pill = units still to come BACK to the store tonight (same van logic as Returns), not "CMS rows ever".
  // Cheap approximation for the header: open CMS units since the live date + unverified hand-back lines.
  const [{ data: openCms }, { data: openLeft }] = await Promise.all([
    adminDb.from('deliveries').select('qty').eq('status', 'cms').not('stock_verified', 'is', true).gte('active_date', SYSTEM_LIVE_FROM),
    adminDb.from('return_collections').select('qty').eq('verified', false).gte('collection_date', SYSTEM_LIVE_FROM),
  ])
  const totalPendingReturns = (openCms ?? []).reduce((s, d) => s + Math.max(1, Number(d.qty) || 1), 0) + (openLeft ?? []).reduce((s, d) => s + Math.max(1, Number(d.qty) || 1), 0)

  return (
    <StorekeeperMobileLayout
      profile={{ id: profile.id, name: profile.name, email: profile.email, avatarUrl: profile.avatar_url }}
      pendingCash={totalPendingCash}
      pendingReturns={totalPendingReturns}
    >
      {children}
    </StorekeeperMobileLayout>
  )
}
