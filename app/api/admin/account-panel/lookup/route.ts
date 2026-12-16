import { type NextRequest } from 'next/server'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { getClientOrders, searchClientsForAgent } from '@/lib/agent-actions'
import { searchCatalogue } from '@/lib/agent-catalogue'

// These three reads are normally Next actions. Do not grant arbitrary action
// POSTs to a read-only phone or put a customer's phone number in the URL.
export async function POST(request: NextRequest) {
  const view = await phoneContext()
  if (!view || view.canWrite || request.headers.get('origin') !== request.nextUrl.origin) {
    return new Response(null, { status: 403 })
  }
  const body = await request.json().catch(() => null)
  if (typeof body?.query !== 'string' || body.query.length > 200 ||
      (body.category != null && (typeof body.category !== 'string' || body.category.length > 150))) {
    return new Response(null, { status: 400 })
  }
  const send = (value: unknown) => Response.json(value, { headers: { 'Cache-Control': 'private, no-store' } })
  if (body.kind === 'catalogue') return send(await searchCatalogue(body.query, body.category))
  if (!['admin', 'manager', 'marketing_agent', 'marketing_front_office', 'marketing_back_office'].includes(view.role)) {
    return new Response(null, { status: 403 })
  }
  if (body.kind === 'clients') return send(await searchClientsForAgent(body.query))
  if (body.kind === 'orders') return send(await getClientOrders(body.query))
  return new Response(null, { status: 400 })
}
