import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { setReplyAuditsSolved } from '@/lib/inbox/reply-audit-store'
import { solvePlanAction, type PlanItem } from '@/lib/inbox/reply-review-store'

const ALLOWED = ['admin', 'manager']
const MAX_IDS = 50
const MAX_NOTE = 300

/**
 * Mark audited sends as solved, or reopen them, from the AI vs Agents page.
 * Two shapes: `{ ids, solved, note? }` for one card, or
 * `{ reportId, action, solved }` for a whole plan item - an action index, or
 * "coaching" for the plan's agent-habit lines. The server works out which
 * sends the item covers, so the count can never be stale.
 * Admin and manager only; the solver is the session user, never the body.
 */
export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })
  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !ALLOWED.includes(profile.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })

  let body: { ids?: unknown; solved?: unknown; note?: unknown; reportId?: unknown; action?: unknown }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 })
  }
  if (typeof body.solved !== 'boolean') return NextResponse.json({ error: '"solved" must be true or false' }, { status: 400 })

  try {
    if (body.reportId !== undefined || body.action !== undefined) {
      const reportId = Number(body.reportId)
      const item: PlanItem | null = body.action === 'coaching' ? 'coaching' : Number.isInteger(body.action) && (body.action as number) >= 0 ? (body.action as number) : null
      if (!Number.isInteger(reportId) || reportId <= 0 || item === null) {
        return NextResponse.json({ error: 'Pass the plan id and the action index or "coaching"' }, { status: 400 })
      }
      const result = await solvePlanAction({ reportId, item, solved: body.solved, userId: user.id })
      return NextResponse.json({ ok: true, updated: result.updated })
    }

    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is number => Number.isInteger(id) && (id as number) > 0) : []
    if (!ids.length || ids.length > MAX_IDS) return NextResponse.json({ error: `Pass 1-${MAX_IDS} send ids` }, { status: 400 })
    const note = typeof body.note === 'string' ? body.note.slice(0, MAX_NOTE) : null
    const updated = await setReplyAuditsSolved({ ids, solved: body.solved, userId: user.id, note })
    return NextResponse.json({ ok: true, updated })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Update failed'
    console.error('[reply-audit] solve failed:', message)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
