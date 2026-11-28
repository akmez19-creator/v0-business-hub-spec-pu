import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { buildCallBrief } from '@/lib/inbox/call-brief'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

const headers = { 'Cache-Control': 'private, no-store' }

/**
 * The two-line brief an agent reads before phoning a silent lead: what they
 * wanted, what we asked, how many re-attacks went out. Cached per thread
 * until a newer message exists. WhatsApp threads only (the ones with a number).
 */
export async function GET(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 })
  const key = new URL(request.url).searchParams.get('key')?.trim() ?? ''
  const match = /^whatsapp:(\d+):(\d{5,20})$/.exec(key)
  if (!match) return NextResponse.json({ success: false, error: 'A WhatsApp thread key is required' }, { status: 400 })
  try {
    const brief = await buildCallBrief({ key, phoneNumberId: match[1], waId: match[2] })
    return NextResponse.json({ success: true, brief }, { headers })
  } catch (error) {
    console.error('[inbox/calls/brief]', error)
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : 'Brief unavailable' }, { status: 503, headers })
  }
}
