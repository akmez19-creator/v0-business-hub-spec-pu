import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { upcomingDeliveryDates, type Holiday } from '@/lib/orders/quick-order'
import { mauritiusNow } from '@/lib/business-date'

// Riders + the regions already allocated to them, used by the Ads Manager TV
// mode display. The source of truth for region allocation is the `localities`
// table (region -> contractor + default rider) - the same mapping the
// extension uses for "Delivered by" - NOT rider_region_defaults, which is
// only a per-delivery-day route ordering helper.
// Signed-in users only; read uses the service-role client since marketing
// viewers have no RLS grant on localities/contractors/riders.
export async function GET(request: Request) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) {
      return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 })
    }

    const admin = createAdminClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )

    // Optional explicit date (YYYY-MM-DD) - lets the panel show any past or
    // future delivery batch instead of only the active one
    const { searchParams } = new URL(request.url)
    const requestedDate = searchParams.get('date')
    const validRequested = requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) ? requestedDate : null

    // Today's date in Mauritius (UTC+4)
    const todayMu = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString().slice(0, 10)

    let batchDate: string | undefined
    if (validRequested) {
      batchDate = validRequested
    } else {
      // Same day the AI agent and Quick Order book new orders on (pin, else
      // cut-off / weekday scheme, skipping Sundays and closures).
      const { data: settings } = await admin
        .from('extension_settings')
        .select('cutoff_time, delivery_day_scheme, holidays, pinned_delivery_date')
        .eq('id', 1)
        .maybeSingle()
      if (settings) {
        const holidays: Holiday[] = Array.isArray(settings.holidays) ? settings.holidays : []
        const pinned = typeof settings.pinned_delivery_date === 'string' ? settings.pinned_delivery_date.slice(0, 10) : null
        batchDate = upcomingDeliveryDates(
          mauritiusNow(),
          settings.cutoff_time || '20:00',
          (settings.delivery_day_scheme as Record<string, string>) || {},
          holidays,
          1,
          pinned,
        )[0]
      }
    }
    if (!batchDate) {
      // Deliveries are scheduled AHEAD (entered today for the next working
      // day), so "today's clients" = the ACTIVE delivery batch: the nearest
      // delivery_date >= today that has rows; if none upcoming, the most
      // recent past batch.
      const { data: nextBatch } = await admin
        .from('deliveries')
        .select('delivery_date')
        .gte('delivery_date', todayMu)
        .order('delivery_date', { ascending: true })
        .limit(1)
      batchDate = nextBatch?.[0]?.delivery_date as string | undefined
      if (!batchDate) {
        const { data: prevBatch } = await admin
          .from('deliveries')
          .select('delivery_date')
          .lt('delivery_date', todayMu)
          .order('delivery_date', { ascending: false })
          .limit(1)
        batchDate = prevBatch?.[0]?.delivery_date as string | undefined
      }
    }

    const [{ data: localities }, { data: batchDeliveries }, { data: riderTargets }] = await Promise.all([
      admin
        .from('localities')
        .select('name, contractor:contractors(name), rider:riders(name)')
        .eq('is_active', true)
        .order('name', { ascending: true }),
      // The active batch's deliveries: explicit rider/contractor when
      // assigned, plus locality for allocation-based fallback attribution
      batchDate
        ? admin
            .from('deliveries')
            .select('customer_name, contact_1, locality, rider:riders(name), contractor:contractors(name)')
            .eq('delivery_date', batchDate)
        : Promise.resolve({ data: [] as any[] }),
      // Daily client targets, keyed by UPPER(name) to match assignee merging
      admin.from('riders').select('name, daily_target').eq('is_active', true),
    ])

    const targetByName = new Map<string, number>()
    for (const r of (riderTargets || []) as any[]) {
      if (r.name && r.daily_target != null) {
        targetByName.set(String(r.name).trim().toUpperCase(), Number(r.daily_target))
      }
    }

    // The SAME person can appear as a rider on some rows and a contractor on
    // others (e.g. rider "PATRICE" vs contractor "Patrice"), so merge
    // assignees by case-insensitive name - never by rider/contractor role.
    const assigneeKey = (riderName: string | null, contractorName: string | null) => {
      const name = riderName || contractorName
      return name ? name.trim().toUpperCase() : null
    }

    // Group allocated regions by assignee. isContractor stays true only when
    // the person is NEVER seen as a rider anywhere.
    const byAssignee = new Map<string, { name: string; isContractor: boolean; regions: string[] }>()
    for (const l of (localities || []) as any[]) {
      const riderName: string | null = l.rider?.name || null
      const contractorName: string | null = l.contractor?.name || null
      const key = assigneeKey(riderName, contractorName)
      if (!key || !l.name) continue
      const entry = byAssignee.get(key) || { name: riderName || contractorName!, isContractor: !riderName, regions: [] }
      // Seen as an actual rider on this row: prefer the rider identity
      if (riderName) {
        entry.isContractor = false
        entry.name = riderName
      }
      if (!entry.regions.includes(l.name)) entry.regions.push(l.name)
      byAssignee.set(key, entry)
    }

    // Locality name -> assignee key, for deliveries not yet explicitly
    // assigned a rider (most of the batch until dispatch happens)
    const localityToKey = new Map<string, string>()
    for (const l of (localities || []) as any[]) {
      const key = assigneeKey(l.rider?.name || null, l.contractor?.name || null)
      if (key && l.name) localityToKey.set(String(l.name).trim().toLowerCase(), key)
    }

    // The batch's DISTINCT clients per rider. Attribution: explicit rider on
    // the delivery first, then contractor, then the locality allocation map.
    // A client = unique customer (phone, else name). Deliveries that resolve
    // to nobody are tallied per-locality so the panel can say WHERE the
    // unassigned clients are.
    const clientsByAssignee = new Map<string, Set<string>>()
    const allClients = new Set<string>()
    const unassignedByLocality = new Map<string, Set<string>>()
    // Display name + role for assignees seen ONLY on deliveries (a rider with
    // clients but no locality allocated, e.g. "Rider x") - they must still
    // appear as their own row, not vanish into "Unassigned"
    const deliveryOnlyNames = new Map<string, { name: string; isContractor: boolean }>()
    for (const d of (batchDeliveries || []) as any[]) {
      const locality = String(d.locality || '').trim()
      const dRider: string | null = d.rider?.name || null
      const dContractor: string | null = d.contractor?.name || null
      const explicitKey = assigneeKey(dRider, dContractor)
      const key = explicitKey || localityToKey.get(locality.toLowerCase()) || null
      if (explicitKey && !byAssignee.has(explicitKey) && !deliveryOnlyNames.has(explicitKey)) {
        deliveryOnlyNames.set(explicitKey, { name: dRider || dContractor!, isContractor: !dRider })
      }
      const clientKey = (d.contact_1 || d.customer_name || '').trim().toLowerCase()
      if (!clientKey) continue
      allClients.add(clientKey)
      if (!key) {
        const locLabel = locality || 'Unknown locality'
        const set = unassignedByLocality.get(locLabel) || new Set<string>()
        set.add(clientKey)
        unassignedByLocality.set(locLabel, set)
        continue
      }
      const set = clientsByAssignee.get(key) || new Set<string>()
      set.add(clientKey)
      clientsByAssignee.set(key, set)
    }

    // Add delivery-only assignees to the panel with NO regions - their rows
    // show the client count plus a "no regions allocated" flag in the UI
    for (const [key, info] of deliveryOnlyNames) {
      if (!byAssignee.has(key)) {
        byAssignee.set(key, { name: info.name, isContractor: info.isContractor, regions: [] })
      }
    }

    // Unassigned breakdown: locality + client count, biggest first
    const unassignedLocalities = Array.from(unassignedByLocality.entries())
      .map(([name, set]) => ({ name, clients: set.size }))
      .sort((a, b) => b.clients - a.clients)

    // Most clients today first - the busiest riders lead the panel
    const riders = Array.from(byAssignee.entries())
      .map(([key, v]) => ({
        id: key,
        name: v.name,
        isContractor: v.isContractor,
        regions: v.regions,
        todayClients: clientsByAssignee.get(key)?.size || 0,
        // Daily client target (null when the assignee has none configured)
        target: targetByName.get(key) ?? null,
      }))
      .sort((a, b) => b.todayClients - a.todayClients || b.regions.length - a.regions.length || a.name.localeCompare(b.name))

    return NextResponse.json({
      success: true,
      riders,
      todayTotal: allClients.size,
      batchDate: batchDate || null,
      unassignedLocalities,
    })
  } catch (error) {
    console.error('riders-regions error:', error)
    return NextResponse.json({ success: false, error: 'Failed to load riders' }, { status: 500 })
  }
}
