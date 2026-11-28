import { redirect } from 'next/navigation'
import Link from 'next/link'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { DeliveriesTable } from '@/components/deliveries/deliveries-table'
import { DeliveryFilters } from '@/components/deliveries/delivery-filters'
import { ImportDeliveriesDialog } from '@/components/deliveries/import-dialog'
import { ReconcileDeliveriesDialog } from '@/components/deliveries/reconcile-dialog'
import { ExportDeliveriesDialog } from '@/components/deliveries/export-dialog'
import { AddDeliveryDialog } from '@/components/deliveries/add-delivery-dialog'
import { ClearDeliveriesDialog } from '@/components/deliveries/clear-deliveries-dialog'
import { Button } from '@/components/ui/button'
import { GitCompareArrows } from 'lucide-react'
import type { Profile, Delivery, Rider } from '@/lib/types'
import { loadCancelTrails, type TrailRow } from '@/lib/orders/cancel-trail'

const DEFAULT_PAGE_SIZE = 100
const ALLOWED_PAGE_SIZES = [50, 100, 500, 1000, 5000]

interface Props {
  searchParams: Promise<{
    status?: string
    region?: string
    rider?: string
    entry_date?: string
    delivery_date?: string
    search?: string
    order?: string
    page?: string
    pageSize?: string
  }>
}

