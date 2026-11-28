import { requireIntelligenceAccess } from '@/lib/ad-intelligence/access'
import { getConfiguration } from '@/lib/ad-intelligence/config'
import { parseFilters } from '@/lib/ad-intelligence/filters'
import { intelligenceErrorResponse, privateHeaders } from '@/lib/ad-intelligence/http'
import { loadDashboard } from '@/lib/ad-intelligence/store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  try {
    await requireIntelligenceAccess()
    const filters = parseFilters(new URL(request.url).searchParams)
    return Response.json(await loadDashboard(filters, getConfiguration()), { headers: privateHeaders })
  } catch (error) { return intelligenceErrorResponse(error) }
}
