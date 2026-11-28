import { NextResponse } from 'next/server'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { loadSheetChanges, recordSheetIssues } from '@/lib/rider-sheet-changes'
import { buildChangesPdf } from '@/lib/rider-changes-pdf'

/**
 * What changed on the riders' sheets since they were printed.
 * JSON by default (the Stock Out panel polls it); `?format=pdf` returns the one-page-per-rider changes sheet and
 * records it as the new baseline, so printing the changes "closes" them until the next change.
 */
export async function GET(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, approved').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role) || (!profile.approved && profile.role !== 'admin') || user.email?.toLowerCase() === 'ai-agent@akmez.system') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const url = new URL(request.url)
  const date = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date') ?? '') ? url.searchParams.get('date')! : muToday()
  const contractorId = url.searchParams.get('contractor')
  const { changes, snapshotRows } = await loadSheetChanges(db, date, contractorId)

  if (url.searchParams.get('format') === 'pdf') {
    const day = new Date(`${date}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    const pdf = buildChangesPdf({ day, changes })
    if (changes.length) {
      await recordSheetIssues(db, date, snapshotRows, user.id, 'changes', new Set(changes.map((c) => c.riderId)))
    }
    return new NextResponse(new Uint8Array(pdf), {
      headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="changes-${date}.pdf"`, 'Cache-Control': 'no-store' },
    })
  }
  return NextResponse.json({ date, changes }, { headers: { 'Cache-Control': 'no-store' } })
}
