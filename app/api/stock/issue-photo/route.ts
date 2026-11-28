import { NextResponse } from 'next/server'
import { put } from '@vercel/blob'
import { createClient, createAdminClient } from '@/lib/supabase/server'

const WRITE_ROLES = ['storekeeper', 'admin', 'manager']

async function caller() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { user: null, role: null, db: null }
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  return { user, role: profile?.role ?? null, db }
}

/**
 * PHOTOS OF THE STOCK ISSUED TO A VAN (owner, 9 Nov): once a contractor's opening stock is taken out, the
 * storekeeper photographs what left the shelf, on the Stock Out table itself - the evening hand-back is then
 * counted against this morning's picture. One or more photos per contractor and day.
 */
export async function GET(request: Request) {
  const { user, db } = await caller()
  if (!user || !db) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const url = new URL(request.url)
  const contractorId = url.searchParams.get('contractorId') ?? ''
  const day = url.searchParams.get('day') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(contractorId) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return NextResponse.json({ error: 'Contractor and day are required' }, { status: 400 })
  const { data } = await db.from('stock_issue_photos').select('id, photo_url, note, created_at').eq('contractor_id', contractorId).eq('issue_date', day).order('created_at')
  return NextResponse.json({ photos: data ?? [] })
}

export async function POST(request: Request) {
  const { user, role, db } = await caller()
  if (!user || !db) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  if (!role || !WRITE_ROLES.includes(role)) return NextResponse.json({ error: 'Only the storekeeper can add these photos' }, { status: 403 })
  const form = await request.formData()
  const file = form.get('file')
  const contractorId = String(form.get('contractorId') ?? '')
  const day = String(form.get('day') ?? '')
  const note = String(form.get('note') ?? '').trim().slice(0, 300)
  if (!(file instanceof File) || !file.size) return NextResponse.json({ error: 'No photo' }, { status: 400 })
  if (!/^[0-9a-f-]{36}$/i.test(contractorId) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return NextResponse.json({ error: 'Contractor and day are required' }, { status: 400 })
  if (file.size > 15 * 1024 * 1024) return NextResponse.json({ error: 'Photo too large (max 15 MB)' }, { status: 400 })
  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg'
  const blob = await put(`stock-issue/${day}/${contractorId}-${Date.now()}.${ext}`, file, { access: 'public', contentType: file.type || undefined })
  const { data, error } = await db.from('stock_issue_photos').insert({ contractor_id: contractorId, issue_date: day, photo_url: blob.url, note: note || null, uploaded_by: user.id }).select('id, photo_url, note, created_at').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, photo: data })
}

export async function DELETE(request: Request) {
  const { user, role, db } = await caller()
  if (!user || !db) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  if (!role || !WRITE_ROLES.includes(role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const { id } = (await request.json().catch(() => ({}))) as { id?: string }
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Missing id' }, { status: 400 })
  const { error } = await db.from('stock_issue_photos').delete().eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
