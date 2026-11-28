import { requireIntelligenceAccess } from '@/lib/ad-intelligence/access'
import { getConfiguration } from '@/lib/ad-intelligence/config'
import { IntelligenceAccessError, requireSameOrigin } from '@/lib/ad-intelligence/guards'
import { intelligenceErrorResponse, privateHeaders } from '@/lib/ad-intelligence/http'
import { runCollectionTick } from '@/lib/ad-intelligence/ingestion'
import { createCollectionStore } from '@/lib/ad-intelligence/store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(request: Request) {
  try {
    requireSameOrigin(request)
    await requireIntelligenceAccess(true)
    const config = getConfiguration()
    if (!config.enabled || !config.configured || !config.approved) {
      throw new IntelligenceAccessError(409, 'Collection is disabled, unapproved or missing secure configuration. No provider request was made.')
    }
    return Response.json(await runCollectionTick(config, createCollectionStore()), { headers: privateHeaders })
  } catch (error) { return intelligenceErrorResponse(error) }
}
