import { NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { checkCandidate, compareTest, createTwin, pauseTest, prepareTest, startTest, testReport } from '@/lib/ads/purchase-tests-server'
import { validDay } from '@/lib/ads/purchase-tests'

export const dynamic = 'force-dynamic'
export const maxDuration = 300
const command = z.discriminatedUnion('action', [
  z.object({ action: z.literal('check'), campaignId: z.string().regex(/^\d+$/) }),
  z.object({ action: z.literal('twin'), campaignId: z.string().regex(/^\d+$/), confirmed: z.literal(true) }),
  z.object({ action: z.literal('prepare'), campaignId: z.string().regex(/^\d+$/), budgetMinor: z.number().int().min(100).max(500000), days: z.number().int().min(4).max(14), signalEvidence: z.string().trim().min(20).max(2000).optional(), confirmed: z.literal(true) }),
  z.object({ action: z.literal('start'), testId: z.string().uuid(), confirmed: z.literal(true) }),
  z.object({ action: z.literal('pause'), testId: z.string().uuid() }),
])
async function authorize() {
  const client = await createClient()
  const { data: { user } } = await client.auth.getUser()
  if (!user) return null
  const { data, error } = await createAdminClient().from('profiles').select('role,approved').eq('id', user.id).single()
  if (error || !data?.approved || !['admin', 'manager'].includes(data.role)) return null
  return user
}
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } })
export async function GET(request: Request) {
  if (!await authorize()) return json({ error: 'An approved admin or manager account is required.' }, 403)
  try {
    const params = new URL(request.url).searchParams
    const compare = params.get('compare')
    if (compare) {
      if (!z.string().uuid().safeParse(compare).success) return json({ error: 'Invalid test ID.' }, 400)
      return json(await compareTest(compare))
    }
    const since = params.get('since'), until = params.get('until')
    if ((since && !validDay(since)) || (until && !validDay(until)) || (!!since !== !!until) || (since && until && since > until)) return json({ error: 'Invalid comparison dates.' }, 400)
    return json(await testReport(since, until))
  } catch (error) { return json({ error: error instanceof Error ? error.message : 'Purchase-test reporting unavailable.' }, 502) }
}
export async function POST(request: Request) {
  const site = request.headers.get('sec-fetch-site')
  if (site === 'cross-site' || site === 'same-site') return json({ error: 'Cross-site changes are not allowed.' }, 403)
  const origin = request.headers.get('origin')
  // Fetch Metadata is browser-controlled; the preview proxy can rewrite the
  // server URL while the browser's same-origin classification stays correct.
  if (origin && site !== 'same-origin' && origin !== new URL(request.url).origin) return json({ error: 'Request origin does not match this application.' }, 403)
  const user = await authorize()
  if (!user) return json({ error: 'An approved admin or manager account is required.' }, 403)
  const parsed = command.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return json({ error: 'Invalid request. Confirm the total budget, duration and verified purchase-signal evidence.' }, 400)
  try {
    const input = parsed.data
    if (input.action === 'check') return json(await checkCandidate(input.campaignId))
    if (input.action === 'twin') return json(await createTwin(input.campaignId, user.id))
    if (input.action === 'prepare') return json(await prepareTest(input, user.id))
    if (input.action === 'start') return json(await startTest(input.testId))
    return json(await pauseTest(input.testId))
  } catch (error) { return json({ error: error instanceof Error ? error.message : 'Meta could not complete the test action.' }, 502) }
}
