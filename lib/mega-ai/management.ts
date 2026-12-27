import 'server-only'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { createClient } from '@/lib/supabase/server'

type Identity = { id: string; app_metadata?: Record<string, unknown> }
type Profile = { role?: string | null; approved?: boolean | null }

// The caller must supply the authenticated user and their server-read profile.
// A phone view uses the profile of the account being viewed.
export async function canManageAi(user: Identity | null, profile: Profile | null): Promise<boolean> {
  return !!user?.id && profile?.role === 'admin' && profile.approved === true &&
    !user.app_metadata?.support_view && !(await phoneContext())
}

export async function requireAiAdmin() {
  const supabase = await createClient()
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user?.id) return { error: 'Not signed in', status: 401 as const }
  const { data: profile, error: roleError } = await supabase.from('profiles').select('role, approved').eq('id', user.id).single()
  if (roleError || !(await canManageAi(user, profile))) return { error: 'Not allowed', status: 403 as const }
  return { supabase, user }
}
