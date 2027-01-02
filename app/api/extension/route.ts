import { customerReplyUrl } from '@/lib/customer-brand'
import { productFieldsFor, productFieldsForRows } from '@/lib/orders/product-identity'
import { creationSetQuantity } from '@/lib/orders/creation-set-quantity'
import { quickPairLabel, quickPairRequest, saveQuickPair, verifyQuickPair } from '@/lib/orders/quick-pair-server'
import { canManageAi } from '@/lib/mega-ai/management'
import { createClient } from '@/lib/supabase/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { NextRequest, NextResponse } from 'next/server'
import { v4 as uuidv4 } from 'uuid'
import { canRideWith, differentRecipients } from '@/lib/inbox/ride-with'
import { todayInMauritius } from '@/lib/business-date'
import { extractLandlines, extractPhones, firstDeliveryDate, localContactDigits } from '@/lib/orders/quick-order'
import { reviewMatches } from '@/lib/inbox/address-review'
import { AI_AGENT_EMAIL } from '@/lib/inbox-ai-agent/contract'
import { loadWhatsAppDraftContext } from '@/lib/whatsapp/draft-context'
import { WhatsAppDraftBlocked } from '@/lib/whatsapp/draft-policy'
import { WhatsAppScopeError } from '@/lib/whatsapp/number-scope'
import { checkWhatsAppDeliveryPin } from '@/lib/whatsapp/delivery-pin-check'
import { isCurrentPinCutoff } from '@/lib/whatsapp/delivery-pin'
import { resolveRegionAllocation } from '@/lib/allocation/resolve'
import { settle } from '@/lib/orders/follow-up'
import { duplicateMessage, findDuplicate, orderPhone, LIVE_ORDER_STATUSES, type ExistingOrder } from '@/lib/orders/duplicate-order'

// CORS headers for Chrome extension
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

// Handle preflight requests
export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders })
}

// Helper to get user from Authorization header token
async function getUserFromToken(request: NextRequest) {
  const authHeader = request.headers.get('Authorization')
  const refreshToken = request.headers.get('X-Refresh-Token')
  
  if (!authHeader?.startsWith('Bearer ')) {
    return null
  }
  
  const accessToken = authHeader.replace('Bearer ', '')
  
  // Create admin client for database operations
  const adminSupabase = createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )
  
  // Create anon client and set the session to validate the token
  const anonSupabase = createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  )
  
  // Set the session on the anon client - this validates the token
  const { data: sessionData, error: sessionError } = await anonSupabase.auth.setSession({
    access_token: accessToken,
    refresh_token: refreshToken || ''
  })
  
  if (sessionError || !sessionData.user) {
    // Try direct getUser as fallback (works with service role)
    const { data: { user }, error } = await adminSupabase.auth.getUser(accessToken)
    if (error || !user) {
      return null
    }
    return { user, supabase: adminSupabase }
  }
  
  return { user: sessionData.user, supabase: adminSupabase }
}

