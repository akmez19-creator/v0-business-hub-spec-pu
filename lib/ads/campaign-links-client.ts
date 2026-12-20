/** Keep campaign IDs as strings. Facebook IDs can exceed Number.MAX_SAFE_INTEGER. */
export type CampaignTarget = { id: string; name: string; accountId?: string }
export type CampaignLink = {
  campaign_id: string
  product_id: string | null
  products: {
    id: string
    name: string
    price: number
    image_url?: string | null
    is_active?: boolean | null
  } | null
}
export type CampaignLinks = Record<string, CampaignLink>

async function readRows(response: Response): Promise<CampaignLink[]> {
  if (!response.ok) throw new Error('Campaign link request failed')
  const body = await response.json()
  if (body?.error || !Array.isArray(body?.data)) throw new Error('Missing campaign links')
  for (const row of body.data) {
    if (typeof row?.campaign_id !== 'string' || !row.campaign_id ||
        (row.product_id !== null && (typeof row.product_id !== 'string' || !row.product_id)) ||
        (row.products !== null && (!row.product_id || row.products?.id !== row.product_id || !row.products.name))) {
      throw new Error('Invalid campaign link')
    }
  }
  return body.data
}

export async function readCampaignLinks(): Promise<CampaignLinks> {
  const rows = await readRows(await fetch('/api/campaign-links', { cache: 'no-store' }))
  return Object.fromEntries(rows.map(row => [row.campaign_id, row]))
}

export async function saveCampaignLink(campaign: CampaignTarget, productId: string | null): Promise<CampaignLink> {
  const rows = await readRows(await fetch('/api/campaign-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      campaign_id: campaign.id,
      campaign_name: campaign.name,
      product_id: productId,
      account_id: campaign.accountId,
    }),
  }))
  const saved = rows[0]
  if (rows.length !== 1 || saved.campaign_id !== campaign.id || saved.product_id !== productId ||
      (productId !== null && !saved.products)) {
    throw new Error('Could not confirm the saved campaign link')
  }
  return saved
}
