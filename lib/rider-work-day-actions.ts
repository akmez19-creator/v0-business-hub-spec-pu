'use server'

import { revalidatePath } from 'next/cache'
import { createClient, createAdminClient } from '@/lib/supabase/server'

export type WorkDayStatus = 'present' | 'half_day' | 'absent'

/**
 * A contractor records a PER-DAY rider's day: present / half day / absent, plus an optional adjustment for that
 * day (bonus +, deduction -) with a note. Pay for the day = rate (full) or rate/2 (half) + adjustment.
 */
export async function setRiderWorkDay(input: { riderId: string; date: string; status: WorkDayStatus; adjustment?: number; note?: string }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return { error: 'Bad date' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, contractor_id').eq('id', user.id).single()
  const { data: rider } = await db.from('riders').select('id, contractor_id').eq('id', input.riderId).single()
  if (!rider) return { error: 'Rider not found' }
  if (!['admin', 'manager'].includes(profile?.role ?? '')) {
    const { data: own } = await db.from('contractors').select('id').eq('profile_id', user.id).maybeSingle()
    const mine = own?.id ?? profile?.contractor_id
    if (!mine || rider.contractor_id !== mine) return { error: 'Not your rider' }
  }
  const adjustment = Number.isFinite(Number(input.adjustment)) ? Math.round(Number(input.adjustment) * 100) / 100 : 0
  const { error } = await db.from('rider_work_days').upsert(
    { rider_id: input.riderId, work_date: input.date, status: input.status, adjustment_amount: adjustment, adjustment_note: input.note?.trim() || null, recorded_by: user.id, updated_at: new Date().toISOString() },
    { onConflict: 'rider_id,work_date' },
  )
  if (error) return { error: error.message }
  for (const p of ['/dashboard/contractors/riders', '/dashboard/contractors/earnings', '/dashboard/contractors/accounting', '/dashboard/riders/earnings']) revalidatePath(p)
  return { success: true }
}
