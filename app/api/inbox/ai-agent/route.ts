import { NextResponse } from 'next/server'
import { canManageAi } from '@/lib/mega-ai/management'
import { createClient } from '@/lib/supabase/server'
import { AiAgentError, isBusinessCode, validateConfigPatch } from '@/lib/inbox-ai-agent/contract'
import { flagAction, getAction, killAll, loadConfigs, pauseThread, resumeThread, saveConfig, touchPresence, unflagAction } from '@/lib/inbox-ai-agent/store'
import { loadConsoleData, parseConsoleFilters } from '@/lib/inbox-ai-agent/console-data'

export const dynamic = 'force-dynamic'

const INBOX_ROLES = ['admin', 'manager', 'marketing_agent', 'marketing_back_office', 'marketing_front_office']
const headers = { 'Cache-Control': 'no-store' }

async function whoAmI() {
  const supabase = await createClient()
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user?.id) return null
  const { data: profile, error: roleError } = await supabase.from('profiles').select('role, approved').eq('id', user.id).single()
  if (roleError || !profile) return null
  return { id: user.id, role: String(profile.role), approved: profile.approved === true, canManage: await canManageAi(user, profile) }
}

/**
 * GET: the page's data in one read - config per business, the last passes,
 * the feed (filters in the query string), the tiles over today and 7 days,
 * paused threads. POST: config, kill, pause/resume, flag/unflag, presence.
 */
export async function GET(request: Request) {
  const me = await whoAmI()
  if (!me) return NextResponse.json({ error: 'Not signed in' }, { status: 401, headers })
  if (!me.canManage) return NextResponse.json({ error: 'Not allowed' }, { status: 403, headers })
  try {
    const params = new URL(request.url).searchParams
    // One bounded timeline per thread. Only the admin console can read it.
    const historyKey = params.get('history')?.trim()
    const action = params.get('historyAction')
    if (historyKey || action !== null) {
      if ((historyKey?.length ?? 0) > 200 || (action !== null && (params.has('history') || !/^[1-9]\d{0,15}$/.test(action)))) {
        return NextResponse.json({ error: 'Bad history reference' }, { status: 400, headers })
      }
      const page = params.get('historyPage')
      const until = params.get('historyUntil')
      if ((page !== null && !/^\d{1,4}$/.test(page)) || (until !== null && !/^\d{1,15}$/.test(until))) {
        return NextResponse.json({ error: 'Bad history page' }, { status: 400, headers })
      }
      const { loadThreadHistory, historyPage } = await import('@/lib/inbox-ai-agent/thread-history')
      // On the case screen resolve the native conversation only after the
      // admin asks to see it. No customer identifiers in the page or URL.
      const key = action === null ? historyKey : await (await import('@/lib/mega-ai/case')).caseThread(me.id, action)
      if (!key) return NextResponse.json({ error: 'Conversation unavailable' }, { status: 404, headers })
      const history = await loadThreadHistory(key)
      if (page === null && action === null) return NextResponse.json(history, { headers })
      const result = historyPage(history, Number(page), until === null ? undefined : Number(until))
      return NextResponse.json(action === null ? result : { ...result, threadKey: undefined }, { headers })
    }
    return NextResponse.json(await loadConsoleData(parseConsoleFilters(params)), { headers })
  } catch (error) {
    const known = error instanceof AiAgentError
    return NextResponse.json({ error: known ? error.code : 'AI agent data unavailable' }, { status: known ? error.status : 503, headers })
  }
}

