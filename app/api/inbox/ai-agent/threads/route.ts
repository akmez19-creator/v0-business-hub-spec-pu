import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { AI_AGENT_BUSINESSES, AiAgentError, capRemaining, type AiLiveMap, type InboxAiView } from '@/lib/inbox-ai-agent/contract'
import { countDrafts, latestRuns, loadConfigs, mauritiusDayStartIso, recentThreadSignals } from '@/lib/inbox-ai-agent/store'
import { recentFollowupSignals } from '@/lib/inbox-autopilot/followup-signals'

export const dynamic = 'force-dynamic'

const INBOX_ROLES = ['admin', 'manager', 'marketing_agent', 'marketing_back_office', 'marketing_front_office']
const SIGNAL_WINDOW_MS = 48 * 60 * 60_000
const headers = { 'Cache-Control': 'no-store' }
const NO_CHANNELS = { messenger: false, whatsapp: false, comment: false } as const

/**
 * The inbox's view of the AI Agent: which threads it held (and why), which
 * messages it sent, over the last 48h - plus where it is live and when it last
 * ran, so the queue can give it first go at fresh messages (lib/inbox-ai-agent/
 * ai-first.ts). Every inbox user may read it; it carries no transcript, only
 * the AI's own verdicts and switches.
 */
export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401, headers })
  const { data: profile } = await supabase.from('profiles').select('role, approved').eq('id', user.id).single()
  if (!profile || !INBOX_ROLES.includes(String(profile.role)) || profile.approved !== true) return NextResponse.json({ error: 'Not allowed' }, { status: 403, headers })
  try {
    const [configs, signals, runs, followups] = await Promise.all([
      loadConfigs(),
      recentThreadSignals(new Date(Date.now() - SIGNAL_WINDOW_MS).toISOString()),
      latestRuns(1),
      // The re-attack chips are a nicety: the AI signals must still arrive when the ledger is down.
      recentFollowupSignals().catch((e: unknown) => { console.error('[ai-agent threads] followup signals', e); return undefined }),
    ])
    const active = Object.values(configs).some((c) => c.mode !== 'off')
    const live = {} as AiLiveMap
    const now = Date.now()
    for (const b of AI_AGENT_BUSINESSES) {
      const c = configs[b.code]
      const isLive = c.mode === 'live'
      // The runtime's own cap arithmetic (lib/inbox-ai-agent/runtime.ts), so the
      // inbox hands leads over the moment the AI starts skipping them.
      const [hour, day] = isLive
        ? await Promise.all([countDrafts(b.code, new Date(now - 3_600_000).toISOString()), countDrafts(b.code, mauritiusDayStartIso(new Date(now)))])
        : [0, 0]
      live[b.code] = {
        channels: isLive ? c.channels : { ...NO_CHANNELS },
        handsOffMs: c.handsOffMinutes * 60_000,
        capped: isLive && Math.min(capRemaining(c.maxPerHour, hour), capRemaining(c.maxPerDay, day)) <= 0,
      }
    }
    const view: InboxAiView = { active, live, lastPassAt: runs[0]?.startedAt ?? null, ...signals, ...(followups ? { followups } : {}) }
    return NextResponse.json(view, { headers })
  } catch (error) {
    const known = error instanceof AiAgentError
    return NextResponse.json({ error: known ? error.code : 'AI agent signals unavailable' }, { status: known ? error.status : 503, headers })
  }
}