export default async function AllDeliveriesPage({ searchParams }: Props) {
  const params = await searchParams
  const currentPage = parseInt(params.page || '1')
  const requestedPageSize = parseInt(params.pageSize || String(DEFAULT_PAGE_SIZE))
  const pageSize = ALLOWED_PAGE_SIZES.includes(requestedPageSize) ? requestedPageSize : DEFAULT_PAGE_SIZE
  const supabase = await createClient()
  const adminDb = createAdminClient()
  
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/auth/login')
  
  const { data: profile } = await adminDb
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single()
  
  if (!profile || !['admin', 'manager'].includes(profile.role) || (!profile.approved && profile.role !== 'admin') || user.email?.toLowerCase() === 'ai-agent@akmez.system') {
    redirect('/dashboard')
  }
  
  // Fetch localities for filtering
  const { data: localitiesData } = await adminDb
    .from('localities')
    .select('name')
    .eq('is_active', true)
  
  const regions = (localitiesData || []).map(l => l.name).sort()

  // Build base query for count
  let countQuery = adminDb
    .from('deliveries')
    .select('*', { count: 'exact', head: true })
  
  // Build query with filters
  let query = adminDb
    .from('deliveries')
    .select('*, delivery_verified_addresses(detail, locality, verified_at)')
    .order('entry_date', { ascending: false })
    .order('delivery_date', { ascending: false })
    .range((currentPage - 1) * pageSize, currentPage * pageSize - 1)
  
  const focusOrder = typeof params.order === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(params.order) ? params.order : null
  if (focusOrder) {
    query = query.eq('id', focusOrder)
    countQuery = countQuery.eq('id', focusOrder)
  }

  // Apply filters to both queries
  if (params.status && params.status !== 'all') {
    query = query.eq('status', params.status)
    countQuery = countQuery.eq('status', params.status)
  }
  
  if (params.region && params.region !== 'all') {
  // Filter by locality name directly
  query = query.eq('locality', params.region)
  countQuery = countQuery.eq('locality', params.region)
  }
  
  if (params.rider) {
    if (params.rider === 'unassigned') {
      query = query.is('rider_id', null)
      countQuery = countQuery.is('rider_id', null)
    } else if (params.rider !== 'all') {
      query = query.eq('rider_id', params.rider)
      countQuery = countQuery.eq('rider_id', params.rider)
    }
  }
  
  if (params.entry_date) {
    query = query.eq('entry_date', params.entry_date)
    countQuery = countQuery.eq('entry_date', params.entry_date)
  }
  
  if (params.delivery_date) {
    // Matches on the DUE day. Someone picking a date here is asking "what is
    // happening that day", and a rescheduled order belongs to its new day.
    // The table still shows both dates via DeliveryDateCell, so the original
    // van-day stays visible rather than being hidden by this filter.
    query = query.eq('active_date', params.delivery_date)
    countQuery = countQuery.eq('active_date', params.delivery_date)
  }
  
  if (params.search) {
    const searchFilter = `customer_name.ilike.%${params.search}%,contact_1.ilike.%${params.search}%,locality.ilike.%${params.search}%,products.ilike.%${params.search}%,index_no.ilike.%${params.search}%`
    query = query.or(searchFilter)
    countQuery = countQuery.or(searchFilter)
  }
  
  // Execute queries
  const [{ data: deliveries }, { count: totalCount }] = await Promise.all([
    query,
    countQuery
  ])
  
  const totalPages = Math.ceil((totalCount || 0) / pageSize)

  // Resolve the agent (profile) that created each delivery so the table can
  // show who made the entry. Only fetch the profiles referenced on this page.
  const creatorIds = Array.from(
    new Set((deliveries || []).map(d => d.created_by).filter(Boolean))
  ) as string[]

  let deliveriesWithAgent = deliveries || []
  if (creatorIds.length > 0) {
    const { data: creatorProfiles } = await adminDb
      .from('profiles')
      .select('id, name, email')
      .in('id', creatorIds)

    const nameById = new Map(
      (creatorProfiles || []).map(p => [p.id, p.name || p.email || null])
    )
    deliveriesWithAgent = (deliveries || []).map(d => ({
      ...d,
      agent_name: d.created_by ? (nameById.get(d.created_by) ?? null) : null,
    }))
  }

  const deliveryIds = deliveriesWithAgent.filter((d) => ['pending', 'assigned', 'cms', 'nwd'].includes(d.status)).map((d) => d.id)
  const callQueries = []
  for (let i = 0; i < deliveryIds.length; i += 200) {
    callQueries.push(adminDb.from('order_confirmation_calls').select('delivery_id').eq('outcome', 'cancelled').in('delivery_id', deliveryIds.slice(i, i + 200)))
  }
  const [{ trails, replaces }, cancellationPages] = await Promise.all([
    loadCancelTrails(adminDb, deliveriesWithAgent as TrailRow[]),
    Promise.all(callQueries),
  ])
  const cancelledOnCallIds = cancellationPages.flatMap(({ data }) => (data ?? []).map((row) => row.delivery_id as string))
  deliveriesWithAgent = deliveriesWithAgent.map((d) => ({
    ...d,
    cancel_trail: trails.get(d.id) ?? null,
    replaces: replaces.get(d.id) ?? null,
  }))

  // regions (locality names) already fetched above
  
  // Get riders from riders table
  const { data: riders } = await adminDb
    .from('riders')
    .select('*')
    .eq('is_active', true)
    .order('name')
  
  const { data: contractors } = await adminDb
    .from('profiles')
    .select('*')
    .eq('role', 'contractor')
    .eq('approved', true)
  
  const ridersForFilter = (riders || []).map(r => ({ id: r.id, name: r.name }))

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold text-foreground">All Deliveries</h2>
          <p className="text-muted-foreground">
            View and manage all delivery records ({(totalCount || 0).toLocaleString()} total)
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <ClearDeliveriesDialog />
          <ExportDeliveriesDialog />
          <ImportDeliveriesDialog />
          <ReconcileDeliveriesDialog>
            <Button variant="outline">
              <GitCompareArrows className="w-4 h-4 mr-2" />
              Reconcile Month
            </Button>
          </ReconcileDeliveriesDialog>
          <AddDeliveryDialog />
        </div>
      </div>

      {focusOrder && <p className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3 text-sm">Showing one order <Link className="font-medium text-primary underline" href="/dashboard/deliveries/all">Show all deliveries</Link></p>}
      <DeliveryFilters 
        regions={regions as string[]} 
        riders={ridersForFilter}
      />
      
      {cancellationPages.some(({ error }) => error) && <p role="status" className="rounded-lg border border-destructive/40 p-3 text-sm">Some call cancellation warnings could not load. Check Confirmation calls before sending an order.</p>}
      <DeliveriesTable 
        deliveries={deliveriesWithAgent as Delivery[]}
        cancelledOnCallIds={cancelledOnCallIds}
        riders={(riders || []) as Rider[]}
        contractors={(contractors || []) as Profile[]}
        currentPage={currentPage}
        totalPages={totalPages}
        totalCount={totalCount || 0}
        pageSize={pageSize}
        allowedPageSizes={ALLOWED_PAGE_SIZES}
      />
    </div>
  )
}
