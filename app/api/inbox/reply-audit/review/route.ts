import { NextResponse } from 'next/server'
import { requireAiAdmin } from '@/lib/mega-ai/management'
import { generateAdviceReport, reviewPendingAudits } from '@/lib/inbox/reply-review-store'
import { describeStandbySkip, standbyTiersOf } from '@/lib/ai/standby'

export const maxDuration = 300

const PERIODS = [1, 3, 7, 14, 30]

/**
 * On-demand AI review of the AI vs Agents page. `review` explains the next
 * batch of unreviewed sends in the period; `advice` turns the period's
 * reviews into a stored action plan. Approved admins only.
 */
export async function POST(request: Request) {
  const auth = await requireAiAdmin()
  if ('error' in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
  const { user } = auth

  let body: { action?: string; days?: number; agent?: string | null }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 })
  }
  const days = PERIODS.includes(Number(body.days)) ? Number(body.days) : 3
  const agent = typeof body.agent === 'string' && body.agent ? body.agent : null
  const toIso = new Date().toISOString()
  const fromIso = new Date(Date.now() - days * 86_400_000).toISOString()

  try {
    if (body.action === 'review') {
      const run = await reviewPendingAudits({ fromIso, toIso, userId: agent })
      return NextResponse.json({ ok: true, ...run })
    }
    if (body.action === 'advice') {
      const report = await generateAdviceReport({ fromIso, toIso, userId: agent, createdBy: user.id })
      return NextResponse.json({ ok: true, report })
    }
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  } catch (err) {
    const tiers = standbyTiersOf(err)
    const message = tiers ? tiers.map(describeStandbySkip).join('; ') : err instanceof Error ? err.message : 'Review failed'
    console.error('[reply-review] failed:', message)
    return NextResponse.json({ error: message }, { status: 502 })
  }
}
