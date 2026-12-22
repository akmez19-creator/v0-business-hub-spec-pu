import 'server-only'
import { createClient } from '@/lib/supabase/server'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { readTvMeta } from './tv2-meta'
import { buildTvReport, type TvDates, type Sale, type Catalogue, type Links, type TvFeed } from './tv2-report'

export async function canViewSalesTv() {
  if (await phoneContext()) return false
  const db = await createClient()
  const { data: { user }, error } = await db.auth.getUser()
  if (error || !user) return false
  const { data: profile } = await db.from('profiles').select('role,approved').eq('id', user.id).maybeSingle()
  return profile?.role === 'admin' || (profile?.role === 'manager' && profile.approved === true)
}

// The date filter, currency and matching keys are server-owned. Use one
// read-only snapshot so new orders can't shift a second page of rows.
async function salesData(dates: TvDates) {
  const db = await connectInboxDatabase()
  try {
    await db.query('begin isolation level repeatable read read only')
    await db.query("set local statement_timeout = '7s'")
    const { rows } = await db.query<Sale>(`
      with booked as (
        select d.*, nullif(public.normalize_mru_phone(d.contact_1),'') as phone_key,
               d.created_at at time zone 'Indian/Mauritius' as local_time
        from public.deliveries d
        where d.entry_date between $1::date and $2::date and d.sales_type='sale'
      )
      select b.entry_date::text as day, case when b.local_time::date=b.entry_date then
        (extract(hour from b.local_time)*60 + extract(minute from b.local_time))::integer end as minute,
        coalesce(b.status::text,'pending') as status,
        case when phone_key is not null then dense_rank() over(order by phone_key)::text end as client,
        coalesce(b.amount,0)::float8 as booked,
        case when b.payment_status='paid' then
          (coalesce(b.payment_cash,0)+coalesce(b.payment_bank,0)+coalesce(b.payment_juice,0))::float8 else 0 end as paid,
        b.product_id as "productId", b.products as product, b.ad_id as ad, r.name as rider, b.locality as area
      from booked b left join public.riders r on r.id=b.rider_id`, [dates.prior ?? dates.since, dates.until])
    const products = await db.query<{id:string; name:string; image:string|null}>(
      'select id,name,image_url as image from public.products where name is not null')
    const catalogue: Catalogue = new Map(products.rows.map(p => [p.id, {name:p.name, image:p.image}]))
    let links: Links | null = null
    await db.query('savepoint before_links')
    try {
      const mappings = await db.query<{campaign_id:string; product_id:string|null}>(
        'select campaign_id::text,product_id from public.campaign_product_links')
      links = new Map(mappings.rows.map(row => [row.campaign_id, row.product_id]))
    } catch {
      // A failed lookup must never make every ad look unlinked.
      await db.query('rollback to savepoint before_links')
    }
    await db.query('commit')
    return { rows, catalogue, links }
  } catch (error) {
    await db.query('rollback').catch(() => {})
    throw error
  } finally {
    await db.end().catch(() => {})
  }
}

async function boundedMeta(dates: TvDates): Promise<TvFeed | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      readTvMeta(dates.since, dates.until),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 12000) }),
    ])
  } catch { return null }
  finally { clearTimeout(timer) }
}

export async function readSalesTv(dates: TvDates, at: string) {
  const [data, ads] = await Promise.all([salesData(dates), boundedMeta(dates)])
  return buildTvReport(dates, data.rows, data.catalogue, data.links, ads, at)
}
