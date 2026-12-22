import { NextResponse } from 'next/server'
import { canViewSalesTv, readSalesTv } from '@/lib/ads/tv2-server'
import { tvDates } from '@/lib/ads/tv2-report'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

export async function GET(request: Request) {
  try {
    if (!await canViewSalesTv()) return NextResponse.json({ error: 'Access denied' }, { status: 403, headers })
    const now = new Date()
    const dates = tvDates(new URL(request.url).searchParams.get('period') ?? 'today', now)
    if (!dates) return NextResponse.json({ error: 'Choose a valid sales date.' }, { status: 400, headers })
    const report = await readSalesTv(dates, now.toISOString())
    return NextResponse.json(report, { headers })
  } catch {
    return NextResponse.json({ error: 'Sales could not be refreshed.' }, { status: 503, headers })
  }
}
