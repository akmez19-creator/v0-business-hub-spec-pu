import { NextResponse } from 'next/server'
import { generateText, Output } from 'ai'
import { z } from 'zod'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { openaiDirect } from '@/lib/ai/openai-direct'
import { expectedReturnsBetween, compareReturns, type SeenItem } from '@/lib/stock/return-check'

const ROLES = ['storekeeper', 'admin', 'manager', 'contractor']

const seenSchema = z.object({
  items: z.array(z.object({
    name: z.string().describe('EXACTLY one of the expected product names when it is that product; otherwise a short description of what it is'),
    count: z.number().int().min(0).describe('how many units of it are visible'),
    confidence: z.number().min(0).max(1),
    // OpenAI strict structured output requires every key: nullable, not optional.
    note: z.string().nullable().describe('what made you recognise it, or why unsure; null if nothing to add'),
  })),
  unreadable: z.string().nullable().describe('why the photo cannot be counted (blur, boxes closed, too far); null when it can'),
})

/**
 * AI + HUMAN VERIFICATION OF A RETURN PHOTO (owner, 9 Nov). The model is told exactly what SHOULD be in the
 * boxes (the rider's undelivered units for that day, per product) and counts what it sees; the comparison marks
 * each product ok / short / unseen / over, and a shortfall names the clients it could concern (the CMS / postponed
 * orders behind those units) so someone calls them or checks the rider. The human then confirms or corrects.
 */
export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !ROLES.includes(profile.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })

  const { photoId } = (await request.json().catch(() => ({}))) as { photoId?: string }
  if (!photoId || !/^[0-9a-f-]{36}$/i.test(photoId)) return NextResponse.json({ error: 'Missing photo id' }, { status: 400 })
  const { data: photo } = await db.from('van_return_photos').select('id, rider_id, return_date, covers_from, photo_url').eq('id', photoId).single()
  if (!photo) return NextResponse.json({ error: 'Photo not found' }, { status: 404 })

  const expected = await expectedReturnsBetween(db, photo.rider_id as string, (photo.covers_from as string | null) ?? (photo.return_date as string), photo.return_date as string)
  const started = Date.now()
  let seen: SeenItem[] = []
  let unreadable: string | undefined
  try {
    const res = await fetch(photo.photo_url as string)
    const bytes = new Uint8Array(await res.arrayBuffer())
    const { output } = await generateText({
      model: openaiDirect('gpt-4o'),
      output: Output.object({ schema: seenSchema }),
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: [
            'You are checking a delivery rider\'s RETURNED STOCK photo for a Mauritian home-delivery business. Count the product units visible in the boxes.',
            'Products that SHOULD be in the photo (name - expected units):',
            ...expected.map((e) => `- ${e.product} - ${e.expected}`),
            'Rules: when an item is one of the products above, use that EXACT name. Count boxed units by their boxes. Items that match none of the names: describe them briefly. Do not invent units you cannot see; if the photo cannot be counted, say so in `unreadable`.',
          ].join('\n') },
          { type: 'image', image: bytes },
        ],
      }],
    })
    seen = output.items.map((i) => ({ ...i, note: i.note ?? undefined }))
    unreadable = output.unreadable ?? undefined
  } catch (e) {
    return NextResponse.json({ error: `The photo could not be read by the AI: ${e instanceof Error ? e.message : 'unknown error'}` }, { status: 502 })
  }
  const { lines, extras } = compareReturns(expected, seen)
  const summary = {
    expectedUnits: expected.reduce((s, e) => s + e.expected, 0),
    seenUnits: seen.reduce((s, i) => s + i.count, 0),
    short: lines.filter((l) => l.status === 'short' || l.status === 'unseen').length,
    over: lines.filter((l) => l.status === 'over').length,
    extras: extras.length,
    unreadable: unreadable ?? null,
    ms: Date.now() - started,
  }
  const ai_result = { seen, lines, extras, summary, model: 'gpt-4o' }
  await db.from('van_return_photos').update({ ai_result, ai_checked_at: new Date().toISOString() }).eq('id', photoId)
  return NextResponse.json({ ok: true, ...ai_result })
}

/** Human verdict: the storekeeper / contractor confirms the count (optionally with a note). */
export async function PUT(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const db = createAdminClient()
  const { data: profile } = await db.from('profiles').select('role').eq('id', user.id).single()
  if (!profile || !ROLES.includes(profile.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const { photoId, verdict, counts, decided } = (await request.json().catch(() => ({}))) as { photoId?: string; verdict?: string; counts?: Record<string, number>; decided?: string[] }
  if (!photoId || !/^[0-9a-f-]{36}$/i.test(photoId)) return NextResponse.json({ error: 'Missing photo id' }, { status: 400 })
  const { data: photo } = await db.from('van_return_photos').select('rider_id, return_date, covers_from').eq('id', photoId).single()
  if (!photo) return NextResponse.json({ error: 'Photo not found' }, { status: 404 })
  // MANUAL COUNT (owner, 9 Nov: "not AI, the easiest manual one"): the person's own figure per product, compared
  // with what should be there; a shortfall carries the clients it can concern, same as the AI path.
  let manual_result: unknown = null
  if (counts && typeof counts === 'object') {
    const expected = await expectedReturnsBetween(db, photo.rider_id as string, (photo.covers_from as string | null) ?? (photo.return_date as string), photo.return_date as string)
    const seen: SeenItem[] = expected.map((e) => ({ name: e.product, count: Math.max(0, Math.floor(Number(counts[e.product] ?? e.expected) || 0)), confidence: 1 }))
    const { lines } = compareReturns(expected, seen)
    manual_result = { lines, decided: Array.isArray(decided) ? decided.filter((d) => typeof d === 'string').slice(0, 500) : expected.map((e) => e.product), summary: { expectedUnits: expected.reduce((s, e) => s + e.expected, 0), seenUnits: seen.reduce((s, i) => s + i.count, 0), short: lines.filter((l) => l.status !== 'ok').length } }
  }
  const allDecided = !manual_result || !Array.isArray(decided) || (manual_result as { lines: unknown[] }).lines.length <= decided.length
  const { error } = await db.from('van_return_photos').update({ ...(allDecided ? { verified_by: user.id, verified_at: new Date().toISOString() } : { verified_by: null, verified_at: null }), verdict: (verdict ?? '').trim().slice(0, 300) || null, ...(manual_result ? { manual_result } : {}) }).eq('id', photoId)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, manual_result })
}
