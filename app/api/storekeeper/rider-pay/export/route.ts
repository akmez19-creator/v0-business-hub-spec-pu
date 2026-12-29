import { NextResponse } from 'next/server'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { loadRiderPayReport } from '@/lib/rider-pay-report'
import { writeRiderPayWorkbook } from '@/lib/rider-pay-xlsx'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const privateHeaders = { 'Cache-Control': 'private, no-store, max-age=0', 'X-Content-Type-Options': 'nosniff' }
const fail = (status: number, error: string) => NextResponse.json({ error }, { status, headers: privateHeaders })

function validWeek(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const day = new Date(value + 'T00:00:00Z')
  return day.getUTCDay() === 1 && day.toISOString().slice(0, 10) === value
}

export async function GET(request: Request) {
  try {
    const auth = await createClient()
    const { data: { user } } = await auth.auth.getUser()
    if (!user) return fail(401, 'Please sign in again.')
    if (user.email?.toLowerCase() === 'ai-agent@akmez.system') return fail(403, 'Access denied.')
    const db = createAdminClient()
    const { data: profile, error } = await db.from('profiles').select('role, approved').eq('id', user.id).single()
    // Enforce the dashboard approval and Storekeeper layout here too. A direct API request skips both.
    if (error || !profile || !(profile.role === 'admin' || (profile.role === 'storekeeper' && profile.approved === true))) {
      return fail(403, 'You need Storekeeper access to download rider pay.')
    }

    const params = new URL(request.url).searchParams
    const contractor = params.get('contractor')
    const week = params.get('week')
    if (params.getAll('contractor').length > 1 || params.getAll('week').length > 1 ||
        [...params.keys()].some(k => k !== 'contractor' && k !== 'week') ||
        (contractor !== null && !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(contractor)) ||
        (week !== null && !validWeek(week))) return fail(400, 'Choose a contractor and pay period from Rider pay.')
    const report = await loadRiderPayReport(db, { contractor, week, today: muToday() })
    if (!report) return fail(404, 'No rider pay records for this selection. Refresh Rider pay and try again.')
    const file = await writeRiderPayWorkbook(report.sheets)
    return new NextResponse(new Uint8Array(file), {
      headers: {
        ...privateHeaders,
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${report.filename}"`,
      },
    })
  } catch {
    return fail(500, 'Could not prepare the complete pay statement. Please refresh and try again.')
  }
}
