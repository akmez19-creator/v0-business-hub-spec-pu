import { createClient, createAdminClient } from '@/lib/supabase/server'
import { canReadIntelligence, IntelligenceAccessError } from './guards'

export async function requireIntelligenceAccess(adminOnly = false) {
  const client = await createClient()
  const { data: { user }, error } = await client.auth.getUser()
  if (error && (error.status === 429 || (error.status ?? 0) >= 500)) {
    throw new IntelligenceAccessError(503, 'Sign-in verification is temporarily unavailable.')
  }
  if (error || !user) throw new IntelligenceAccessError(401, 'Sign in to view Ad Intelligence.')
  const { data: profile, error: profileError } = await client.from('profiles')
    .select('role,approved').eq('id', user.id).maybeSingle()
  if (profileError) throw new IntelligenceAccessError(503, 'Your account permissions could not be verified. Please retry.')
  if (!canReadIntelligence(profile) || adminOnly && profile?.role !== 'admin') {
    throw new IntelligenceAccessError(403, adminOnly
      ? 'Only an administrator can advance collection.'
      : 'Ad Intelligence is available to administrators and approved managers.')
  }
  return { userId: user.id, role: profile!.role as 'admin' | 'manager' }
}

export function intelligenceDatabase() {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || !process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()) {
    throw new IntelligenceAccessError(503, 'The Ad Intelligence database connection is not configured.')
  }
  return createAdminClient()
}
