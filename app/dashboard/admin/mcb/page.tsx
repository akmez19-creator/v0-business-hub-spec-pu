import { redirect } from 'next/navigation'
import { canOpenMcb } from '@/lib/mcb-access'
import { createClient } from '@/lib/supabase/server'
import { McbPanel } from './mcb-panel'

export const metadata = { title: 'MCB Internet Banking | Made by Moris', robots: { index: false, follow: false } }

export default async function McbPage() {
  const db = await createClient()
  const { data: { user }, error: authError } = await db.auth.getUser()
  if (authError || !user) redirect('/auth/login')

  const { data: profile, error } = await db.from('profiles')
    .select('role,approved').eq('id', user.id).maybeSingle()
  if (error || !(await canOpenMcb(profile))) redirect('/dashboard')

  return <McbPanel key={user.id} />
}
