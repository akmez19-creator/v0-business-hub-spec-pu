import { NextResponse } from 'next/server'
import { createClient, createAdminClient } from '@/lib/supabase/server'

const ROLES = ['storekeeper', 'admin', 'manager', 'contractor']

/**
 * BOXES PER VAN AND DAY (owner, 9 Nov): each photo of the issued stock is one box; at the end the storekeeper
 * confirms how many boxes left for that contractor, and in the evening how many came back. One row per
 * contractor and day, both sides editable; the Returns view shows out vs back.
 */
export async function GET(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const url = new URL(request.url)
  const contractorId = url.searchParams.get('contractorId') ?? ''
  const day = url.searchParams.get('day') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(contractorId) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return NextResponse.json({ error: 'Contractor and day are required' }, { status: 400 })
  const db = createAdminClient()
  const { data } = await db.from('van_box_counts').select('boxes_out, out_confirmed_at, boxes_back, back_confirmed_at, note').eq('contractor_id', contractorId).eq('day', day).maybeSingle()
  return NextResponse.json({ boxes: data ?? null })
}

export async function PUT(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !ROLES.includes(profile.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const body = (await request.json().catch(() => ({}))) as { contractorId?: string; day?: string; side?: 'out' | 'back'; boxes?: number; note?: string }
  const { contractorId = '', day = '', side, boxes, note } = body
  if (!/^[0-9a-f-]{36}$/i.test(contractorId) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return NextResponse.json({ error: 'Contractor and day are required' }, { status: 400 })
  if (side !== 'out' && side !== 'back') return NextResponse.json({ error: 'Which side: out or back' }, { status: 400 })
  const n = Math.max(0, Math.floor(Number(boxes)))
  if (!Number.isFinite(n)) return NextResponse.json({ error: 'How many boxes?' }, { status: 400 })
  const now = new Date().toISOString()
  const patch = side === 'out'
    ? { boxes_out: n, out_confirmed_by: user.id, out_confirmed_at: now }
    : { boxes_back: n, back_confirmed_by: user.id, back_confirmed_at: now }
  const { data, error } = await db.from('van_box_counts').upsert({ contractor_id: contractorId, day, ...patch, ...(typeof note === 'string' ? { note: note.trim().slice(0, 300) || null } : {}) }, { onConflict: 'contractor_id,day' }).select('boxes_out, out_confirmed_at, boxes_back, back_confirmed_at, note').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, boxes: data })
}
