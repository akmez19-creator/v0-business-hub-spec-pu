import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { readCampaignLinks } from '../ads/campaign-links'
import { planningDay } from '../planning-day'
import { muToday } from '../business-date'
import { fetchAll } from '../supabase/fetch-all'
import { LOADED_STATUSES } from '../stock-outgoing'
import { liveOpeningRows, OPENING_STOCK_COLUMNS, rolledNoStockFor } from './live-opening-rows'
import { countHistory, splitLoad, type CountCatalogue, type CountReferences } from './count-reference'
import { countIssues, stockCampaigns } from './count-sources'

export async function roundLoad(db: SupabaseClient, day: string, products: CountCatalogue) {
  const [due, rolled, variants] = await Promise.all([
    fetchAll((a,b) => db.from('deliveries').select(OPENING_STOCK_COLUMNS).eq('active_date', day)
      .in('status', [...LOADED_STATUSES, 'picked_up']).or('sales_type.is.null,sales_type.neq.refund').order('id').range(a,b)),
    fetchAll((a,b) => db.from('deliveries').select(OPENING_STOCK_COLUMNS).eq('no_stock', true)
      .like('reschedule_reason', rolledNoStockFor(day)).in('status', ['pending','assigned'])
      .or('sales_type.is.null,sales_type.neq.refund').order('id').range(a,b)),
    fetchAll((a,b) => db.from('product_variants').select('product_id,attribute_value').order('id').range(a,b)),
  ])
  const byProduct = new Map<string, { attribute_value: string }[]>()
  for (const v of variants) {
    const group = byProduct.get(v.product_id) ?? []
    group.push({ attribute_value: v.attribute_value })
    byProduct.set(v.product_id, group)
  }
  const catalogue = products.map(p => ({ id: p.id, name: p.name, product_variants: byProduct.get(p.id) }))
  return { ...splitLoad(liveOpeningRows(due, rolled, day), catalogue), ...countIssues(due, catalogue, day) }
}

async function campaigns(db: SupabaseClient, products: CountCatalogue) {
  // Only product IDs and the snapshot time leave the server. Never refresh ads,
  // expose campaign metrics or pass account credentials to the storekeeper.
  const [{ data, error }, links] = await Promise.all([
    db.from('ads_cache').select('accounts,campaigns,last_refresh').eq('cache_key','today_spend').maybeSingle(),
    readCampaignLinks(db, 'ids'),
  ])
  if (error || !data) return null
  return stockCampaigns(data, links, new Set(products.map(p => p.id)), Date.now())
}

export async function countReferences(db: SupabaseClient, products: CountCatalogue, requested?: string): Promise<CountReferences> {
  const today = muToday()
  const next = await planningDay(db).then(p => p.tomorrow).catch(() => today)
  // The shelf is counted now even when planningDay has advanced to tomorrow.
  const day = requested === next ? next : today
  const [round, ads, history] = await Promise.all([
    roundLoad(db, day, products).catch(() => null),
    campaigns(db, products).catch(() => null),
    fetchAll((a,b) => db.from('stock_count_items')
      .select('product_id,counted_qty,stock_counts!inner(count_date,reviewed_at,status)')
      .eq('stock_counts.status','approved').order('id').range(a,b)).then(countHistory).catch(() => null),
  ])
  return { today, day, next, load: round?.load ?? null, unresolved: round?.unresolved ?? 0,
    issued: round?.issued ?? {}, unmatchedIssues: round?.unmatchedIssues ?? 0, campaigns: ads, history }
}
