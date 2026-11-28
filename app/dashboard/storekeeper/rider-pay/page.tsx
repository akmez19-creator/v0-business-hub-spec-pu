import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { loadRiderPay, mondayOf } from '@/lib/rider-pay'
import { muToday } from '@/lib/business-date'
import { RiderPayContent } from '@/components/storekeeper/rider-pay-content'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Rider pay | AKMEZ Business Hub' }

/**
 * Storekeeper > Rider pay: what each rider is owed, WEEK BY WEEK (owner, 16 Nov: "payment is done by week").
 * Read-only; the figures come from lib/rider-pay.ts, the same rule Finance > Payments uses.
 */
export default async function RiderPayPage({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
  const params = await searchParams
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin'].includes(profile.role)) redirect('/dashboard')

  const pay = await loadRiderPay(db)
  const contractors = pay.contractors.filter((c) => c.orders > 0 || c.paidOut > 0)
  const weeks = [...new Set(contractors.flatMap((c) => c.payWeeks.map((w) => w.monday)))].sort((a, b) => b.localeCompare(a))
  // The week to pay is the last one that is over; while a week is still running it stays reachable with the arrows.
  const currentMonday = mondayOf(muToday())
  const requested = params.week && /^\d{4}-\d{2}-\d{2}$/.test(params.week) ? mondayOf(params.week) : null
  const week = requested && weeks.includes(requested) ? requested : weeks.find((w) => w < currentMonday) ?? weeks[0] ?? currentMonday

  return (
    <RiderPayContent
      contractors={contractors}
      weeks={weeks}
      week={week}
      currentMonday={currentMonday}
      liveFrom={pay.liveFrom}
      lastDay={pay.lastDay}
      unattributed={pay.unattributed}
    />
  )
}
