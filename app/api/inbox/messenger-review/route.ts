import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { loadMessengerReview } from '@/lib/messenger/review-store'
import { reviewItem, reviewRows } from '@/lib/messenger/review'
import { canReviewMessenger } from '@/lib/messenger/review-access'

export const dynamic = 'force-dynamic'
export const maxDuration = 30
const headers = { 'Cache-Control': 'private, no-store' }
const fail = (status: number, error: string) => NextResponse.json({ success: false, error }, { status, headers })

async function authorize() {
  const db = await createClient()
  const { data: { user } } = await db.auth.getUser()
  if (!user) return fail(401, 'Sign in to review Messenger.')
  const { data } = await db.from('profiles').select('role, approved').eq('id', user.id).single()
  if (!canReviewMessenger(data, user.email)) return fail(403, 'Lead Desk access required.')
  return null
}

export async function GET(request: Request) {
  try {
    const denied = await authorize()
    if (denied) return denied
    const full = new URL(request.url).searchParams.get('days') === '30'
    const rows = reviewRows(await loadMessengerReview(full ? 30 : 1))
    return NextResponse.json({ success: true, rows, checkedAt: new Date().toISOString() }, { headers })
  } catch {
    return fail(503, 'Messenger review is unavailable. Your regular inbox is still separate.')
  }
}

// The browser selects versions, never the model input. Reload from Postgres so
// a changed, replied-to or marked chat cannot be classified using stale text.
export async function POST(request: Request) {
  try {
    const denied = await authorize()
    if (denied) return denied
    if (!request.headers.get('content-type')?.startsWith('application/json') ||
        (request.headers.has('origin') && request.headers.get('origin') !== new URL(request.url).origin)) {
      return fail(403, 'Use AI sort from Lead Desk.')
    }
    const body = await request.json().catch(() => null)
    const ids: unknown = body?.versions
    if (!Array.isArray(ids) || !ids.length || ids.length > 12 ||
        ids.some(id => typeof id !== 'string' || id.length > 200) || new Set(ids).size !== ids.length) {
      return fail(400, 'Select up to 12 current conversations.')
    }
    const requested = new Set<string>(ids)
    const candidates = (await loadMessengerReview(1)).flatMap(row => {
      const item = reviewItem(row)
      return item?.canSuggest && requested.has(item.version) ? [{ id: item.version, pending: row.pending }] : []
    })
    if (!candidates.length) return fail(409, 'The list changed. Refresh Messenger review.')
    const { classifyReviewBatch } = await import('@/lib/messenger/review-ai')
    const topics = await classifyReviewBatch(candidates)
    return NextResponse.json({ success: true, suggestions: Object.fromEntries(topics) }, { headers })
  } catch {
    return fail(503, 'AI sort is unavailable. The original labels are unchanged.')
  }
}
