'use client'

import { useMemo, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { samePinTarget, type PinEditor } from '@/components/delivery-map/pin-review'
import { GoogleRoundDialog, GoogleRoundScreen } from '@/components/delivery-map/google-round-screen'

import { DeliveryMap, type DeliveryPin, type RegionCluster, type DeliveryRegionGroup } from '@/components/delivery-map/delivery-map'
import { selectedRegionOrder, type MapRegionOrders } from '@/lib/map-region-order'
import { getRegionCoords } from '@/lib/mauritius-regions'
import { hasUsableDeliveryPin, verifiedAddress } from '@/lib/delivery-address'
import { MapPin, Users, ChevronDown } from 'lucide-react'

const MAPS_URL_REGEX = new RegExp(
  'https?://(maps\\.app\\.goo\\.gl|goo\\.gl/maps|www\\.google\\.com/maps|maps\\.google\\.com|google\\.com/maps)[^\\s)}"\'\\]]*',
  'gi'
)

function extractCoordsFromUrl(url: string): { lat: number; lng: number } | null {
  const qMatch = url.match(/[?&]q=(-?\d+\.?\d*),(-?\d+\.?\d*)/)
  if (qMatch) return { lat: parseFloat(qMatch[1]), lng: parseFloat(qMatch[2]) }
  const atMatch = url.match(/@(-?\d+\.?\d*),(-?\d+\.?\d*)/)
  if (atMatch) return { lat: parseFloat(atMatch[1]), lng: parseFloat(atMatch[2]) }
  const dirMatch = url.match(/\/(-?\d+\.?\d*),(-?\d+\.?\d*)/)
  if (dirMatch) return { lat: parseFloat(dirMatch[1]), lng: parseFloat(dirMatch[2]) }
  return null
}

function extractMapsLinks(text: string): string[] {
  return text.match(MAPS_URL_REGEX) || []
}

// Parse products string to extract item name without quantity prefix
// If products is "2x Large Scale Spoon", returns { name: "Large Scale Spoon", qty: 2 }
// If products is "Large Scale Spoon", returns { name: "Large Scale Spoon", qty: fallbackQty }
function parseProductItem(products: string | null, fallbackQty: number, amount: number): { name: string; qty: number; amount: number } {
  if (!products) return { name: 'Item', qty: fallbackQty, amount }
  const match = products.match(/^(\d+)\s*x\s*(.+)$/i)
  if (match) {
    return { name: match[2].trim(), qty: parseInt(match[1], 10), amount }
  }
  return { name: products, qty: fallbackQty, amount }
}

interface MapPageContentProps {
  deliveries: any[]
  riderMap: Record<string, string>
  regionOrders?: MapRegionOrders
  deliveryDate: string
  apiKey: string
  userName?: string
  userPhoto?: string | null
  warehouseLat?: number | null
  warehouseLng?: number | null
  warehouseName?: string

  customTemplates?: Record<string, string> | null
  defaultRiderId?: string | null
  riderJuicePolicies?: Record<string, string>
  deviceType?: 'apple' | 'android'
}

export function MapPageContent({ deliveries, riderMap, regionOrders, deliveryDate, apiKey, userName, userPhoto, warehouseLat, warehouseLng, warehouseName, customTemplates, defaultRiderId, riderJuicePolicies = {}, deviceType = 'apple' }: MapPageContentProps) {
  const router = useRouter()
  const params = useSearchParams()
  const googleView = params.get('view') === 'google'
  const requested = googleView ? params.get('rider') : null
  // Default to the contractor's own rider if they have multiple riders
  const [selectedRiderId, setSelectedRiderId] = useState<string>(
    requested && (requested === 'all' || requested === 'unassigned' || Object.prototype.hasOwnProperty.call(riderMap, requested))
      ? requested
      : defaultRiderId && Object.keys(riderMap).length > 1 ? defaultRiderId : 'all'
  )
  const [riderDropdownOpen, setRiderDropdownOpen] = useState(false)
  const [googleSession, setGoogleSession] = useState<{ editor?: PinEditor } | null>(null)

  const RIDER_COLORS = ['#b45309', '#1d4ed8', '#047857', '#c2410c', '#6d28d9', '#b91c1c', '#0d9488', '#7c3aed', '#ca8a04', '#4f46e5']

  const riderEntries = useMemo(() => Object.entries(riderMap), [riderMap])
  const hasMultipleRiders = riderEntries.length >= 1 // Show dropdown when at least 1 rider exists

  // Build color map for riders
  const riderColorMapData = useMemo(() => {
    const map: Record<string, { color: string; name: string }> = {}
    riderEntries.forEach(([id, name], i) => {
      map[id] = { color: RIDER_COLORS[i % RIDER_COLORS.length], name }
    })
    map['unassigned'] = { color: '#6b7280', name: 'Unassigned' }
    return map
  }, [riderEntries])

  // Compute rider delivery counts for dropdown
  const riderDeliveryCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    riderEntries.forEach(([id]) => {
      counts[id] = deliveries.filter(d => d.rider_id === id).length
    })
    counts['unassigned'] = deliveries.filter(d => !d.rider_id).length
    return counts
  }, [deliveries, riderEntries])

  // Filter deliveries by selected rider
  const filteredDeliveries = useMemo(() => {
    if (selectedRiderId === 'all') return deliveries
    return deliveries.filter(d => d.rider_id === selectedRiderId || (!d.rider_id && selectedRiderId === 'unassigned'))
  }, [deliveries, selectedRiderId])

  // Refresh shared client locations on a timer while the tab is visible.
  // A Realtime `postgres_changes` subscription on `deliveries` made Realtime decode the
  // WAL for every delivery update on the busiest table; that polling was the single
  // largest CPU consumer on the database.
  useEffect(() => {
    if (deliveries.length === 0) return
    const REFRESH_MS = 60_000
    let timer: ReturnType<typeof setInterval> | undefined
    const start = () => {
      if (timer !== undefined) return
      timer = setInterval(() => router.refresh(), REFRESH_MS)
    }
    const stop = () => {
      if (timer === undefined) return
      clearInterval(timer)
      timer = undefined
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') { router.refresh(); start() } else stop()
    }
    if (document.visibilityState === 'visible') start()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [router, deliveries.length])

  const { exactPins, regions, regionGroups, totalMapped, totalUnmapped } = useMemo(() => {
    // The displayed group uses one representative point. Retain each item's
    // position and assignment so a refresh of a different line is visible too.
    const pinRevision = (items: typeof filteredDeliveries) => JSON.stringify(items.map(d => [
      d.id, d.active_date, d.rider_id, d.status, d.client_lat, d.client_lng,
      d.latitude, d.longitude, d.location_source, d.address_pin_recheck, d.location_flagged,
    ]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))))
    const exact: DeliveryPin[] = []
    // Step 1: Group deliveries by client (same name+contact = same client, like orders page)
    // Include all deliveries (including delivered) so stats show correctly
    const activeDeliveries = filteredDeliveries.filter(d => d.status !== 'cms')
    const clientMap: Record<string, typeof filteredDeliveries> = {}
    for (const d of activeDeliveries) {
      const clientKey = JSON.stringify([(d.customer_name || '').trim().toLowerCase(), (d.contact_1 || '').trim(), (d.locality || '').trim().toLowerCase(), d.rider_id, verifiedAddress(d)?.detail.toLowerCase() ?? '', Boolean(d.address_pin_recheck)])
      if (!clientMap[clientKey]) clientMap[clientKey] = []
      clientMap[clientKey].push(d)
    }

    // Step 2: Build pins per client group
    const localityMap: Record<string, DeliveryPin[]> = {}
    let unmapped = 0

    for (const items of Object.values(clientMap)) {
      const first = items[0]
      const allIds = items.map(d => d.id)

      // Find best coordinates from any item in the group
      // Priority: 1) client_lat/client_lng (real GPS/pin/shared) 2) response links 3) latitude/longitude (geocoded from import)
      let lat: number | null = null
      let lng: number | null = null
      let source: 'gps' | 'response' | 'geocoded' = 'geocoded'

      // 1) Check for REAL client-provided location (client_lat/client_lng set by GPS, rider pin, or pasted link)
      for (const d of items) {
        if (hasUsableDeliveryPin(d)) {
          lat = d.client_lat; lng = d.client_lng
          source = d.location_source === 'shared' ? 'response' : 'gps'
          break
        }
      }
      // 2) Check client_response for maps links
      if (lat === null && !first.address_pin_recheck) {
        for (const d of items) {
          if (d.client_response) {
            for (const link of extractMapsLinks(d.client_response)) {
              const coords = extractCoordsFromUrl(link)
              if (coords) { lat = coords.lat; lng = coords.lng; source = 'response'; break }
            }
            if (lat) break
          }
        }
      }
      // 3) Check delivery_notes for maps links
      if (lat === null && !first.address_pin_recheck) {
        for (const d of items) {
          if (d.delivery_notes) {
            for (const link of extractMapsLinks(d.delivery_notes)) {
              const coords = extractCoordsFromUrl(link)
              if (coords) { lat = coords.lat; lng = coords.lng; source = 'response'; break }
            }
            if (lat) break
          }
        }
      }
      // 4) Fallback: use geocoded latitude/longitude from data import (NOT real location)
      if (lat === null && !first.address_pin_recheck) {
        for (const d of items) {
          if (d.latitude && d.longitude) {
            lat = d.latitude; lng = d.longitude; source = 'geocoded'; break
          }
        }
      }

      // Merge product names and sum amounts across items
      const products = [...new Set(items.map(d => d.products).filter(Boolean))].join(', ')
      const totalQty = items.reduce((s, d) => s + (d.qty || 1), 0)
      const totalAmount = items.reduce((s, d) => s + (d.amount || 0), 0)
      // Use the "worst" status for the group (pending > assigned > picked_up > delivered)
      const statusPriority: Record<string, number> = { pending: 0, assigned: 1, picked_up: 2, nwd: 3, delivered: 4, cms: 5 }
      const worstStatus = items.reduce((worst, d) => {
        const s = d.status || 'pending'
        return (statusPriority[s] ?? 0) < (statusPriority[worst] ?? 0) ? s : worst
      }, items[0].status || 'pending')

      const pin: DeliveryPin = {
        id: first.id,
        itemIds: allIds,
        pinRevision: pinRevision(items),
        customerName: first.customer_name || 'Unknown',
        contact1: first.contact_1,
        locality: first.locality,
        addressDetail: verifiedAddress(first)?.detail ?? null,
        pinRecheck: Boolean(first.address_pin_recheck),
        products: products || null,
        qty: totalQty,
        amount: totalAmount,
        status: worstStatus,
        lat: lat || 0,
        lng: lng || 0,
        source,
        riderId: first.rider_id || null,
        riderName: first.rider_id ? riderMap[first.rider_id] || null : null,
        deliveryNotes: items.map(d => first.address_pin_recheck ? d.delivery_notes?.replace(MAPS_URL_REGEX, '') : d.delivery_notes).filter(Boolean).join('\n') || null,
        clientResponse: items.map(d => first.address_pin_recheck ? d.client_response?.replace(MAPS_URL_REGEX, '') : d.client_response).filter(Boolean).join('\n') || null,
        locationFlagged: items.some(d => d.location_flagged),
        isModified: items.some(d => d.is_modified),
        modificationCount: items.reduce((sum, d) => sum + (d.modification_count || 0), 0),
        items: items.map(d => parseProductItem(d.products, d.qty || 1, d.amount || 0)),
        salesType: first.sales_type || null,
        returnProduct: first.return_product || null,
        deliveredAt: first.delivered_at || null,
        pendingModificationId: items.find(d => d.pending_modification_id)?.pending_modification_id || null,
        contact2: first.contact_2 || null,
        riderPriority: first.rider_priority || null,
        riderRemarks: first.rider_remarks || null,
      }

      if (lat && lng) {
        exact.push({ ...pin, lat, lng })
      } else if (first.locality) {
        const key = first.locality.trim().toLowerCase()
        if (!localityMap[key]) localityMap[key] = []
        localityMap[key].push(pin)
      } else {
        unmapped++
      }
    }

    // Build region clusters from localities
    const regionClusters: RegionCluster[] = []
    const ungeocodedPins: DeliveryPin[] = []
    for (const [key, pins] of Object.entries(localityMap)) {
      const coords = getRegionCoords(pins[0].locality || key)
      if (!coords) {
        // No coords but still have locality — add to ungeocodedPins for region grouping
        ungeocodedPins.push(...pins)
        unmapped += pins.length
        continue
      }

      const statuses: Record<string, number> = {}
      pins.forEach(p => { statuses[p.status] = (statuses[p.status] || 0) + 1 })

      regionClusters.push({
        locality: pins[0].locality || key,
        lat: coords.lat,
        lng: coords.lng,
        count: pins.length,
        deliveries: pins.map(p => ({ ...p, lat: coords.lat, lng: coords.lng, source: 'geocoded' as const })),
        statuses,
      })
    }

    // Build region groups: group ALL deliveries by LOCALITY (matching orders page)
    // Include exact pins, geocoded cluster pins, AND ungeocoded pins (with locality but no coords)
    const localityGroupMap: Record<string, { routable: DeliveryPin[]; unreachable: DeliveryPin[]; parentRegion: string }> = {}
    const allPinsForGrouping = [
      ...exact,
      ...regionClusters.flatMap(r => r.deliveries),
      ...ungeocodedPins,
    ]
    for (const pin of allPinsForGrouping) {
      const locRaw = (pin.locality || '').trim()
      const locKey = locRaw || 'Unassigned'
      if (!localityGroupMap[locKey]) localityGroupMap[locKey] = { routable: [], unreachable: [], parentRegion: '' }
      // Only clients with REAL location (GPS from client, rider-pinned, or pasted link) are routable
      // 'geocoded' means approximate locality center - NOT a real location
      const hasRealLocation = pin.source === 'gps' || pin.source === 'response'

      if (hasRealLocation && pin.lat && pin.lng) {
        localityGroupMap[locKey].routable.push(pin)
      } else {
        localityGroupMap[locKey].unreachable.push(pin)
      }
    }
    // The unlocated section must respect the same rider filter as the route.
    for (const d of activeDeliveries) {
      if (!d.latitude && !d.longitude && !d.client_response && !d.delivery_notes && !d.locality) {
        const pin: DeliveryPin = {
          pinRevision: pinRevision([d]), riderId: d.rider_id || null, pinRecheck: !!d.address_pin_recheck,
          id: d.id, itemIds: [d.id], customerName: d.customer_name || 'Unknown', contact1: d.contact_1,
          locality: d.locality, products: d.products, qty: d.qty || 1, amount: d.amount || 0,
          status: d.status || 'pending', lat: 0, lng: 0, source: 'geocoded',
          riderName: d.rider_id ? riderMap[d.rider_id] || null : null,
          deliveryNotes: d.delivery_notes, clientResponse: d.client_response,
          locationFlagged: !!d.location_flagged,
          isModified: !!d.is_modified,
          modificationCount: d.modification_count || 0,
          items: [parseProductItem(d.products, d.qty || 1, d.amount || 0)],
        }
        if (!localityGroupMap['Unassigned']) localityGroupMap['Unassigned'] = { routable: [], unreachable: [], parentRegion: '' }
        localityGroupMap['Unassigned'].unreachable.push(pin)
      }
    }

    const regionGroups: DeliveryRegionGroup[] = Object.entries(localityGroupMap)
      .map(([locality, { routable, unreachable, parentRegion }]) => ({
        region: locality,
        parentRegion,
        routable,
        unreachable,
        totalCount: routable.length + unreachable.length,
      }))
      .sort((a, b) => b.totalCount - a.totalCount)

    return {
      exactPins: exact,
      regions: regionClusters,
      regionGroups,
      totalMapped: exact.length + regionClusters.reduce((sum, r) => sum + r.count, 0),
      totalUnmapped: unmapped,
    }
  }, [filteredDeliveries, riderMap])

  const order = selectedRegionOrder(regionOrders, selectedRiderId)
  const editor = googleSession?.editor
  // A 60-second refresh can remove, reassign or regroup a stop while the
  // rider is choosing the entrance. Check the original group again on review.
  function canReviewPin(target: DeliveryPin) {
    const current = regionGroups.flatMap(g => [...g.routable, ...g.unreachable]).find(p => p.id === target.id)
    if (!samePinTarget(target, current)) return false
    const ids = new Set(target.itemIds.length ? target.itemIds : [target.id])
    const rows = filteredDeliveries.filter(row => ids.has(row.id))
    return rows.length === ids.size && rows.every(row => !['delivered', 'cancelled', 'cms'].includes(row.status))
  }

  // Both entry points use the current authorised round, never a separate customer lookup.
  if (googleView) {
    return <GoogleRoundScreen
      groups={regionGroups} rows={filteredDeliveries} order={order} deliveryDate={deliveryDate}
      initialStopId={params.get('stop') || undefined}
      riderId={selectedRiderId} riderMap={riderMap} allowUnassigned={!!riderDeliveryCounts.unassigned}
      onRiderChange={setSelectedRiderId}
      onClose={() => {
        if (window.top === window && params.get('separate') === '1' && window.history.length === 1) window.close()
        router.replace(window.location.pathname)
      }}
    />
  }

  return (
    <div className="h-screen w-screen relative overflow-hidden bg-black">
      {(exactPins.length > 0 || regions.length > 0) ? (
        <DeliveryMap deliveries={exactPins} regions={regions} regionGroups={regionGroups} clientListOrder={order} onOpenGoogle={editor => setGoogleSession({ editor })} canReviewPin={canReviewPin} apiKey={apiKey} userName={userName} userPhoto={userPhoto} warehouseLat={warehouseLat} warehouseLng={warehouseLng} warehouseName={warehouseName} className="h-full w-full" backHref="/dashboard/contractors" customTemplates={customTemplates} riderColorMap={hasMultipleRiders ? riderColorMapData : undefined} riderJuicePolicies={riderJuicePolicies} deviceType={deviceType} allDeliveriesCount={deliveries.length} riderDeliveryCounts={riderDeliveryCounts} />
      ) : (
        <div className="h-full flex items-center justify-center">
          <div className="text-center space-y-3 px-6">
            <div className="w-16 h-16 rounded-full bg-white/5 flex items-center justify-center mx-auto">
              <MapPin className="w-8 h-8 text-white/20" />
            </div>
            <p className="text-sm font-medium text-white/60">No locations available</p>
            <p className="text-xs text-white/30 max-w-xs">Pins appear when clients share GPS or addresses are geocoded.</p>
            <button type="button" className="inline-block rounded-xl bg-teal-800 px-4 py-3 text-sm font-bold text-white" onClick={() => setGoogleSession({})}>Google Maps</button>
          </div>
        </div>
      )}
      
      {googleSession && (
        <GoogleRoundDialog
          groups={regionGroups} rows={filteredDeliveries} order={order} deliveryDate={deliveryDate}
          initialStopId={editor?.target.id} riderId={selectedRiderId} riderMap={riderMap}
          pinMode={!!editor} allowUnassigned={!!riderDeliveryCounts.unassigned}
          onRiderChange={editor ? undefined : setSelectedRiderId}
          onUsePin={editor && canReviewPin(editor.target) ? point => {
            if (!editor.review(point)) return false
            setGoogleSession(null)
            return true
          } : undefined}
          onClose={() => setGoogleSession(null)}
        />
      )}

      {/* Rider Filter Dropdown - rendered AFTER map to stay on top */}
      {hasMultipleRiders && (
        <div className="absolute top-3 left-28 z-[9999]">
          <div className="relative">
            <button
              onClick={() => setRiderDropdownOpen(!riderDropdownOpen)}
              className="flex items-center gap-1.5 h-11 px-3 rounded-xl bg-zinc-900/95 backdrop-blur-xl border border-amber-500/40 text-xs text-white hover:bg-zinc-800 transition-colors shadow-lg"
            >
              <Users className="w-4 h-4 text-amber-400" />
              <span className="font-semibold">
                {selectedRiderId === 'all'
                  ? `All (${deliveries.length})`
                  : selectedRiderId === 'unassigned'
                  ? `Unassigned (${riderDeliveryCounts['unassigned'] || 0})`
                  : `${riderMap[selectedRiderId] || 'Rider'} (${riderDeliveryCounts[selectedRiderId] || 0})`}
              </span>
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${riderDropdownOpen ? 'rotate-180' : ''}`} />
            </button>
            {riderDropdownOpen && (
              <div className="absolute top-full left-0 mt-1 min-w-[180px] rounded-xl bg-zinc-900/95 backdrop-blur-xl border border-white/20 shadow-2xl overflow-hidden">
                <button
                  onClick={() => { setSelectedRiderId('all'); setRiderDropdownOpen(false) }}
                  className={`w-full text-left px-3 py-2.5 text-xs hover:bg-white/10 transition-colors ${selectedRiderId === 'all' ? 'text-amber-400 bg-white/5' : 'text-white/80'}`}
                >
                  All Riders ({deliveries.length})
                </button>
                {riderEntries.map(([id, name]) => {
                  const count = riderDeliveryCounts[id] || 0
                  const rColor = riderColorMapData[id]?.color || '#6b7280'
                  return (
                    <button
                      key={id}
                      onClick={() => { setSelectedRiderId(id); setRiderDropdownOpen(false) }}
                      className={`w-full text-left px-3 py-2.5 text-xs hover:bg-white/10 transition-colors flex items-center gap-2 ${selectedRiderId === id ? 'bg-white/5' : 'text-white/80'}`}
                    >
                      <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: rColor }} />
                      <span className={selectedRiderId === id ? 'text-amber-400' : ''}>{name} ({count})</span>
                    </button>
                  )
                })}
                {(riderDeliveryCounts['unassigned'] || 0) > 0 && (
                  <button
                    onClick={() => { setSelectedRiderId('unassigned'); setRiderDropdownOpen(false) }}
                    className={`w-full text-left px-3 py-2.5 text-xs hover:bg-white/10 transition-colors flex items-center gap-2 ${selectedRiderId === 'unassigned' ? 'bg-white/5' : 'text-white/80'}`}
                  >
                    <span className="w-2.5 h-2.5 rounded-full flex-shrink-0 bg-gray-500" />
                    <span className={selectedRiderId === 'unassigned' ? 'text-amber-400' : ''}>Unassigned ({riderDeliveryCounts['unassigned'] || 0})</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
