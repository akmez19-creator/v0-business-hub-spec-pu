import { requireIntelligenceAccess } from '@/lib/ad-intelligence/access'
import { FilterError, parseFilters } from '@/lib/ad-intelligence/filters'
import { intelligenceErrorResponse, privateHeaders } from '@/lib/ad-intelligence/http'
import { loadHistory } from '@/lib/ad-intelligence/store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  try {
    await requireIntelligenceAccess()
    const params = new URL(request.url).searchParams
    const adId = params.get('adId') ?? ''
    if (!/^\d{1,64}$/.test(adId)) throw new FilterError('A stable numeric ad ID is required.')
    const filters = parseFilters(params)
    if (filters.pageSize! > 100) throw new FilterError('Invalid pageSize.')
    return Response.json(await loadHistory(adId, filters.page!, filters.pageSize!), { headers: privateHeaders })
  } catch (error) { return intelligenceErrorResponse(error) }
}
