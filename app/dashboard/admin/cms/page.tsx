import { redirect } from 'next/navigation'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { Calendar, Clock, ShieldCheck, Check } from 'lucide-react'
import { buildVanPiles, vanTotal, carriedOverTotal } from '@/lib/van-stock'
import Link from 'next/link'
import { getPendingCmsModifications } from '@/lib/admin-actions'
import { CMS_WINDOW_MS, cmsWindow, cmsWork } from '@/lib/cms-review'
import { fetchAll } from '@/lib/supabase/fetch-all'
import { CmsRefresh } from '@/components/admin/cms-refresh'
import { CmsStageSection } from '@/components/admin/cms-stage-section'
import { CmsVanStock } from '@/components/admin/cms-van-stock'
import { CmsCorrections } from '@/components/admin/cms-corrections'
import { CmsPriceReview } from '@/components/admin/cms-price-review'

const path = '/dashboard/admin/cms'
const pageSize = 30

export default async function CMSAdminPage({ searchParams }: {
  searchParams: Promise<{ view?: string; page?: string }>
}) {
  const supabase = await createClient()
  const adminDb = createAdminClient()
  
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  
  const { data: currentProfile } = await adminDb
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single()
  
  if (!currentProfile || !['admin', 'manager'].includes(currentProfile.role)) {
    redirect('/dashboard')
  }

  const params = await searchParams
  const history = params.view === 'history'
  const treated = params.view === 'treated'
  const window = cmsWindow()
  const today = window.today
  const page = Math.max(1, Math.min(100000, Math.floor(Number(params.page)) || 1))
  const offset = (page - 1) * pageSize
  const query = () => supabase.from('deliveries').select(`
    id, order_code, customer_name, contact_1, contact_2, locality, products, qty, amount, status,
    delivery_notes, delivery_date, rescheduled_to, reschedule_requested_to, reschedule_reason,
    reschedule_validated_at, reschedule_declined_at, reschedule_at, status_updated_at, created_at, updated_at, rider_id, contractor_id, sales_type
  `, { count: history ? 'exact' : undefined }).eq('status', 'cms')
    .order('status_updated_at', { ascending: false, nullsFirst: false }).order('id')

  async function loadCases() {
    const reviewedAt = new Map<string, string>()
    if (history) {
      const { data, error, count } = await query().range(offset, offset + pageSize - 1)
      if (error) throw error
      return { rows: data ?? [], reviewedAt, total: count ?? 0 }
    }
    // Marking reviewed changes only the note. The database trigger records when
    // that happened, including reviews of orders that failed more than 48h ago.
    const [recent, events] = await Promise.all([
      fetchAll((from, to) => query().or([
        'status_updated_at.gte.' + window.cutoff,
        'and(status_updated_at.is.null,created_at.gte.' + window.cutoff + ')',
        'reschedule_at.gte.' + window.cutoff,
        'reschedule_declined_at.gte.' + window.cutoff,
        'reschedule_validated_at.gte.' + window.midnight,
      ].join(',')).range(from, to)),
      fetchAll((from, to) => adminDb.from('cms_log').select('delivery_id, changed_at')
        .eq('event', 'reason_changed').eq('backfilled', false).like('reason_text', '[REVIEWED]%')
        .gte('changed_at', window.midnight).lte('changed_at', window.now)
        .order('changed_at').order('id').range(from, to)),
    ])
    for (const event of events) reviewedAt.set(event.delivery_id, event.changed_at)
    const seen = new Set(recent.map(d => d.id))
    const older = [...reviewedAt.keys()].filter(id => !seen.has(id))
    for (let i = 0; i < older.length; i += 100) {
      const { data, error } = await query().in('id', older.slice(i, i + 100))
      if (error) throw error
      recent.push(...(data ?? []))
    }
    return { rows: recent, reviewedAt, total: recent.length }
  }

  const [cases, prices, nwdRows, { data: allRidersData }, { data: regions }, { data: productsData }] = await Promise.all([
    loadCases(),
    getPendingCmsModifications(history ? undefined : window),
    // Unverified refused stock is a physical carryover, separate from the CMS queue.
    fetchAll((from, to) => adminDb.from('deliveries')
      .select('id, customer_name, products, qty, status, delivery_date, rider_id')
      .eq('status', 'nwd').not('stock_verified', 'is', true)
      .order('delivery_date', { ascending: false }).order('id').range(from, to)),
    adminDb.from('riders').select('id, name, first_name, surname').eq('is_active', true).order('name'),
    adminDb.from('localities').select('name').eq('is_active', true).order('name'),
    adminDb.from('products').select('id,name,price,bundle_prices,sold_out,is_b1g1,has_variants').eq('is_active', true).order('name'),
  ])
  const pendingModifications = prices.modifications.filter(m => m.status === 'pending')
  const reviewedModifications = prices.modifications.filter(m => m.status !== 'pending')
  const uniqueRegions = [...new Set((regions ?? []).map(r => r.name).filter(Boolean))].sort()
  const allProducts = productsData ?? []
  const riderMap: Record<string, string> = {}
  
  // Build rider map from riders table
  for (const r of (allRidersData || [])) {
    const displayName = r.name || (r.first_name && r.surname ? `${r.first_name} ${r.surname}` : r.first_name || r.surname) || 'Unnamed Rider'
    riderMap[r.id] = displayName
  }
  
  // Only display names are needed to request a change.
  const allRiders = (allRidersData || []).map(r => ({
    id: r.id,
    name: r.name || (r.first_name && r.surname ? `${r.first_name} ${r.surname}` : r.first_name || r.surname) || 'Unnamed Rider',
    role: 'rider' as const
  }))
  
  const staged = cmsWork(cases.rows, cases.reviewedAt, window, history)
  const active = staged.filter(s => !s.treated)
  const done = staged.filter(s => s.treated)
  const nextAt = Math.min(window.nextMidnight,
    ...active.map(s => s.at + CMS_WINDOW_MS + 1),
    ...pendingModifications.map(m => Date.parse(m.created_at) + CMS_WINDOW_MS + 1))
  const queue = [...active].sort((a, b) =>
    (a.stage.postponedTo || '9999').localeCompare(b.stage.postponedTo || '9999'))
  const selected = history ? staged : (treated ? done : queue)
  const total = history ? cases.total : selected.length
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const view = history ? 'history' : treated ? 'treated' : 'active'
  const viewUrl = (n: number) => path + '?view=' + view + '&page=' + n
  if (page > pages) redirect(viewUrl(pages))
  const visible = history ? selected : selected.slice(offset, offset + pageSize)
  const toValidate = visible.filter(s => s.stage.kind === 'validate')
  const scheduledCms = visible.filter(s => s.stage.kind === 'scheduled')
  const pendingCms = visible.filter(s => s.stage.kind === 'pending')
  const reviewedCms = visible.filter(s => s.stage.kind === 'reviewed')
  const rowProps = { riderMap, riders: allRiders, regions: uniqueRegions, products: allProducts }

  // Van stock grouped BY RIDER, then merged per product.
  //
  // By rider first because the goods are physically on ONE named van - a
  // company-wide product total would tell him 6 Salt Cups exist somewhere but
  // not whose van to call. Product merge inside each rider reuses the same
  // `buildVanPiles` as the rider and contractor screens, so a product collapses
  // identically on every screen.
  const nwdByRider = new Map<string, { name: string; rows: typeof nwdRows }>()
  for (const d of (nwdRows || [])) {
    const key = d.rider_id || 'unassigned'
    const name = d.rider_id ? (riderMap[d.rider_id] || 'Unknown rider') : 'Unassigned'
    if (!nwdByRider.has(key)) nwdByRider.set(key, { name, rows: [] })
    nwdByRider.get(key)!.rows.push(d)
  }

  const vanByRider = [...nwdByRider.entries()]
    .map(([riderId, v]) => {
      const piles = buildVanPiles(
        (v.rows || []).map(r => ({
          id: r.id,
          product: r.products,
          qty: r.qty,
          status: r.status,
          deliveryDate: r.delivery_date,
          customerName: r.customer_name,
        })),
        today,
      )
      return {
        riderId,
        name: v.name,
        piles,
        units: vanTotal(piles),
        orders: (v.rows || []).length,
        stuckUnits: carriedOverTotal(piles, today),
      }
    })
    // Most stuck stock first - that is the rider to chase.
    .sort((a, b) => b.stuckUnits - a.stuckUnits || b.units - a.units)

  const vanUnitsTotal = vanByRider.reduce((s, r) => s + r.units, 0)
  const vanStuckTotal = vanByRider.reduce((s, r) => s + r.stuckUnits, 0)
  
  const tabs = [
    { key: 'active', name: 'Last 48 hours', href: path, count: history ? null : active.length + pendingModifications.length },
    { key: 'treated', name: 'Treated today', href: path + '?view=treated', count: history ? null : done.length + reviewedModifications.length },
    { key: 'history', name: 'History', href: path + '?view=history', count: null },
  ]
  const showPending = !treated ? pendingModifications : []
  const showDecided = treated || history ? reviewedModifications : []
  const paging = (position: string) => pages > 1 && (
    <nav aria-label={`CMS pages · ${position}`} className="flex items-center justify-between gap-2 text-sm">
      {page > 1 ? <Link prefetch={false} className="px-2 py-3 font-medium underline" href={viewUrl(page - 1)}>Previous</Link> : <span />}
      <span className="text-muted-foreground">{offset + 1}–{offset + visible.length} of {total} deliveries</span>
      {page < pages ? <Link prefetch={false} className="px-2 py-3 font-medium underline" href={viewUrl(page + 1)}>Next</Link> : <span />}
    </nav>
  )

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">CMS Review</h2>
        <CmsRefresh nextAt={history ? null : nextAt} />
      </div>
      <nav aria-label="CMS views" className="grid grid-cols-[1fr_1fr_auto] gap-1 rounded-2xl bg-muted p-1">
        {tabs.map(tab => (
          <Link key={tab.key} href={tab.href} prefetch={false} aria-current={view === tab.key ? 'page' : undefined}
            className={`flex min-h-12 flex-wrap items-center justify-center gap-x-2 rounded-xl px-2 py-2 text-center text-xs font-semibold sm:text-sm ${view === tab.key ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
            {tab.name}
            {tab.count !== null && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-foreground tabular-nums">{tab.count}</span>}
          </Link>
        ))}
      </nav>
      <p className="text-sm text-muted-foreground">
        {history ? 'All dates · CMS deliveries and price reviews. Older cases stay available here.'
          : treated ? 'Reviewed, rescheduled or decided since midnight in Mauritius.'
          : 'Open cases from the last 48 hours. Older cases stay in History.'}
      </p>
      {prices.error && <p role="alert" className="text-sm text-destructive">Price reviews could not be loaded. Refresh to retry.</p>}
      {page === 1 && !treated && <CmsCorrections history={history} />}
      {paging('top')}
      <CmsStageSection title="Postponements to validate" icon={<ShieldCheck className="size-5 text-amber-500" />}
        rows={toValidate} rowProps={rowProps} cardClassName="border-amber-500/40" />
      {page === 1 && <CmsPriceReview pending={showPending} reviewed={showDecided} />}
      {!treated && !history && <CmsVanStock vanByRider={vanByRider} vanUnitsTotal={vanUnitsTotal} vanStuckTotal={vanStuckTotal} />}
      <CmsStageSection title="Awaiting a decision" icon={<Clock className="size-5 text-amber-500" />}
        rows={pendingCms} rowProps={rowProps} />
      <CmsStageSection title="Confirmed for a new day" icon={<Calendar className="size-5 text-violet-500" />}
        rows={scheduledCms} rowProps={rowProps} />
      <CmsStageSection title={treated ? 'Reviewed today' : 'Reviewed and closed'} icon={<Check className="size-5 text-emerald-500" />}
        rows={reviewedCms} rowProps={rowProps} />
      {total === 0 && !prices.error && !showPending.length && !showDecided.length && (
        <p className="rounded-xl border p-6 text-center text-sm text-muted-foreground">
          {history ? 'No CMS records found.' : treated ? 'No CMS decisions recorded today.' : 'No open CMS cases in the last 48 hours.'}
        </p>
      )}
      {paging('bottom')}
    </div>
  )
}
