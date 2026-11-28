import { NextResponse } from 'next/server'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { loadDeliveriesTv } from '@/lib/deliveries-tv'
import { CONFIRMATION_TV_ROLES } from '@/lib/confirmation-tv'

export const dynamic = 'force-dynamic'
const ROLES = ['admin', 'manager', 'storekeeper']
const headers = { 'Cache-Control': 'private, no-store' }

/** The Deliveries TV wall's data: the day's round, the next round, and the week's rider pay. Read-only. */
export async function GET(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401, headers })
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, approved').eq('id', user.id).single()
  if (!profile || !ROLES.includes(String(profile.role))) return NextResponse.json({ error: 'Not allowed' }, { status: 403, headers })
  try {
    const day = new URL(request.url).searchParams.get('day')
    const canSeeCalls = CONFIRMATION_TV_ROLES.includes(profile.role) && (profile.approved || profile.role === 'admin')
    return NextResponse.json(await loadDeliveriesTv(db, day, canSeeCalls), { headers })
  } catch (error) {
    console.log('[v0] deliveries tv failed:', error instanceof Error ? error.message : error)
    return NextResponse.json({ error: 'Could not load the deliveries wall' }, { status: 503, headers })
  }
}
