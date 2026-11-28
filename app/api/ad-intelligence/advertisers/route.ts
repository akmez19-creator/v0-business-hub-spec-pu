import { requireIntelligenceAccess } from '@/lib/ad-intelligence/access'
import { parseAdvertiserFilters } from '@/lib/ad-intelligence/filters'
import { intelligenceErrorResponse, privateHeaders } from '@/lib/ad-intelligence/http'
import { loadAdvertisers } from '@/lib/ad-intelligence/store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  try {
    await requireIntelligenceAccess()
    const filters = parseAdvertiserFilters(new URL(request.url).searchParams)
    return Response.json(await loadAdvertisers(filters), { headers: privateHeaders })
  } catch (error) { return intelligenceErrorResponse(error) }
}
