import { NextResponse } from 'next/server'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { Provider1688Error } from '@/lib/purchase-orders/1688-provider'
import { ProductFactsError, fetchListingFacts, saveAgentFact, suggestProductFacts } from '@/lib/inbox/product-facts-store'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The composer's ways of putting a specification on file when a customer
 * asks for one the AI cannot answer: read the supplier's 1688 listing (one
 * paid call per product, then cached), ask the AI what the product's own
 * name, ad text and photo say (suggestions the agent saves or ignores), or
 * save what the agent knows.
 */
export async function POST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 })

  const body = (await request.json().catch(() => null)) as { productId?: string; action?: string; fact?: string; ref?: string } | null
  if (!body || typeof body.productId !== 'string' || !UUID.test(body.productId)) {
    return NextResponse.json({ success: false, error: 'productId is required' }, { status: 400 })
  }
  const admin = createAdminClient()
  try {
    if (body.action === 'lookup') {
      const result = await fetchListingFacts(admin, body.productId, user.id)
      console.info('[product-facts] listing facts', { productId: body.productId, count: result.facts.length, cached: result.cached, by: user.id })
      return NextResponse.json({ success: true, ...result })
    }
    if (body.action === 'suggest') {
      const result = await suggestProductFacts(admin, body.productId)
      return NextResponse.json({ success: true, ...result })
    }
    if (body.action === 'save') {
      const ref = typeof body.ref === 'string' && /^suggested:(photo|ad text|name|listing)$/.test(body.ref) ? body.ref : null
      const fact = await saveAgentFact(admin, body.productId, String(body.fact ?? ''), user.id, ref)
      console.info('[product-facts] agent fact saved', { productId: body.productId, fact, ref, by: user.id })
      return NextResponse.json({ success: true, fact })
    }
    return NextResponse.json({ success: false, error: 'action must be lookup, suggest or save' }, { status: 400 })
  } catch (error) {
    if (error instanceof ProductFactsError) return NextResponse.json({ success: false, error: error.message }, { status: error.status })
    if (error instanceof Provider1688Error) return NextResponse.json({ success: false, error: error.message }, { status: error.httpStatus })
    console.error('[product-facts] failed', error)
    return NextResponse.json({ success: false, error: 'Could not update the product facts. Retry.' }, { status: 500 })
  }
}
