import type { SupabaseClient } from '@supabase/supabase-js'

export const CAMPAIGN_LINK_FIELDS = '*, products(id, name, price, quantity, image_url, is_active)'
const fields = {
  dashboard: CAMPAIGN_LINK_FIELDS,
  picker: 'campaign_id, product_id, products(id, name)',
  ids: 'campaign_id, product_id',
} as const

type Product = { id: string; name: string }
type Link = { campaign_id: string; product_id: string | null; products?: Product | Product[] | null }

// Keep the dashboard's joined product shape identical on a read and a save.
export function withCampaignProduct(link: Link) {
  const product = Array.isArray(link.products) ? link.products[0] : link.products
  return { ...link, products: product ?? null }
}

/** Use the caller's authenticated client. The unique campaign_id does not change
 * when a link is edited, and deleting a row cannot shift the next page. */
export async function readCampaignLinks(db: SupabaseClient, view: keyof typeof fields = 'ids') {
  const links: Link[] = []
  let after: string | undefined
  let total: number | null = null
  for (;;) {
    // Do not mistake a server-imposed page cap for the end of the table.
    let query = db.from('campaign_product_links')
      .select(fields[view], after === undefined ? { count: 'exact' } : {})
      .order('campaign_id').limit(1000)
    if (after !== undefined) query = query.gt('campaign_id', after)
    const { data, error, count } = await query.overrideTypes<Link[], { merge: false }>()
    if (error || !Array.isArray(data)) throw new Error(error?.message ?? 'Could not read campaign links.')
    if (after === undefined) total = count
    if (!data.length) {
      if (total !== null && links.length < total) throw new Error('Incomplete campaign link response.')
      return links
    }
    const last = data[data.length - 1].campaign_id
    if (!last || last === after) throw new Error('Campaign link pagination did not advance.')
    links.push(...data)
    if (total !== null && links.length >= total) return links
    after = last
  }
}
