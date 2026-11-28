'use server'

import { revalidatePath } from 'next/cache'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { START_TIMES, endOf } from '@/lib/time-windows'

const ROLES = ['storekeeper', 'admin', 'manager']

/** Save the windows of some localities. `start: null` removes the window (the locality has no promised time). */
export async function saveLocalityWindows(rows: { localityId: string; start: string | null }[]) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not signed in' }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !ROLES.includes(profile.role)) return { error: 'Only the storekeeper or an admin can set time windows' }
  if (!Array.isArray(rows) || rows.length > 600) return { error: 'Nothing to save' }

  const ok = rows.filter((r) => typeof r.localityId === 'string' && /^[0-9a-f-]{36}$/i.test(r.localityId))
  const now = new Date().toISOString()
  const set = ok.filter((r) => r.start && START_TIMES.includes(r.start))
  const cleared = ok.filter((r) => r.start === null).map((r) => r.localityId)
  if (set.length) {
    const { error } = await db.from('locality_time_windows').upsert(
      set.map((r) => ({ locality_id: r.localityId, start_time: r.start, end_time: endOf(r.start!), updated_by: user.id, updated_at: now })),
      { onConflict: 'locality_id' },
    )
    if (error) return { error: error.message }
  }
  if (cleared.length) {
    const { error } = await db.from('locality_time_windows').delete().in('locality_id', cleared)
    if (error) return { error: error.message }
  }
  revalidatePath('/dashboard/storekeeper/time-windows')
  revalidatePath('/dashboard/inbox/confirmations')
  return { success: true, saved: set.length, cleared: cleared.length }
}
