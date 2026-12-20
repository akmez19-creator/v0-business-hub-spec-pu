import { createClient } from '@/lib/supabase/server'
import { CAMPAIGN_LINK_FIELDS, readCampaignLinks, withCampaignProduct } from '@/lib/ads/campaign-links'
import { NextResponse } from 'next/server'

export async function GET() {
  const supabase = await createClient()
  try {
    const links = await readCampaignLinks(supabase, 'dashboard')
    return NextResponse.json({ data: links.map(withCampaignProduct) })
  } catch {
    return NextResponse.json({ error: 'Could not load all campaign links. Please retry.' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  const supabase = await createClient()
  const body = await request.json().catch(() => null)
  const campaignId = typeof body?.campaign_id === 'string' ? body.campaign_id.trim() : ''
  if (!campaignId) return NextResponse.json({ error: 'Campaign ID is required' }, { status: 400 })

  // Only an explicit null is an unlink. An omitted or blank ID must not clear an existing link.
  if (body.product_id !== null && (typeof body.product_id !== 'string' || !body.product_id.trim())) {
    return NextResponse.json({ error: 'Choose a product or explicitly unlink the campaign.' }, { status: 400 })
  }
  const productId = body.product_id === null ? null : body.product_id.trim()
  const { data, error } = await supabase
    .from('campaign_product_links')
    .upsert({
      campaign_id: campaignId,
      campaign_name: body.campaign_name,
      product_id: productId,
      account_id: body.account_id,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'campaign_id' })
    .select(CAMPAIGN_LINK_FIELDS)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const saved = data?.length === 1 ? withCampaignProduct(data[0]) : null
  if (!saved || saved.campaign_id !== campaignId || saved.product_id !== productId || (saved.products?.id ?? null) !== productId) {
    return NextResponse.json({ error: 'Could not confirm the saved campaign link. Refresh and check it before retrying.' }, { status: 500 })
  }
  return NextResponse.json({ data: [saved] })
}

export async function DELETE(request: Request) {
  const supabase = await createClient()
  const { searchParams } = new URL(request.url)
  const campaignId = searchParams.get('campaignId')
  
  if (!campaignId) {
    return NextResponse.json({ error: 'Campaign ID is required' }, { status: 400 })
  }
  
  const { error } = await supabase
    .from('campaign_product_links')
    .delete()
    .eq('campaign_id', campaignId)
  
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
  
  return NextResponse.json({ success: true })
}
