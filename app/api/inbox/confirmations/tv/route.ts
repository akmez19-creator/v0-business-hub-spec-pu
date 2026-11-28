import { confirmationTvAccess, loadConfirmationWall } from '@/lib/confirmation-tv-server'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

export async function GET() {
  const access = await confirmationTvAccess()
  if (access.status !== 200) return Response.json({ error: 'Not allowed' }, { status: access.status, headers })
  try { return Response.json(await loadConfirmationWall(access.db), { headers }) }
  catch { return Response.json({ error: 'Could not load confirmation activity' }, { status: 503, headers }) }
}
