import { NextResponse } from 'next/server'
import { cronAuthorized } from '@/lib/inbox-autopilot/http'
import { runAiAgentPass } from '@/lib/inbox-ai-agent/runtime'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** Every minute (vercel.json). The pass itself decides whether anything is on. */
export async function GET(request: Request) {
  if (!cronAuthorized(request)) return NextResponse.json({ success: false, error: 'unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store' } })
  try {
    const summary = await runAiAgentPass('cron', {
      reviewHeld: process.env.VERCEL_ENV === 'production' && process.env.AI_AGENT_PRODUCT_RECOVERY !== 'off'
        && process.env.MEGA_AI_HELD_REVIEW !== 'off',
      recoverProductQuestions: process.env.VERCEL_ENV === 'production' && process.env.AI_AGENT_PRODUCT_RECOVERY !== 'off',
    })
    return NextResponse.json({ success: true, summary }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('[ai-agent] cron pass failed', error instanceof Error ? error.message : error)
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : 'pass failed' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }
}
