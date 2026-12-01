import { NextResponse } from 'next/server'
import { generateText } from 'ai'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createClient } from '@/lib/supabase/server'

export const maxDuration = 60

/**
 * The map's AI (the red button on the rider/contractor map). Mapbox Strata
 * itself only runs inside the Mapbox console (limited preview, no embed or
 * API), so this is the same idea on our own data: the rider asks in plain
 * language and the model reads the round he is looking at - every client's
 * notes, address detail, rider remark, pin quality, status and amount - plus
 * where he is now.
 *
 * The browser sends only the pins already on the rider's screen, so this
 * reveals nothing the map does not already show him.
 */

type Pin = {
  id: string
  name: string
  locality: string | null
  status: string
  amount: number
  qty: number
  products: string | null
  notes: string | null
  address: string | null
  remark: string | null
  priority: string | null
  pin: string
  lat: number
  lng: number
  phone: boolean
  salesType: string | null
}

const SYSTEM =
  'You are the AI co-pilot on a delivery rider\'s map in Mauritius. You see the rider\'s round as JSON: one entry per client ' +
  'with name, locality, status (pending/assigned = still to deliver; delivered, nwd = refused, cms = not reached), amount in Rs, ' +
  'products, the order NOTES and ADDRESS written by the office, the rider\'s own short remark, priority, and how the pin was found ' +
  '(gps = exact, response = client sent it, geocoded = only the town, so the house is NOT known). You may also get the rider\'s position.\n' +
  'Answer the question using ONLY this data. Read every note and address carefully: they hold call-before instructions, time windows, ' +
  'landmarks, gate codes, "deliver after 3pm", cash/Juice remarks. Be practical and short: the rider is on a motorbike. ' +
  'Use plain words, bullets, client first names and localities; give Rs totals when money is asked. ' +
  'Never invent clients, phone numbers, times or places that are not in the data. If something is not in the data, say so.\n' +
  'Write plain text for a phone screen: no markdown, no asterisks, no headings; use "- " for list items.'

export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  let body: { question?: unknown; pins?: unknown; position?: unknown; history?: unknown }
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }) }

  const question = typeof body.question === 'string' ? body.question.trim().slice(0, 600) : ''
  if (!question) return NextResponse.json({ error: 'Ask a question' }, { status: 400 })
  const pins = (Array.isArray(body.pins) ? body.pins : []).slice(0, 200) as Pin[]
  const position = body.position && typeof body.position === 'object' ? body.position as { lat?: number; lng?: number } : null
  const history = (Array.isArray(body.history) ? body.history : [])
    .filter((m): m is { role: 'user' | 'assistant'; text: string } => !!m && typeof m === 'object' && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
    .slice(-6)

  const round = pins.map((p) => ({
    name: String(p.name ?? '').slice(0, 80),
    locality: p.locality,
    status: p.status,
    amount: Number(p.amount) || 0,
    qty: Number(p.qty) || 0,
    products: p.products ? String(p.products).slice(0, 160) : null,
    notes: p.notes ? String(p.notes).slice(0, 400) : null,
    address: p.address ? String(p.address).slice(0, 300) : null,
    remark: p.remark ? String(p.remark).slice(0, 60) : null,
    priority: p.priority,
    pin: p.pin,
    type: p.salesType && p.salesType !== 'sale' ? p.salesType : undefined,
    hasPhone: Boolean(p.phone),
    lat: Number(p.lat.toFixed?.(5) ?? p.lat),
    lng: Number(p.lng.toFixed?.(5) ?? p.lng),
  }))

  const context =
    `Time now in Mauritius: ${new Date().toLocaleString('en-GB', { timeZone: 'Indian/Mauritius', weekday: 'short', hour: '2-digit', minute: '2-digit' })}\n` +
    (position?.lat && position?.lng ? `Rider position: ${position.lat.toFixed(5)}, ${position.lng.toFixed(5)}\n` : 'Rider position: unknown\n') +
    `Round (${round.length} clients):\n${JSON.stringify(round)}`

  const messages = [
    { role: 'user' as const, content: context },
    { role: 'assistant' as const, content: 'I have read the whole round, including every note and address.' },
    ...history.map((m) => ({ role: m.role, content: m.text.slice(0, 2000) })),
    { role: 'user' as const, content: question },
  ]
  try {
    let text: string
    try {
      ;({ text } = await generateText({ model: 'google/gemini-3.8-flash', system: SYSTEM, messages, abortSignal: AbortSignal.timeout(40_000) }))
    } catch (gatewayError) {
      // Same fallback as the photo search: the AI Gateway refuses every model
      // while the team has no Gateway credit, so use the Google key directly.
      const googleKey = process.env.GOOGLE_AI_API_KEY
      if (!googleKey) throw gatewayError
      const google = createGoogleGenerativeAI({ apiKey: googleKey })
      ;({ text } = await generateText({ model: google('gemini-2.5-flash'), system: SYSTEM, messages, abortSignal: AbortSignal.timeout(40_000) }))
    }
    // The panel shows plain text: drop bold markers and turn "*" bullets into "-".
    const answer = text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^\s*[*•]\s+/gm, '- ').replace(/^#+\s*/gm, '').trim()
    return NextResponse.json({ answer })
  } catch (e) {
    console.error('delivery-map assistant failed:', e instanceof Error ? e.message : e)
    return NextResponse.json({ error: 'The AI could not answer right now. Try again.' }, { status: 502 })
  }
}
