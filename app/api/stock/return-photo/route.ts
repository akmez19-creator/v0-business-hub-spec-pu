import { NextResponse } from 'next/server'
import { put } from '@vercel/blob'
import { createClient, createAdminClient } from '@/lib/supabase/server'

const ALLOWED = ['storekeeper', 'admin', 'manager', 'contractor']

/**
 * RETURN PHOTO FOR A RIDER'S DAY (owner, 9 Nov). The riders send a picture of the boxes coming back ("Ouwais 07/11");
 * it is attached to that rider and that day so the storekeeper counts the returns against it, and days before the
 * system went live can be documented after the fact. Storekeeper / admin / manager for any rider; a contractor only
 * for his own riders.
 */
export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role, contractor_id').eq('id', user.id).single()
  if (!profile || !ALLOWED.includes(profile.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })

  const form = await request.formData()
  const file = form.get('file')
  const riderId = String(form.get('riderId') ?? '')
  const day = String(form.get('day') ?? '')
  const note = String(form.get('note') ?? '').trim().slice(0, 300)
  // One picture can cover several days' returns (Friday + Saturday handed back together): covers_from..day.
  const coversFromRaw = String(form.get('coversFrom') ?? '')
  const coversFrom = /^\d{4}-\d{2}-\d{2}$/.test(coversFromRaw) && coversFromRaw < day ? coversFromRaw : day
  if (!(file instanceof File) || !file.size) return NextResponse.json({ error: 'No photo' }, { status: 400 })
  if (!/^[0-9a-f-]{36}$/i.test(riderId) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return NextResponse.json({ error: 'Rider and day are required' }, { status: 400 })
  if (file.size > 15 * 1024 * 1024) return NextResponse.json({ error: 'Photo too large (max 15 MB)' }, { status: 400 })

  const { data: rider } = await db.from('riders').select('id, contractor_id').eq('id', riderId).single()
  if (!rider) return NextResponse.json({ error: 'Rider not found' }, { status: 404 })
  if (profile.role === 'contractor') {
    const { data: own } = await db.from('contractors').select('id').eq('profile_id', user.id).maybeSingle()
    const mine = own?.id ?? profile.contractor_id
    if (!mine || rider.contractor_id !== mine) return NextResponse.json({ error: 'Not your rider' }, { status: 403 })
  }

  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg'
  const blob = await put(`van-returns/${day}/${riderId}-${Date.now()}.${ext}`, file, { access: 'public', contentType: file.type || undefined })
  const { data: row, error } = await db.from('van_return_photos').insert({ rider_id: riderId, return_date: day, covers_from: coversFrom, photo_url: blob.url, note: note || null, uploaded_by: user.id }).select('id').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, id: row.id, url: blob.url })
}

export async function DELETE(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !['storekeeper', 'admin', 'manager'].includes(profile.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const { id } = (await request.json()) as { id?: string }
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Missing id' }, { status: 400 })
  const { error } = await db.from('van_return_photos').delete().eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
