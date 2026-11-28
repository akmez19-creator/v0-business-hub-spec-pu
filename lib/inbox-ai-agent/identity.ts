import 'server-only'
import { createAdminClient } from '@/lib/supabase/server'
import { AI_AGENT_EMAIL, AI_AGENT_NAME, AiAgentError } from './contract'

export type AiAgentIdentity = { userId: string; email: string; name: string }

let cached: AiAgentIdentity | null = null

/**
 * The AI agent's own account, created once and reused. `handle_new_user` turns
 * the auth row into a profile (role marketing_agent, approved false); the
 * service role then approves it, which the profile_privilege_guard allows for
 * the trusted server path. Idempotent: a second call finds the profile by email.
 */
export async function ensureAiAgentUser(): Promise<AiAgentIdentity> {
  if (cached) return cached
  const db = createAdminClient()
  const { data: existing, error: lookupError } = await db.from('profiles').select('id, email, name, role, approved').eq('email', AI_AGENT_EMAIL).maybeSingle()
  if (lookupError) throw new AiAgentError(`identity_lookup_failed: ${lookupError.message}`, 503)
  if (existing) {
    if (existing.approved !== true || existing.name !== AI_AGENT_NAME) {
      const { error } = await db.from('profiles').update({ approved: true, name: AI_AGENT_NAME }).eq('id', existing.id)
      if (error) throw new AiAgentError(`identity_approve_failed: ${error.message}`, 503)
    }
    cached = { userId: existing.id, email: AI_AGENT_EMAIL, name: AI_AGENT_NAME }
    return cached
  }
  const { data: created, error } = await db.auth.admin.createUser({
    email: AI_AGENT_EMAIL,
    email_confirm: true,
    user_metadata: { role: 'marketing_agent', name: AI_AGENT_NAME },
  })
  if (error || !created.user) throw new AiAgentError(`identity_create_failed: ${error?.message ?? 'no user'}`, 503)
  // The trigger inserted the profile; approve it so the inbox routes accept the session.
  const { error: approveError } = await db.from('profiles').update({ approved: true, name: AI_AGENT_NAME, role: 'marketing_agent' }).eq('id', created.user.id)
  if (approveError) throw new AiAgentError(`identity_approve_failed: ${approveError.message}`, 503)
  cached = { userId: created.user.id, email: AI_AGENT_EMAIL, name: AI_AGENT_NAME }
  return cached
}

/** The AI agent's user id when it exists, without creating it (for pages that only read). */
export async function aiAgentUserId(): Promise<string | null> {
  if (cached) return cached.userId
  const db = createAdminClient()
  const { data } = await db.from('profiles').select('id').eq('email', AI_AGENT_EMAIL).maybeSingle()
  return data?.id ?? null
}

export async function isAiAgent(userId: string): Promise<boolean> {
  const id = await aiAgentUserId()
  return Boolean(id) && id === userId
}