// GET - Fetch products and regions for extension
export async function GET(request: NextRequest) {
  try {
    // Try token auth first
    const tokenAuth = await getUserFromToken(request)
    
    let user = tokenAuth?.user ?? null
    let supabase = tokenAuth?.supabase
    
    // Fallback to cookie auth
    if (!user) {
      const cookieSupabase = await createClient()
      const { data: { user: cookieUser } } = await cookieSupabase.auth.getUser()
      user = cookieUser
      supabase = cookieSupabase as any
    }
    
    if (!user || !supabase) {
      return NextResponse.json({ 
        authenticated: false,
        products: [],
        regions: []
      }, { headers: corsHeaders })
    }
    
    // Get products with images, pricing, and variants
    const { data: products } = await supabase
      .from('products')
      .select('id, name, price, image_url, bundle_prices, is_b1g1, has_variants')
      .eq('is_active', true)
      .order('name', { ascending: true })
    
    // Get variants for products that have them
    const productsWithVariants = products?.filter(p => p.has_variants).map(p => p.id) || []
    let variantsMap: Record<string, any[]> = {}
    
    if (productsWithVariants.length > 0) {
      const { data: variants } = await supabase
        .from('product_variants')
        .select('id, product_id, attribute_name, attribute_value, quantity, price_override')
        .in('product_id', productsWithVariants)
        .eq('is_active', true)
        .order('attribute_name', { ascending: true })
      
      // Group variants by product_id
      for (const v of variants || []) {
        if (!variantsMap[v.product_id]) variantsMap[v.product_id] = []
        variantsMap[v.product_id].push(v)
      }
    }
    
    // Attach variants to products
    const productsWithVariantData = (products || []).map(p => ({
      ...p,
      variants: variantsMap[p.id] || []
    }))
    
    // Get localities (regions) with their assigned contractor / default rider
    const { data: localities } = await supabase
      .from('localities')
      .select('name, district, contractor:contractors(name), rider:riders(name)')
      .eq('is_active', true)
      .order('name', { ascending: true })
    
    const regions = (localities || []).map(l => l.name)
    // Lead Desk's locality cross-check compares districts (Cedric, 3 Dec: "Cite
    // la chaux Mahébourg" booked on Mare La Chaux, Flacq). The extension ignores it.
    const regionDistrict: Record<string, string | null> = Object.fromEntries((localities || []).map((l: { name: string; district?: string | null }) => [l.name, l.district ?? null]))
    // Map: region name -> { contractor, rider } for delivery display in the widget
    const regionDelivery: Record<string, { contractor: string; rider: string | null }> = {}
    for (const l of (localities || []) as any[]) {
      if (l.contractor?.name) {
        regionDelivery[l.name] = {
          contractor: l.contractor.name,
          rider: l.rider?.name || null,
        }
      }
    }
    
    // Get worktime data for the user. Mauritius day: a shift started at 01:00
    // local belongs to today, but UTC still calls it yesterday.
    const today = todayInMauritius()
    const { data: todayShift } = await supabase
      .from('staff_shifts')
      .select('*')
      .eq('staff_id', user.id)
      .eq('staff_type', 'profile')
      .eq('shift_date', today)
      .single()
    
    // Get recent history (last 7 days)
    const weekAgo = new Date()
    weekAgo.setDate(weekAgo.getDate() - 7)
    
    const { data: history } = await supabase
      .from('staff_shifts')
      .select('shift_date, actual_clock_in, actual_clock_out, status')
      .eq('staff_id', user.id)
      .eq('staff_type', 'profile')
      .gte('shift_date', weekAgo.toISOString().split('T')[0])
      .order('shift_date', { ascending: false })
      .limit(7)
    
    // Get the user's role (controls whether they can edit shared settings)
    const { data: profile, error: roleError } = await supabase
      .from('profiles')
      .select('role, approved')
      .eq('id', user.id)
      .single()
    const role = profile?.role || null
    const editor = !roleError && await canManageAi(user, profile)

    // Get shared, admin-configured extension settings (single row, id=1)
    const { data: settingsRow } = await supabase
      .from('extension_settings')
      .select('name_selectors, phone_selectors, adid_selectors, cutoff_time, page_mappings, delivery_day_scheme, holidays, message_selectors, sendbox_selectors, ai_reply_prompt, pinned_delivery_date')
      .eq('id', 1)
      .single()
    const settings = {
      nameSelectors: settingsRow?.name_selectors || [],
      phoneSelectors: settingsRow?.phone_selectors || [],
      adidSelectors: settingsRow?.adid_selectors || [],
      cutoffTime: settingsRow?.cutoff_time || '20:00',
      // Admin-pinned general delivery date; readers ignore it once it has passed.
      pinnedDeliveryDate: typeof settingsRow?.pinned_delivery_date === 'string' ? settingsRow.pinned_delivery_date : null,
      pageMappings: settingsRow?.page_mappings || [],
      // Per-weekday delivery-date scheme (order weekday -> target weekday)
      deliveryDayScheme: settingsRow?.delivery_day_scheme || {},
      // Admin-managed non-delivery days (public holidays, moon-based, cyclone/rain closures)
      holidays: Array.isArray(settingsRow?.holidays) ? settingsRow.holidays : [],
      // Selectors for reading the customer's messages + the reply/send box, and
      // the business context prompt used for AI-drafted replies
      messageSelectors: settingsRow?.message_selectors || [],
      sendboxSelectors: settingsRow?.sendbox_selectors || [],
      aiReplyPrompt: editor && typeof settingsRow?.ai_reply_prompt === 'string' ? settingsRow.ai_reply_prompt : '',
    }

    const isClockedIn = todayShift?.status === 'in_progress' && todayShift?.actual_clock_in
    const clockInTime = todayShift?.actual_clock_in || null
    
    // Calculate today's hours
    let todayHours = 0
    if (todayShift?.actual_clock_in && todayShift?.actual_clock_out) {
      const start = new Date(todayShift.actual_clock_in)
      const end = new Date(todayShift.actual_clock_out)
      todayHours = (end.getTime() - start.getTime()) / (1000 * 60 * 60)
    }
    
    // Format history
    const formattedHistory = (history || []).map(h => {
      let hours = '0.00'
      if (h.actual_clock_in && h.actual_clock_out) {
        const start = new Date(h.actual_clock_in)
        const end = new Date(h.actual_clock_out)
        hours = ((end.getTime() - start.getTime()) / (1000 * 60 * 60)).toFixed(2)
      }
      return {
        date: new Date(h.shift_date).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }),
        hours,
        status: h.status
      }
    })
    
return NextResponse.json({
  authenticated: true,
  products: productsWithVariantData || [],
      regions,
      regionDelivery,
      regionDistrict,
      role,
      settings,
      worktime: {
        isClockedIn,
        clockInTime,
        todayHours,
        history: formattedHistory
      }
    }, { headers: corsHeaders })
  } catch (error) {
    console.error('Extension API error:', error)
    return NextResponse.json({ 
      authenticated: false, 
      error: 'Failed to fetch data' 
    }, { 
      status: 500, 
      headers: corsHeaders 
    })
  }
}