export async function POST(request: Request) {
  const me = await whoAmI()
  if (!me) return NextResponse.json({ error: 'Not signed in' }, { status: 401, headers })
  let body: Record<string, unknown>
  try { body = (await request.json()) as Record<string, unknown> } catch { return NextResponse.json({ error: 'Invalid body' }, { status: 400, headers }) }
  const action = body?.action
  try {
    // The heartbeat comes from every inbox user while they have a thread open.
    if (action === 'presence') {
      if (!INBOX_ROLES.includes(me.role) || !me.approved) return NextResponse.json({ error: 'Not allowed' }, { status: 403, headers })
      const threadKey = typeof body.threadKey === 'string' ? body.threadKey.slice(0, 200) : ''
      if (!threadKey) return NextResponse.json({ error: 'threadKey required' }, { status: 400, headers })
      await touchPresence(threadKey, me.id)
      return NextResponse.json({ ok: true }, { headers })
    }
    // Pausing a thread for the AI is an inbox action too (any agent may take a thread back).
    if (action === 'pause' || action === 'resume') {
      if (!INBOX_ROLES.includes(me.role) || !me.approved) return NextResponse.json({ error: 'Not allowed' }, { status: 403, headers })
      const threadKey = typeof body.threadKey === 'string' ? body.threadKey.slice(0, 200) : ''
      if (!threadKey) return NextResponse.json({ error: 'threadKey required' }, { status: 400, headers })
      if (action === 'pause') await pauseThread(threadKey, me.id, typeof body.note === 'string' ? body.note : null)
      else await resumeThread(threadKey)
      return NextResponse.json({ ok: true }, { headers })
    }

    if (!me.canManage) return NextResponse.json({ error: 'Not allowed' }, { status: 403, headers })
    if (action === 'config') {
      if (!isBusinessCode(body.business)) return NextResponse.json({ error: 'Unknown business' }, { status: 400, headers })
      const config = await saveConfig(body.business, validateConfigPatch(body.patch), me.id)
      return NextResponse.json({ ok: true, config }, { headers })
    }
    if (action === 'kill') {
      await killAll(me.id)
      return NextResponse.json({ ok: true, configs: await loadConfigs() }, { headers })
    }
    if (action === 'flag' || action === 'unflag') {
      const id = Number(body.id)
      if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: 'id required' }, { status: 400, headers })
      if (action === 'unflag') { await unflagAction(id); return NextResponse.json({ ok: true }, { headers }) }
      const row = await flagAction(id, me.id, typeof body.note === 'string' ? body.note : null)
      if (!row) return NextResponse.json({ error: 'Unknown action' }, { status: 404, headers })
      // Wrong means: hands off this customer until a person says otherwise.
      await pauseThread(row.threadKey, me.id, `Flagged wrong on the AI Agent page${row.flagNote ? `: ${row.flagNote}` : ''}`)
      return NextResponse.json({ ok: true, action: await getAction(id) }, { headers })
    }
    // "What do we do here?" reviews the latest 120 recorded events
    // and the same hold happening elsewhere, and answers in plain words. Analysis only.
    if (action === 'advise') {
      const threadKey = typeof body.threadKey === 'string' ? body.threadKey.slice(0, 200) : ''
      if (!threadKey) return NextResponse.json({ error: 'threadKey required' }, { status: 400, headers })
      const { adviseOnThread } = await import('@/lib/inbox-ai-agent/thread-advice')
      const advice = await adviseOnThread(threadKey, typeof body.customerName === 'string' ? body.customerName.slice(0, 120) : null)
      return NextResponse.json({ ok: true, advice }, { headers })
    }
    // After a gate fix, the customers silenced by a hold are still waiting. This
    // releases those held turns for ONE re-run through the full gate; the next
    // passes answer them. Each hold is released once and the verdict settles it.
    if (action === 'retry_held') {
      const { releaseHeldForRetry, RELEASABLE_HOLD_REASONS } = await import('@/lib/inbox-ai-agent/store')
      const reasons = typeof body.reason === 'string' && (RELEASABLE_HOLD_REASONS as readonly string[]).includes(body.reason) ? [body.reason] : RELEASABLE_HOLD_REASONS
      // Only turns still inside the reply window can be answered (WhatsApp closes at 24 h).
      const hours = Math.min(24, Math.max(1, Number(body.hours) || 24))
      const released = await releaseHeldForRetry({ reasons, sinceIso: new Date(Date.now() - hours * 3_600_000).toISOString(), userId: me.id })
      return NextResponse.json({ ok: true, released }, { headers })
    }
    if (action === 'run') {
      const { runAiAgentPass } = await import('@/lib/inbox-ai-agent/runtime')
      const summary = await runAiAgentPass('manual', { budgetMs: 50_000, limit: 10 })
      return NextResponse.json({ ok: true, summary }, { headers })
    }
    return NextResponse.json({ error: 'Unknown action' }, { status: 400, headers })
  } catch (error) {
    const known = error instanceof AiAgentError
    return NextResponse.json({ error: known ? error.code : error instanceof Error ? error.message : 'Failed' }, { status: known ? error.status : 503, headers })
  }
}

export const maxDuration = 60
