'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { ChevronLeft, ChevronRight, History } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import type { ObservationHistoryPage } from '@/lib/ad-intelligence/types'
import { EmptyPanel, fetchIntelligence, observedDate } from './shared'

export function ObservationHistory({ adId }: { adId: string }) {
  const [page, setPage] = useState(1)
  const { data, error, isLoading, mutate } = useSWR<ObservationHistoryPage, Error>(
    `/api/ad-intelligence/history?adId=${encodeURIComponent(adId)}&page=${page}&pageSize=20`, fetchIntelligence,
    { revalidateOnFocus: false },
  )
  return <section aria-label={`Observation history for ad ${adId}`} className="flex flex-col gap-3">
    <div><h3 className="flex items-center gap-2 font-medium"><History className="size-4" aria-hidden="true" />Immutable observation history</h3><p className="mt-1 text-xs leading-relaxed text-muted-foreground">Changes compare saved snapshots, not every change made by the advertiser. All times are Mauritius time.</p></div>
    {error ? <Alert variant="destructive"><AlertTitle>History unavailable</AlertTitle><AlertDescription>{error.message}<Button variant="outline" size="sm" onClick={() => void mutate()}>Retry history</Button></AlertDescription></Alert>
      : isLoading ? <div role="status" className="flex flex-col gap-2"><span className="sr-only">Loading history</span><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>
      : data?.observations.length ? <>
        <ol className="flex flex-col gap-2">{data.observations.map((observation, index) => {
          const current = observation.data
          const previous = data.observations[index + 1]?.data
          const changes = previous ? [
            previous.is_active !== current.is_active && 'Status changed',
            previous.copy !== current.copy && 'Copy changed',
            previous.headline !== current.headline && 'Headline changed',
            (previous.price_text !== current.price_text || previous.price_mur !== current.price_mur) && 'Price changed',
            previous.offer !== current.offer && 'Offer changed',
            previous.creative_hash !== current.creative_hash && 'Creative changed',
          ].filter(Boolean) : []
          return <li key={observation.run_id}><details className="rounded-lg border p-3">
            <summary className="cursor-pointer rounded-sm text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="font-medium">{observedDate(observation.observed_at, true)}</span><span className="ml-2 text-muted-foreground">{current.is_active === true ? 'Active' : current.is_active === false ? 'Explicitly inactive' : 'Status unknown'}</span>
              <span className="mt-1 block text-muted-foreground">{changes.length ? changes.join(' · ') : previous ? 'No copy, price or creative changes detected' : 'No earlier observation on this page'}</span>
            </summary>
            <div className="mt-3 flex flex-col gap-2 text-sm"><p className="font-medium">{current.headline || 'No headline supplied'}</p><p className="whitespace-pre-wrap break-words text-muted-foreground">{current.copy || 'No copy supplied'}</p><p>Price evidence: {current.price_text || 'Not extracted'}</p><p>Offer: {current.offer || 'Not extracted'}</p></div>
          </details></li>
        })}</ol>
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground"><span>{data.total} saved observations · page {data.page}</span><div className="flex gap-1"><Button variant="outline" size="icon" aria-label="Previous history page" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft /></Button><Button variant="outline" size="icon" aria-label="Next history page" disabled={page * data.pageSize >= data.total} onClick={() => setPage(page + 1)}><ChevronRight /></Button></div></div>
      </> : <EmptyPanel icon={History} title="No history yet">No saved observations are available for this ad.</EmptyPanel>}
  </section>
}