// POST - Create a new order from extension
export async function POST(request: NextRequest) {
  try {
    // Try token auth first
    const tokenAuth = await getUserFromToken(request)
    
    let user = tokenAuth?.user ?? null
    let supabase = tokenAuth?.supabase
    
    // Fallback to cookie auth
    if (!user) {
      const cookieSupabase = await createClient()
      const { data: { user: cookieUser } } = await cookieSupabase.auth.getUser()
      user = cookieUser
      supabase = cookieSupabase as any
    }
    
    if (!user || !supabase) {
      return NextResponse.json({ 
        success: false, 
        error: 'Not authenticated. Please sign in to Made by Moris first.'
      }, { 
        status: 401, 
        headers: corsHeaders 
      })
    }
    
    // Get user profile to verify they can create orders
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, name, email, approved')
      .eq('id', user.id)
      .single()
    
    if (!profile || !['admin', 'manager', 'marketing_agent', 'marketing_back_office', 'marketing_front_office'].includes(profile.role)) {
      return NextResponse.json({ 
        success: false, 
        error: `Not authorized to create orders - this login is ${profile?.role ? `a ${String(profile.role).replace('_', ' ')} account` : 'not set up'}. Switch to your Marketing account (menu > Switch account) and try again.` 
      }, { 
        status: 403, 
        headers: corsHeaders 
      })
    }
    
    const body = await request.json()
    const pairRequest = body.quickPairId !== undefined ? quickPairRequest.safeParse(body) : null
    if (pairRequest && (profile.approved !== true || user.email?.toLowerCase() === AI_AGENT_EMAIL ||
        profile.email?.toLowerCase() === AI_AGENT_EMAIL)) {
      return NextResponse.json({ success: false, error: 'Only approved staff can create a two-product order.' }, { status: 403, headers: corsHeaders })
    }
    if (pairRequest && !pairRequest.success) {
      return NextResponse.json({ success: false, error: 'Choose two different products for a new sale and check the customer, phone, business and delivery date.' }, { status: 400, headers: corsHeaders })
    }
    const pair = pairRequest?.data
    const { customerName, contact1, contact2, region, products, qty, notes, adId, pageCode, salesType, returnProduct, productLines, parentDeliveryId, sourceDeliveryId, outValue, returnQty } = body
    let deliveryDate: string | undefined = typeof body.deliveryDate === 'string' && body.deliveryDate ? body.deliveryDate : undefined
    let amount: number = Number(body.amount) || 0

    // An exchange or trade-in points at the delivered order it replaces. Only a
    // row on the same phone may be linked; for an exchange anything else is
    // dropped silently (the amount stays 0 either way), for a trade-in the link
    // is what the money is read from, so it is required.
    let sourceId: string | null = null
    let sourceRow: { id: string; products: string | null; qty: number | null; amount: number | string | null } | null = null
    if (typeof sourceDeliveryId === 'string' && /^[0-9a-f-]{36}$/i.test(sourceDeliveryId)) {
      const { data: source } = await supabase
        .from('deliveries')
        .select('id, contact_1, contact_2, products, qty, amount')
        .eq('id', sourceDeliveryId)
        .maybeSingle()
      const local = (v: unknown) => String(v || '').replace(/\D/g, '').replace(/^230(?=\d{8}$)/, '')
      if (source && [source.contact_1, source.contact_2].some((c) => c && local(c) === local(contact1))) {
        sourceId = source.id
        sourceRow = source
      }
    }
    const isTradeInOrder = String(salesType || '').toLowerCase() === 'trade_in'
    let manualTradeInNote: string | null = null
    if (isTradeInOrder && !sourceRow) {
      // MANUAL TRADE-IN (owner, 8 Nov): no past order on this number (bought under another number, walk-in, before the
      // system). The agent names the item coming back and what the client paid; same settlement rule as a linked one.
      const credit = Math.max(0, Number((body as { tradeInCredit?: unknown }).tradeInCredit) || 0)
      const item = typeof returnProduct === 'string' ? returnProduct.trim() : ''
      if (!item) {
        return NextResponse.json(
          { success: false, error: 'A trade-in needs the item coming back: pick the past order, or name the item and what the client paid for it.' },
          { status: 409, headers: corsHeaders },
        )
      }
      amount = settle({ kind: 'trade_in', orderAmount: credit, orderQty: 1, returnQty: 1, outValue: Number(outValue) || 0, allowance: 0 }).amount
      manualTradeInNote = `Manual trade-in: ${item} coming back, credit Rs ${credit} (no past order on this number)`
    }
    if (sourceRow && isTradeInOrder) {
      // The door money is never the browser's to decide: credit = what they paid
      // for the units coming back, less the catalogue value of what goes out.
      const settlement = settle({
        kind: 'trade_in',
        orderAmount: Number(sourceRow.amount || 0),
        orderQty: sourceRow.qty,
        returnQty: Math.max(1, Number(returnQty) || Number(sourceRow.qty) || 1),
        outValue: Number(outValue) || 0,
        allowance: 0,
      })
      amount = settlement.amount
    }

    // An add-on rides with an order that is still open for the same phone. Verify
    // that before linking, so a stale panel can never attach a row to a delivered,
    // cancelled or someone else's order.
    let rescheduledDrop: string | null = null
    let parentId: string | null = null
    if (typeof parentDeliveryId === 'string' && /^[0-9a-f-]{36}$/i.test(parentDeliveryId)) {
      const { data: parent } = await supabase
        .from('deliveries')
        .select('id, contact_1, status, parent_delivery_id, delivery_date, active_date, rescheduled_to, reschedule_requested_to, reschedule_validated_at, medium, locality, customer_name')
        .eq('id', parentDeliveryId)
        .maybeSingle()
      const samePhone = parent && String(parent.contact_1 || '').replace(/\D/g, '').replace(/^230(?=\d{8}$)/, '') === String(contact1 || '').replace(/\D/g, '').replace(/^230(?=\d{8}$)/, '')
      if (!parent || !samePhone || !['pending', 'assigned'].includes(parent.status)) {
        return NextResponse.json(
          { success: false, error: 'The order this item should be added to is no longer open for this number. Refresh and create it as a new order instead.' },
          { status: 409, headers: corsHeaders },
        )
      }
      if (differentRecipients(customerName, parent.customer_name)) {
        return NextResponse.json(
          { success: false, error: 'The open order is under a different name. Verify the recipient before linking another item.' },
          { status: 409, headers: corsHeaders },
        )
      }
      // Same rule as the panel and the AI: the drop must still be ahead and in this business.
      if (parent.reschedule_requested_to || (parent.rescheduled_to && (!parent.reschedule_validated_at || parent.active_date !== parent.rescheduled_to))) {
        return NextResponse.json({ success: false, error: 'Check the pending delivery date with Dispatch before adding an item.' }, { status: 409, headers: corsHeaders })
      }
      rescheduledDrop = parent.rescheduled_to ?? null
      if (!canRideWith({ deliveryDate: parent.active_date ?? parent.delivery_date, business: parent.medium }, todayInMauritius(), typeof pageCode === 'string' ? pageCode : null)) {
        return NextResponse.json(
          { success: false, error: 'That open order is dated in the past or belongs to the other business, so a new item cannot ride with it. Create this as a new order.' },
          { status: 409, headers: corsHeaders },
        )
      }
      if (user.email?.toLowerCase() === AI_AGENT_EMAIL &&
          (!parent.locality || !reviewMatches(body.addressReview, parent.locality))) {
        return NextResponse.json({ success: false, error: 'Check the delivery area of the open order before adding an item.' }, { status: 409, headers: corsHeaders })
      }
      // Always point at the root order so every add-on of one drop shares a parent.
      parentId = parent.parent_delivery_id || parent.id
    }

    // Agents can log the order as Sale / Exchange / Trade In / Refund / Drop Off
    const ALLOWED_SALES_TYPES = ['sale', 'exchange', 'trade_in', 'refund', 'drop_off']
    const orderSalesType = ALLOWED_SALES_TYPES.includes(String(salesType || '').toLowerCase())
      ? String(salesType).toLowerCase()
      : 'sale'
    
    // Validate required fields
    if (!customerName?.trim()) {
      return NextResponse.json({ success: false, error: 'Customer name is required' }, { status: 400, headers: corsHeaders })
    }
    if (!contact1?.trim()) {
      return NextResponse.json({ success: false, error: 'Contact 1 is required' }, { status: 400, headers: corsHeaders })
    }
    if (!region?.trim()) {
      return NextResponse.json({ success: false, error: 'Region is required' }, { status: 400, headers: corsHeaders })
    }
    if (!pair && !products) {
      return NextResponse.json({ success: false, error: 'At least one product is required' }, { status: 400, headers: corsHeaders })
    }
    
    // Generate reply token
    const replyToken = uuidv4()
    
    const localityName = region.trim().split('/')[0].trim()
    if (user.email?.toLowerCase() === AI_AGENT_EMAIL && orderSalesType === 'sale' &&
        !reviewMatches(body.addressReview, localityName)) {
      return NextResponse.json({ success: false, error: 'The AI booking has no matching delivery area review.' }, { status: 409, headers: corsHeaders })
    }
    
    // Enforce delivery rules server-side so a stale extension can never slip an
    // order onto a Sunday or an admin-configured non-delivery day (public
    // holiday, moon-based holiday, or cyclone/rain closure). Push forward to the
    // first working day on/after the requested date.
    const { data: hSettings, error: settingsError } = await supabase
      .from('extension_settings')
      .select('holidays, cutoff_time, delivery_day_scheme, pinned_delivery_date, page_mappings')
      .eq('id', 1)
      .single()
    if (pair && (settingsError || !hSettings)) {
      return NextResponse.json({ success: false, error: 'Could not check the business and delivery settings. Try again.' }, { status: 503, headers: corsHeaders })
    }
    if (pair && (!Array.isArray(hSettings?.page_mappings) ||
        !hSettings.page_mappings.some((mapping: { code?: string }) => mapping?.code === pair.pageCode))) {
      return NextResponse.json({ success: false, error: 'Choose a listed business for this sale.' }, { status: 409, headers: corsHeaders })
    }
    const holidayList: Array<{ start: string; end: string }> = Array.isArray(hSettings?.holidays) ? hSettings.holidays : []
    // THE RULE DECIDES THE EARLIEST DAY, NOT THE PANEL. Agents keep the panel open for hours: a date computed
    // last night ("tomorrow" = today) was still submitted at 13:00, and the AI between 00:00 and 04:00 Mauritius
    // read the UTC clock as yesterday. Both booked same-day deliveries after the vans had left (Vishal, Clemy,
    // Kursley on 4 Nov). Anything earlier than the rule's first day is lifted to it; later days stand.
    const nowMU = new Date(new Date().toLocaleString('en-US', { timeZone: 'Indian/Mauritius' }))
    const earliestDeliveryDate = firstDeliveryDate(nowMU, String(hSettings?.cutoff_time ?? '20:00'), (hSettings?.delivery_day_scheme as Record<string, string | number | null | undefined>) ?? {}, holidayList, typeof hSettings?.pinned_delivery_date === 'string' ? hSettings.pinned_delivery_date : null)
    const sameDayAllowed = body.allowSameDay === true && ['admin', 'manager', 'storekeeper'].includes(String(profile?.role ?? ''))
    let deliveryDateLifted: string | null = null
    if (!sameDayAllowed && typeof deliveryDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(deliveryDate) && deliveryDate < earliestDeliveryDate) {
      if (pair) {
        return NextResponse.json({ success: false, error: `Choose a delivery date on or after ${earliestDeliveryDate} for both products.` }, { status: 409, headers: corsHeaders })
      }
      deliveryDateLifted = deliveryDate
      deliveryDate = earliestDeliveryDate
    }
    const ymdUTC = (d: Date) => d.toISOString().split('T')[0]
    const isNonWorkingDay = (d: Date) => {
      if (d.getUTCDay() === 0) return true // Sunday
      const s = ymdUTC(d)
      return holidayList.some(h => h.start && s >= h.start && s <= (h.end || h.start))
    }
    // Mauritius, not UTC: between midnight and 04:00 local the UTC date is
    // still yesterday, which dated the order a day into the past.
    const requested = deliveryDate || earliestDeliveryDate
    const safeDate = new Date(requested + 'T00:00:00Z')
    // A day the agent CHOSE (and may already have promised to the customer) is
    // never moved behind their back: refuse with the reason so they pick again.
    // Only the implicit "today" default is pushed to the next working day.
    if (deliveryDate && isNonWorkingDay(safeDate)) {
      const holiday = holidayList.find(h => h.start && requested >= h.start && requested <= (h.end || h.start)) as { label?: string } | undefined
      const reason = safeDate.getUTCDay() === 0 ? 'a Sunday' : holiday?.label ? `a holiday (${holiday.label})` : 'a closed day'
      return NextResponse.json(
        { success: false, error: `${requested} is ${reason} - no deliveries that day. Choose another delivery date.` },
        { status: 409 },
      )
    }
    let guard = 0
    while (isNonWorkingDay(safeDate) && guard < 60) { safeDate.setUTCDate(safeDate.getUTCDate() + 1); guard++ }
    const resolvedDeliveryDate = ymdUTC(safeDate)
    if (rescheduledDrop && resolvedDeliveryDate !== rescheduledDrop) {
      return NextResponse.json({ success: false, error: 'The drop was rescheduled. Refresh and use its approved day before adding another item.' }, { status: 409, headers: corsHeaders })
    }

    // Route code, contractor and rider for this locality ON THE DAY IT SHIPS.
    // Orders are taken up to 18 days ahead, so the standing map alone would
    // name whoever covers the locality today; a day assignment for the
    // delivery date outranks it.
    const allocation = await resolveRegionAllocation(supabase, localityName, resolvedDeliveryDate)
    if (pair && (!allocation.localityId || allocation.localityName !== pair.region)) {
      return NextResponse.json({ success: false, error: 'Could not verify this locality. Select the delivery area again.' }, { status: 409, headers: corsHeaders })
    }

    // Fields shared by every row created for this order (mirrors the import
    // sheet: INDEX and Payment Method stay blank, RTE comes from the locality)
    const nowIso = new Date().toISOString()
    const baseRow = {
      customer_name: customerName.trim(),
      contact_1: contact1.trim(),
      contact_2: contact2?.trim() || null,
      locality: localityName,
      rte: allocation.routeCode,
      contractor_id: allocation.contractorId,
      rider_id: allocation.riderId,
      assigned_at: allocation.contractorId ? nowIso : null,
      sales_type: orderSalesType,
      notes: [notes?.trim() || null, manualTradeInNote].filter(Boolean).join(' | ') || null,
      // For Exchange / Trade In, the product the client is returning (what the
      // rider must collect) so stock reconciliation stays accurate.
      return_product: (typeof returnProduct === 'string' && returnProduct.trim()) ? returnProduct.trim() : null,
      // Follow-up conversion reads this to find the sale the exchange or trade-in came from.
      source_delivery_id: orderSalesType === 'exchange' || orderSalesType === 'trade_in' ? sourceId : null,
      ad_id: adId?.trim() || null,
      parent_delivery_id: parentId,
      status: 'pending',
      entry_date: nowIso.split('T')[0],
      delivery_date: resolvedDeliveryDate,
      created_by: user.id,
      // MEDIUM carries the source page code (e.g. MBM / DBM) like the import
      // sheet; falls back to "Extension" when no page was detected
      medium: (typeof pageCode === 'string' && pageCode.trim()) ? pageCode.trim().slice(0, 20) : 'Extension',
    }

    // Cookie-authenticated staff need the server client for the existing
    // deliveries insert and for a complete check across all agents' orders.
    const writeClient = process.env.SUPABASE_SERVICE_ROLE_KEY
      ? createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
      : supabase
    const verifiedPair = pair ? await verifyQuickPair(writeClient, pair) : null
    if (verifiedPair && !verifiedPair.catalogue) {
      return NextResponse.json({ success: false, error: verifiedPair.error }, { status: verifiedPair.status, headers: corsHeaders })
    }

    // Normalise the per-product lines sent by the extension. Each valid line
    // becomes its own delivery entry. Exchange / Trade In stay as a single
    // combined row because their amount is calculated at the order level.
    const validLines = verifiedPair?.lines ?? (Array.isArray(productLines)
      ? productLines.filter((l: any) => l && typeof l.name === 'string' && l.name.trim())
      : [])
    const splitPerProduct = validLines.length > 0 && orderSalesType !== 'exchange' && orderSalesType !== 'trade_in'

    // Preserve the legacy packaging rules for other offers. Plain single-tier
    // sales are checked against the original input once the product ID is known.
    const { data: setProducts, error: setError } = verifiedPair
      ? { data: verifiedPair.catalogue, error: null }
      : await supabase.from('products')
        .select('id, name, price, bundle_prices, is_b1g1, has_variants, promo_price, product_variants(id)')
        .eq('is_active', true).or('price.eq.0,price.is.null').not('bundle_prices', 'is', null)
    const setSizeByName = new Map<string, number>()
    for (const p of setProducts ?? []) {
      const sizes = Object.keys((p.bundle_prices as Record<string, unknown>) ?? {}).map((k) => Number.parseInt(k, 10)).filter((n) => n > 1)
      if (sizes.length) setSizeByName.set(String(p.name).trim().toLowerCase(), Math.min(...sizes))
    }
    const inSets = (name: string, q: number) => {
      const size = setSizeByName.get(name.trim().toLowerCase()) ?? 0
      return size > 1 && q >= size ? Math.ceil(q / size) : q
    }

    // Each row gets its own unique reply token (one product = one entry = one reply link)
    const rows = splitPerProduct
      ? validLines.map((l: any, i: number) => ({
          ...baseRow,
          // Both rows are inserted in one statement. A retry of this pair
          // reuses the root PK, so a second copy cannot be committed.
          ...(pair ? {
            id: i === 0 ? pair.quickPairId : uuidv4(),
            parent_delivery_id: i === 0 ? null : pair.quickPairId,
            ad_id: i === 0 && l.productId === pair.adProductId ? baseRow.ad_id : null,
          } : {}),
          products: l.name.trim(),
          qty: pair ? l.qty : inSets(l.name, Number(l.qty) > 0 ? Number(l.qty) : 1),
          amount: Number(l.amount) >= 0 ? Number(l.amount) : 0,
          reply_token: uuidv4(),
          reply_token_created_at: nowIso,
        }))
      : [{
          ...baseRow,
          products: products,
          qty: inSets(String(products ?? ''), qty || 1),
          amount: amount || 0,
          reply_token: replyToken,
          reply_token_created_at: nowIso,
        }]

    // REFUSE A SECOND COPY OF AN ORDER THAT ALREADY EXISTS.
    // This has to be here rather than in the panel: the duplicates measured on
    // 23 Sep were created seconds apart by two different agents, whose panels
    // were both drawn before either order existed, so neither could have warned
    // anyone. The database at insert time is the only place that sees both.
    if (!pair) {
      const phones = [...new Set(rows.map((r: { contact_1?: string | null }) => orderPhone(r.contact_1)).filter(Boolean))]
      if (phones.length) {
        const { data: liveOrders } = await supabase
          .from('deliveries')
          .select('id, contact_1, products, delivery_date, active_date, status, cancelled_at, qty, order_code, customer_name')
          .in('status', [...LIVE_ORDER_STATUSES])
          .is('cancelled_at', null)
          // ACTIVE day, not the original booking date: Paul Alex's 1 Nov humidifier postponed to 5 Nov was invisible
          // to this check on `delivery_date`, so a second copy for 5 Nov went straight onto the same van (5 Nov).
          .eq('active_date', resolvedDeliveryDate)
        for (const row of rows as { products: string | null; contact_1: string | null; delivery_date: string | null }[]) {
          const clash = findDuplicate(
            { products: row.products, contact1: row.contact_1, deliveryDate: row.delivery_date },
            (liveOrders || []) as ExistingOrder[],
          )
          if (clash) {
            return NextResponse.json(
              { success: false, error: duplicateMessage(clash, String(row.products || 'This product')), duplicateOf: clash.id },
              { status: 409, headers: corsHeaders },
            )
          }
        }
      }
    }

    // List name ("... - B1G1", "... - Set of 3") stamped at booking, same as the AD list does.
    {
      const fields = await productFieldsForRows(writeClient, rows.map((row, i) => ({
        products: row.products, productId: splitPerProduct ? validLines[i].productId : undefined,
      })))
      for (const [i, row] of rows.entries()) {
        const product = setProducts?.find(p => p.id === fields[i].product_id)
        if (pair) {
          const label = quickPairLabel(product, fields[i].list_product)
          if (fields[i].product_id !== pair.productLines[i].productId || !label) {
            return NextResponse.json({ success: false, error: 'Could not verify both catalogue products and their pack labels. Check both offers before saving.' }, { status: 409, headers: corsHeaders })
          }
          fields[i].list_product = label
        }
        Object.assign(row, fields[i])
        if (orderSalesType !== 'sale') continue
        if (setError && /\bset of \d+\b/i.test(fields[i].list_product ?? row.products)) {
          return NextResponse.json({ success: false, error: 'Could not verify the set price. Refresh Quick Order and try again.' }, { status: 503, headers: corsHeaders })
        }
        const checked = creationSetQuantity(product, {
          name: row.products, quantity: (splitPerProduct ? validLines[i].qty : qty) ?? 1,
          amount: row.amount, salesType: orderSalesType,
        })
        if (checked && 'error' in checked) {
          return NextResponse.json({ success: false, error: checked.error }, { status: 409, headers: corsHeaders })
        }
        if (pair && checked && checked.qty !== row.qty) {
          return NextResponse.json({ success: false, error: 'Check the number of paid sets before saving.' }, { status: 409, headers: corsHeaders })
        }
        if (checked) row.qty = checked.qty
      }
    }
    let pinFields: { client_lat: number; client_lng: number; location_source: string } | undefined
    const scope = body.whatsappOrderContext
    if (scope !== undefined) {
      if (user.email?.toLowerCase() !== AI_AGENT_EMAIL || orderSalesType !== 'sale' || parentId) {
        return NextResponse.json({ success: false, error: 'WhatsApp pin context is only used for a new automatic sale.' }, { status: 403, headers: corsHeaders })
      }
      const context = await loadWhatsAppDraftContext(scope?.waId, scope?.phoneNumberId, scope?.contextVersion)
      if (!isCurrentPinCutoff(context.turns, scope?.since)) {
        throw new WhatsAppDraftBlocked('CONTEXT_CHANGED', 'Refresh the WhatsApp conversation to verify the delivery pin for this order.')
      }
      const deliveryPin = context.deliveryPinSince(scope.since)
      if (!deliveryPin) throw new WhatsAppDraftBlocked('CONTEXT_CHANGED', 'The WhatsApp delivery pin is no longer in the current conversation.')
      const orderContact = localContactDigits(contact1)
      const customerText = deliveryPin.customerTexts.join('\n')
      const threadContacts = [context.waId, ...extractPhones(customerText), ...extractLandlines(customerText)].map(localContactDigits)
      if (!orderContact || !threadContacts.includes(orderContact)) {
        return NextResponse.json({ success: false, error: 'The order contact does not match this WhatsApp conversation. Verify the contact and delivery pin.' }, { status: 409, headers: corsHeaders })
      }
      const checked = await checkWhatsAppDeliveryPin(supabase, deliveryPin)
      if (checked.state !== 'ready' || checked.locality !== localityName) {
        const error = checked.state === 'review' ? checked.detail : 'The customer must name the delivery locality for this WhatsApp pin before booking.'
        return NextResponse.json({ success: false, error }, { status: 409, headers: corsHeaders })
      }
      pinFields = { client_lat: checked.pin.lat, client_lng: checked.pin.lng, location_source: 'whatsapp_pin' }
    }
    const pairResult = pair && verifiedPair ? await saveQuickPair(pair, verifiedPair.catalogue, rows) : null
    if (pairResult && 'error' in pairResult) {
      return NextResponse.json({ success: false, error: pairResult.error }, { status: pairResult.status, headers: corsHeaders })
    }
    const { data: inserted, error } = pairResult
      ? { data: pairResult.data, error: null }
      : await writeClient.from('deliveries').insert(pinFields ? rows.map((row: (typeof rows)[number]) => ({ ...row, ...pinFields })) : rows).select('id, reply_token, products')

    if (error) {
      console.error('Insert error:', error)
      return NextResponse.json({ 
        success: false, 
        error: 'Failed to create order: ' + error.message 
      }, { 
        status: 500, 
        headers: corsHeaders 
      })
    }

    // Build the customer-facing proforma link for each created entry. This is
    // the same public /reply/[token] page the rider shares: it shows a Proforma
    // Invoice before delivery and turns into an Invoice/Receipt once delivered.
    const proformaLinks = (inserted || [])
      .filter((d: { reply_token: string | null }) => !!d.reply_token)
      .map((d: { id: string; reply_token: string; products: string | null }) => ({
        id: d.id,
        products: d.products || '',
        url: customerReplyUrl(d.reply_token),
      }))

    return NextResponse.json({
      success: true,
      message: rows.length > 1
        ? `Order created successfully! (${rows.length} entries)`
        : 'Order created successfully!',
      orderId: inserted?.[0]?.id,
      orderIds: (inserted || []).map((d: { id: string }) => d.id),
      deliveryDate: resolvedDeliveryDate,
      deliveryDateLifted,
      entryCount: rows.length,
      createdBy: profile.name,
      // Proforma invoice link(s) the agent can copy/share with the customer
      proformaLinks,
      proformaLink: proformaLinks[0]?.url || null,
    }, { headers: corsHeaders })
  } catch (error) {
    if (error instanceof WhatsAppDraftBlocked || error instanceof WhatsAppScopeError) {
      return NextResponse.json({ success: false, error: error.message, code: error instanceof WhatsAppDraftBlocked ? error.code : undefined }, { status: error.status, headers: corsHeaders })
    }
    console.error('Extension API error:', error)
    return NextResponse.json({ 
      success: false, 
      error: 'Server error' 
    }, { 
      status: 500, 
      headers: corsHeaders 
    })
  }
}

