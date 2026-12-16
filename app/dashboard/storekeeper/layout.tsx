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

  return (
    <StorekeeperMobileLayout
      profile={{ id: profile.id, name: profile.name, email: profile.email, avatarUrl: profile.avatar_url }}
    >
      {children}
    </StorekeeperMobileLayout>
  )
}
