'use server'

import { createClient } from '@/lib/supabase/server'
import { resolveMapsLink, type ResolvedMapsLink } from '@/lib/maps-link'

export async function resolveLocationLink(link: string): Promise<ResolvedMapsLink | { error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'Not authenticated' }
  if (!link || link.length > 2000) return { error: 'That link is not valid.' }
  return resolveMapsLink(link)
}