// PUT - Save shared extension settings (admin only)
// PATCH - Agents edit an order entry THEY created via the extension.
// Only the creator may edit, and only while the order hasn't been handled yet
// (pending / assigned). Riders' status flow is never touched from here.
export async function PATCH(request: NextRequest) {
  try {
    const tokenAuth = await getUserFromToken(request)
    let user = tokenAuth?.user ?? null

    if (!user) {
      const cookieSupabase = await createClient()
      const { data: { user: cookieUser } } = await cookieSupabase.auth.getUser()
      user = cookieUser
    }

    if (!user) {
      return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401, headers: corsHeaders })
    }

    const body = await request.json()
    const id = typeof body.id === 'string' ? body.id : ''
    if (!id) {
      return NextResponse.json({ success: false, error: 'Missing order id' }, { status: 400, headers: corsHeaders })
    }

    // Service-role client for the ownership check + write (deliveries RLS
    // doesn't grant agents UPDATE; authorization is enforced here instead:
    // strictly created_by = the signed-in user).
    const admin = createAdminClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )

    const { data: existing } = await admin
      .from('deliveries')
      .select('id, created_by, status, products')
      .eq('id', id)
      .single()

    if (!existing) {
      return NextResponse.json({ success: false, error: 'Order not found' }, { status: 404, headers: corsHeaders })
    }
    if (existing.created_by !== user.id) {
      return NextResponse.json({ success: false, error: 'You can only edit entries you created' }, { status: 403, headers: corsHeaders })
    }
    const editableStatuses = new Set(['pending', 'assigned'])
    if (!editableStatuses.has(existing.status || 'pending')) {
      return NextResponse.json({ success: false, error: 'This order is already ' + (existing.status || 'processed') + ' and can no longer be edited' }, { status: 409, headers: corsHeaders })
    }

    // Whitelisted editable fields only - never status/created_by/reply_token
    const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined)
    const num = (v: unknown) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : undefined)
    const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)

    const updates: Record<string, unknown> = {}
    const customerName = str(body.customerName, 120)
    if (customerName) updates.customer_name = customerName
    const contact1 = str(body.contact1, 30)
    if (contact1) updates.contact_1 = contact1
    if (typeof body.contact2 === 'string') updates.contact_2 = body.contact2.trim().slice(0, 30) || null
    const region = str(body.region, 80)
    if (region) updates.locality = region
    if (isDate(body.deliveryDate)) updates.delivery_date = body.deliveryDate
    const products = str(body.products, 500)
    if (products && products !== existing.products) {
      Object.assign(updates, { products }, await productFieldsFor(admin, products))
    }
    const qty = num(body.qty)
    if (qty !== undefined) updates.qty = qty
    const amount = num(body.amount)
    if (amount !== undefined) updates.amount = amount
    if (typeof body.notes === 'string') updates.notes = body.notes.trim().slice(0, 1000) || null

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ success: false, error: 'Nothing to update' }, { status: 400, headers: corsHeaders })
    }

    const { error } = await admin.from('deliveries').update(updates).eq('id', id)
    if (error) {
      console.error('Order edit error:', error)
      return NextResponse.json({ success: false, error: 'Failed to update order' }, { status: 500, headers: corsHeaders })
    }

    return NextResponse.json({ success: true }, { headers: corsHeaders })
  } catch (error) {
    console.error('Extension PATCH error:', error)
    return NextResponse.json({ success: false, error: 'Failed to update order' }, { status: 500, headers: corsHeaders })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const tokenAuth = await getUserFromToken(request)
    let user = tokenAuth?.user ?? null
    let supabase = tokenAuth?.supabase
    
    if (!user) {
      const cookieSupabase = await createClient()
      const { data: { user: cookieUser } } = await cookieSupabase.auth.getUser()
      user = cookieUser
      supabase = cookieSupabase as any
    }
    
    if (!user || !supabase) {
      return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401, headers: corsHeaders })
    }
    
    // Only admins may change the shared configuration
    const { data: profile, error: roleError } = await supabase
      .from('profiles')
      .select('role, approved')
      .eq('id', user.id)
      .single()
    
    if (roleError || !(await canManageAi(user, profile))) {
      return NextResponse.json({ success: false, error: 'Only admins can change extension settings' }, { status: 403, headers: corsHeaders })
    }
    
    const body = await request.json()
    const asArray = (v: unknown) => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : [])
    // Page mappings: [{ match: "Made By Moris", code: "MBM", logo?: dataURL }, ...]
    const asMappings = (v: unknown) => (Array.isArray(v)
      ? v
          .filter((m): m is { match: string; code: string; logo?: string; pageId?: string } =>
            !!m && typeof m === 'object' &&
            typeof (m as any).match === 'string' && (m as any).match.trim() !== '' &&
            typeof (m as any).code === 'string' && (m as any).code.trim() !== '')
          .map(m => {
            const entry: { match: string; code: string; logo?: string; pageId?: string } = {
              match: m.match.trim().slice(0, 120),
              code: m.code.trim().slice(0, 20),
            }
            // Logo: small image data URL only (48px PNG from the widget, cap 100KB)
            if (typeof m.logo === 'string' && m.logo.startsWith('data:image/') && m.logo.length <= 100_000) {
              entry.logo = m.logo
            }
            // Page ID: the Facebook asset_id, used for instant/reliable detection
            if (typeof m.pageId === 'string' && /^\d{1,25}$/.test(m.pageId.trim())) {
              entry.pageId = m.pageId.trim()
            }
            return entry
          })
          .slice(0, 50)
      : [])
    
    // Delivery-day scheme: { "0".."6": targetWeekday 0-6 }. Only keep valid
    // weekday->weekday pairs; anything else is dropped so the day falls back
    // to the cut-off "next working day" default.
    const asScheme = (v: unknown): Record<string, number> => {
      if (!v || typeof v !== 'object') return {}
      const out: Record<string, number> = {}
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        const day = Number(k)
        const target = Number(val)
        if (Number.isInteger(day) && day >= 0 && day <= 6 &&
            Number.isInteger(target) && target >= 0 && target <= 6) {
          out[String(day)] = target
        }
      }
      return out
    }

    // Holidays: [{ id, start, end, label, type }]. Keep only well-formed entries
    // with valid ISO dates where end >= start; cap the label and total count.
    const asHolidays = (v: unknown): Array<{ id: string; start: string; end: string; label: string; type: string }> => {
      if (!Array.isArray(v)) return []
      const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
      const types = new Set(['fixed', 'variable', 'adhoc'])
      return v
        .filter((h): h is Record<string, unknown> => !!h && typeof h === 'object')
        .map(h => {
          const start = isDate(h.start) ? h.start : ''
          let end = isDate(h.end) ? h.end : start
          if (start && end < start) end = start
          const type = typeof h.type === 'string' && types.has(h.type) ? h.type : 'fixed'
          const id = typeof h.id === 'string' && h.id ? h.id.slice(0, 40) : `h-${start}-${Math.random().toString(36).slice(2, 7)}`
          const label = typeof h.label === 'string' ? h.label.trim().slice(0, 80) : ''
          return { id, start, end, label, type }
        })
        .filter(h => h.start !== '')
        .slice(0, 200)
    }

    const { error } = await supabase.from('extension_settings').upsert({
      id: 1,
      name_selectors: asArray(body.nameSelectors),
      phone_selectors: asArray(body.phoneSelectors),
      adid_selectors: asArray(body.adidSelectors),
      page_mappings: asMappings(body.pageMappings),
      cutoff_time: typeof body.cutoffTime === 'string' && body.cutoffTime ? body.cutoffTime : '20:00',
      delivery_day_scheme: asScheme(body.deliveryDayScheme),
      holidays: asHolidays(body.holidays),
      message_selectors: asArray(body.messageSelectors),
      sendbox_selectors: asArray(body.sendboxSelectors),
      ai_reply_prompt: typeof body.aiReplyPrompt === 'string' ? body.aiReplyPrompt.slice(0, 2000) : '',
      updated_at: new Date().toISOString(),
      updated_by: user.id,
    })
    
    if (error) {
      return NextResponse.json({ success: false, error: 'Failed to save settings: ' + error.message }, { status: 500, headers: corsHeaders })
    }
    
    return NextResponse.json({ success: true, message: 'Settings saved for all users' }, { headers: corsHeaders })
  } catch (error) {
    console.error('Extension settings save error:', error)
    return NextResponse.json({ success: false, error: 'Server error' }, { status: 500, headers: corsHeaders })
  }
}
