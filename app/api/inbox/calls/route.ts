import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { CALL_OUTCOMES, nextRetryAt, type CallOutcome, type CallRecord } from '@/lib/inbox/call-list'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }

type Row = { thread_key: string; outcome: string; note: string | null; attempts: number; called_at: string; called_by: string | null; called_by_name: string | null; retry_at: string | null }

function present(row: Row): CallRecord {
  return { key: row.thread_key, outcome: row.outcome as CallOutcome, note: row.note, attempts: row.attempts, calledAt: row.called_at, calledBy: row.called_by, calledByName: row.called_by_name, retryAt: row.retry_at }
}

/** Every call recorded in the last 14 days, keyed by thread; the inbox merges them onto its rows. */
export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 })
  const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString()
  const { data, error } = await supabase
    .from('inbox_call_outcomes')
    .select('thread_key, outcome, note, attempts, called_at, called_by, called_by_name, retry_at')
    .gte('called_at', since)
    .order('called_at', { ascending: false })
    .limit(5000)
  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 })
  const calls: Record<string, CallRecord> = {}
  for (const row of (data ?? []) as Row[]) calls[row.thread_key] = present(row)
  return NextResponse.json({ success: true, calls }, { headers })
}

/**
 * Record how a call went. "No answer" on the same lead counts attempts up and
 * schedules the next day; "call back later" takes the agreed time; the rest
 * are final until the customer writes again.
 */
export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 })

  const body = (await request.json().catch(() => null)) as { key?: unknown; outcome?: unknown; note?: unknown; callbackAt?: unknown } | null
  const key = typeof body?.key === 'string' ? body.key.trim() : ''
  if (!key || key.length > 200) return NextResponse.json({ success: false, error: 'Missing thread key' }, { status: 400 })

  if (body?.outcome === null) {
    const { error } = await supabase.from('inbox_call_outcomes').delete().eq('thread_key', key)
    if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 })
    return NextResponse.json({ success: true, call: null })
  }

  const outcome = body?.outcome
  if (typeof outcome !== 'string' || !(CALL_OUTCOMES as readonly string[]).includes(outcome)) return NextResponse.json({ success: false, error: 'Unknown outcome' }, { status: 400 })
  const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 500) || null : null
  const callbackAt = typeof body?.callbackAt === 'string' ? body.callbackAt : null

  const [{ data: profile }, { data: previous }] = await Promise.all([
    supabase.from('profiles').select('name').eq('id', user.id).maybeSingle(),
    supabase.from('inbox_call_outcomes').select('outcome, attempts').eq('thread_key', key).maybeSingle(),
  ])
  const attempts = previous && previous.outcome === 'no-answer' && outcome === 'no-answer' ? Number(previous.attempts) + 1 : 1
  const row = {
    thread_key: key,
    outcome,
    note,
    attempts,
    called_at: new Date().toISOString(),
    called_by: user.id,
    called_by_name: (profile?.name as string | null) ?? user.email ?? null,
    retry_at: nextRetryAt(outcome as CallOutcome, Date.now(), callbackAt),
  }
  const { data, error } = await supabase.from('inbox_call_outcomes').upsert(row, { onConflict: 'thread_key' }).select('thread_key, outcome, note, attempts, called_at, called_by, called_by_name, retry_at').single()
  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 })
  return NextResponse.json({ success: true, call: present(data as Row) })
}
