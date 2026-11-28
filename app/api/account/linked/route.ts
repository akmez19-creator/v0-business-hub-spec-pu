import { NextResponse } from 'next/server'
import { getLinkedAccount } from '@/lib/account-switch-actions'

export const dynamic = 'force-dynamic'

/** The signed-in person's twin login (marketing <-> contractor), or null. */
export async function GET() {
  const linked = await getLinkedAccount()
  return NextResponse.json({ linked }, { headers: { 'Cache-Control': 'private, no-store' } })
}
