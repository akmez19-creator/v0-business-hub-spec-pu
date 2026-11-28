import { cancellationReviewAccess, loadCancellationReview } from '@/lib/cancellation-review-server'
import { reviewDay } from '@/lib/cancellation-review'

const headers = { 'Cache-Control': 'private, no-store' }

export async function GET(request: Request) {
  const access = await cancellationReviewAccess()
  if (access.status !== 200) return Response.json({ error: 'Cancellation review unavailable' }, { status: access.status, headers })
  const day = reviewDay(new URL(request.url).searchParams.get('day'))
  if (!day) return Response.json({ error: 'Choose a valid delivery date' }, { status: 400, headers })
  try {
    const { summary } = await loadCancellationReview(access.db, day)
    return Response.json({ day, summary }, { headers })
  } catch {
    return Response.json({ error: 'Cancellation figures could not be loaded' }, { status: 503, headers })
  }
}
