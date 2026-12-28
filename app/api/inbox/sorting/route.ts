import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { canReviewMessenger } from '@/lib/messenger/review-access'
import { loadTeamSorts, saveTeamSort, sortChange, SortConflict } from '@/lib/inbox/lead-sorting-store'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const fail = (status: number, error: string) => NextResponse.json({ success: false, error }, { status, headers })

async function authorize() {
  const db = await createClient()
  const { data: { user }, error } = await db.auth.getUser()
  if (error || !user?.id) return fail(401, 'Sign in to use Lead Desk.')
  if (user.app_metadata?.support_view || await phoneContext()) return fail(403, 'Use your own Lead Desk account.')
  const result = await db.from('profiles').select('role,approved,email').eq('id', user.id).single()
  if (result.error || !canReviewMessenger(result.data, user.email) || !canReviewMessenger(result.data, result.data?.email)) {
    return fail(403, 'Lead Desk access required.')
  }
  return null
}

export async function GET() {
  try {
    const denied = await authorize()
    if (denied) return denied
    return NextResponse.json({ success: true, sorts: await loadTeamSorts() }, { headers })
  } catch { return fail(503, 'Team sorting is unavailable.') }
}

export async function POST(request: Request) {
  try {
    const denied = await authorize()
    if (denied) return denied
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
        (request.headers.has('origin') && request.headers.get('origin') !== new URL(request.url).origin) ||
        request.headers.get('sec-fetch-site') === 'cross-site') return fail(403, 'Use team sorting from Lead Desk.')
    const input = sortChange.safeParse(await request.json().catch(() => null))
    if (!input.success) return fail(400, 'Choose a current message and a valid list.')
    return NextResponse.json({ success: true, sort: await saveTeamSort(input.data) }, { headers })
  } catch (error) {
    if (error instanceof SortConflict) return fail(409, 'The message or its list changed. Refresh Lead Desk.')
    return fail(503, 'Could not confirm team sorting.')
  }
}
