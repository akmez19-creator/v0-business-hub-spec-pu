'use server'

import { phoneContext } from '@/lib/admin-account-panel/server'
import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { ROLE_LABELS, type UserRole } from '@/lib/types'

export type LinkedAccount = { id: string; name: string | null; email: string; role: UserRole; roleLabel: string }

const HOME_BY_ROLE: Partial<Record<UserRole, string>> = {
  contractor: '/dashboard/contractors',
  rider: '/dashboard/riders',
  storekeeper: '/dashboard/storekeeper',
  supplier: '/supplier',
}

/**
 * The twin login of the signed-in person, if any. A link only counts when
 * BOTH profiles point at each other and the twin is approved, so a stray
 * `linked_profile_id` on one side can never grant access to another account.
 */
async function resolveLinked(): Promise<{ me: { id: string }; linked: LinkedAccount } | null> {
  if (await phoneContext()) return null
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const admin = createAdminClient()
  const { data: me } = await admin.from('profiles').select('id, linked_profile_id').eq('id', user.id).single()
  if (!me?.linked_profile_id) return null
  const { data: twin } = await admin
    .from('profiles')
    .select('id, name, email, role, approved, linked_profile_id')
    .eq('id', me.linked_profile_id)
    .single()
  if (!twin || !twin.approved || twin.linked_profile_id !== me.id || !twin.email) return null
  const role = twin.role as UserRole
  return { me: { id: me.id }, linked: { id: twin.id, name: twin.name, email: twin.email, role, roleLabel: ROLE_LABELS[role] ?? role } }
}

export async function getLinkedAccount(): Promise<LinkedAccount | null> {
  return (await resolveLinked())?.linked ?? null
}

/**
 * Sign the current person into their twin account without a password: a
 * magic-link token is minted server-side with the service role and consumed
 * immediately on the cookie-bound client, so nothing secret reaches the
 * browser. The previous session is dropped first.
 */
export async function switchToLinkedAccount(): Promise<{ error: string } | never> {
  const resolved = await resolveLinked()
  if (!resolved) return { error: 'No linked account for this login' }
  const { linked } = resolved

  const admin = createAdminClient()
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: 'magiclink', email: linked.email })
  const tokenHash = link?.properties?.hashed_token
  if (linkError || !tokenHash) return { error: 'Could not prepare the switch: ' + (linkError?.message ?? 'no token') }

  const supabase = await createClient()
  await supabase.auth.signOut({ scope: 'local' })
  const { error: verifyError } = await supabase.auth.verifyOtp({ type: 'magiclink', token_hash: tokenHash })
  if (verifyError) return { error: 'Could not sign in to the linked account: ' + verifyError.message }

  await admin.from('profiles').update({ last_login: new Date().toISOString() }).eq('id', linked.id)
  revalidatePath('/', 'layout')
  redirect(HOME_BY_ROLE[linked.role] ?? '/dashboard')
}
