'use client'

import { useEffect, useEffectEvent, useState } from 'react'
import { mruToday } from '../../lib/ads/tv-period'
import type { AdRevenueStat, TvRider } from './tv-dashboard'

type Options = {
  enabled: boolean
  entryQuery: string
  riderDate: string | null
  refresh: number
  onMidnight: () => void
}

type RiderBatch = {
  riders: TvRider[]
  todayTotal: number
  batchDate: string | null
  unassignedLocalities: { name: string; clients: number }[]
}
type Revenue = {
  entryDate: string | null
  byAd: Record<string, AdRevenueStat>
  unattributed: { labelledOrders: number; labelledRevenue: number; missingOrders: number; missingRevenue: number }
}
type Attribution = {
  entryDate: string | null
  byProduct: { product: string; total: number; attributed: number; missing: number }[]
  totals: { total: number; attributed: number; missing: number; coverage: number }
}

// The classic GETs return success:false on some failures. An absent payload
// must never be treated as a successful empty batch or a zero-revenue day.
function validBatch(data: RiderBatch, query: URLSearchParams) {
  const pin = query.get('date')
  return Array.isArray(data.riders) && Number.isFinite(data.todayTotal) && Array.isArray(data.unassignedLocalities)
    && (pin ? data.batchDate === pin : data.batchDate === null || typeof data.batchDate === 'string')
}
function validRevenue(data: Revenue, query: URLSearchParams) {
  return data.entryDate === query.get('entryDate') && !!data.byAd && typeof data.byAd === 'object' && !Array.isArray(data.byAd)
    && Number.isFinite(data.unattributed?.missingOrders)
}
function validAttribution(data: Attribution, query: URLSearchParams) {
  return data.entryDate === query.get('entryDate') && Array.isArray(data.byProduct) && Number.isFinite(data.totals?.total) && Number.isFinite(data.totals?.coverage)
}

type Result<T> = { key: string; refresh: number; data: T | null; pending: boolean }

function usePanel<T>(url: string | null, day: string, refresh: number, valid: (payload: T, query: URLSearchParams) => boolean) {
  const key = day + '|' + url
  const [result, setResult] = useState<Result<T> | null>(null)

  useEffect(() => {
    if (!url) {
      setResult(null)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const query = new URLSearchParams(url.split('?')[1])
    setResult(prev => ({ key, refresh, data: prev?.key === key ? prev.data : null, pending: true }))
    function finish(data: T | null) {
      if (!signal.aborted && day === mruToday()) setResult({ key, refresh, data, pending: false })
    }
    const timeout = setTimeout(() => {
      finish(null)
      controller.abort()
    }, 25_000)
    async function read(endpoint: string) {
      try {
        const res = await fetch(endpoint, { method: 'GET', cache: 'no-store', signal })
        if (!res.ok) return finish(null)
        const body = await res.json()
        if (body?.success !== true || !valid(body, query)) return finish(null)
        finish(body)
      } catch {
        finish(null)
      } finally {
        clearTimeout(timeout)
      }
    }
    void read(url)
    return () => {
      controller.abort()
      clearTimeout(timeout)
    }
  }, [url, day, key, refresh, valid])

  // Hide old values during render, before the effect for the new date runs.
  const current = url && result?.key === key ? result : null
  const loading = !!url && (!current || current.refresh !== refresh || current.pending)
  return { data: current?.data, loading, failed: !!current && !loading && !current.data }
}

export function useTabletPanels({ enabled, entryQuery, riderDate, refresh, onMidnight }: Options) {
  const [day, setDay] = useState(mruToday)
  const notifyMidnight = useEffectEvent(onMidnight)
  useEffect(() => {
    if (!enabled) return
    let observed = day
    let timer: ReturnType<typeof setTimeout>
    function checkClock() {
      clearTimeout(timer)
      const today = mruToday()
      if (today !== observed) {
        observed = today
        setDay(today)
        notifyMidnight()
      }
      // Mauritius is UTC+4 throughout the year. A sleeping tablet may miss
      // the timer, so also check on foregrounding and back/forward restore.
      const next = Date.parse(today + 'T00:00:00+04:00') + 86_400_000
      timer = setTimeout(checkClock, Math.max(1, next - Date.now()))
    }
    checkClock()
    document.addEventListener('visibilitychange', checkClock)
    window.addEventListener('pageshow', checkClock)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', checkClock)
      window.removeEventListener('pageshow', checkClock)
    }
  }, [enabled, day])

  const active = enabled && day === mruToday()
  const riderQuery = riderDate ? '?date=' + encodeURIComponent(riderDate) : ''
  const batch = usePanel(active ? '/api/ads/riders-regions' + riderQuery : null, day, refresh, validBatch)
  const sales = usePanel(active ? '/api/ads/ad-revenue' + entryQuery : null, day, refresh, validRevenue)
  const tags = usePanel(active ? '/api/ads/attribution-gaps' + entryQuery : null, day, refresh, validAttribution)
  const missing = [batch.failed && 'riders', sales.failed && 'ad revenue', tags.failed && 'ad attribution'].filter(Boolean)
  return {
    riders: batch.data?.riders ?? [],
    ridersTodayTotal: batch.data?.todayTotal ?? 0,
    ridersBatchDate: batch.data?.batchDate ?? null,
    unassignedLocalities: batch.data?.unassignedLocalities ?? [],
    adRevenue: sales.data?.byAd ?? {},
    adRevenueLeftover: sales.data?.unattributed ?? null,
    attributionGaps: tags.data?.byProduct ?? [],
    attributionTotals: tags.data?.totals ?? null,
    warning: missing.length ? 'Could not load ' + missing.join(', ') + '. Refresh to retry.' : null,
    loading: enabled && (!active || batch.loading || sales.loading || tags.loading),
  }
}
