import 'server-only'
import { createServerClient } from '@supabase/ssr'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/server'
import { AiAgentError } from './contract'

export type AgentSession = {
  userId: string
  accessToken: string
  /** `Cookie` header value carrying the session exactly as @supabase/ssr serialises it. */
  cookieHeader: string
  expiresAt: number
}

/**
 * A real Supabase session for the AI agent, with no password anywhere: the
 * admin API mints a magic-link token hash, the anon client verifies it, and
 * @supabase/ssr's own server client writes the `sb-*-auth-token` cookies the
 * middleware and every route read. We only capture what the library sets.
 */
export async function mintAgentSession(email: string): Promise<AgentSession> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  const admin = createAdminClient()
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  if (linkError || !link?.properties?.hashed_token) throw new AiAgentError(`session_link_failed: ${linkError?.message ?? 'no token'}`, 503)

  const anon = createSupabaseClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })
  const { data: verified, error: verifyError } = await anon.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: 'magiclink' })
  if (verifyError || !verified.session || !verified.user) throw new AiAgentError(`session_verify_failed: ${verifyError?.message ?? 'no session'}`, 503)

  const jar = new Map<string, string>()
  const ssr = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => { for (const c of cookies) { if (c.value) jar.set(c.name, c.value); else jar.delete(c.name) } },
    },
  })
  const { error: setError } = await ssr.auth.setSession({ access_token: verified.session.access_token, refresh_token: verified.session.refresh_token })
  if (setError) throw new AiAgentError(`session_cookie_failed: ${setError.message}`, 503)
  if (!jar.size) throw new AiAgentError('session_cookie_failed: the ssr client set no cookie', 503)

  return {
    userId: verified.user.id,
    accessToken: verified.session.access_token,
    cookieHeader: [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; '),
    expiresAt: (verified.session.expires_at ?? Math.floor(Date.now() / 1000) + 3600) * 1000,
  }
}

/** Where the agent's HTTP calls go: production's own URL, the dev server from the sandbox. */
export function agentBaseUrl(): string {
  const explicit = process.env.AI_AGENT_BASE_URL?.trim()
  if (explicit) return explicit.replace(/\/$/, '')
  if (process.env.VERCEL_ENV === 'production') {
    const site = process.env.NEXT_PUBLIC_SITE_URL?.trim() || process.env.NEXT_PUBLIC_APP_URL?.trim()
    if (site) return site.replace(/\/$/, '')
    if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
  }
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`
  return `http://localhost:${process.env.PORT ?? 3000}`
}
