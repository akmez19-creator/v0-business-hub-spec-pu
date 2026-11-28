import { getConfiguration } from '@/lib/ad-intelligence/config'
import { validCronAuthorization } from '@/lib/ad-intelligence/guards'
import { intelligenceErrorResponse, privateHeaders } from '@/lib/ad-intelligence/http'
import { runCollectionTick } from '@/lib/ad-intelligence/ingestion'
import { createCollectionStore } from '@/lib/ad-intelligence/store'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

export async function GET(request: Request) {
  if (!validCronAuthorization(request.headers.get('authorization'), process.env.CRON_SECRET)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401, headers: privateHeaders })
  }
  const config = getConfiguration()
  if (!config.enabled || !config.configured || !config.approved || !config.recurringApproved) {
    return Response.json({ status: 'disabled', message: 'Scheduled collection is disabled. One-off tests are advanced manually; no paid run or reservation was started.' }, { headers: privateHeaders })
  }
  try { return Response.json(await runCollectionTick(config, createCollectionStore()), { headers: privateHeaders }) }
  catch (error) { return intelligenceErrorResponse(error) }
}
