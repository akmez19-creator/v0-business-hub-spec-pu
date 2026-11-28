'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { ImageOff, Info, Loader2 } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { buildPageUrl } from '@/lib/ad-intelligence/discovery'
import { filterParams } from '@/lib/ad-intelligence/filters'
import type { AdRecord, AdvertiserRow, IntelligenceDashboard } from '@/lib/ad-intelligence/types'
import { adLibraryUrl, mediaUrl } from '@/lib/ad-intelligence/urls'
import { Datum, External, fetchIntelligence, NUMBER, observedDate } from './shared'

const DETAIL_PAGE_SIZE = 200

function Thumb({ ad }: { ad: AdRecord }) {
  const [failed, setFailed] = useState(false)
  const media = ad.media.find(item => mediaUrl(item.url))
  const url = media && mediaUrl(media.type === 'video' ? media.previewUrl ?? media.url : media.url)
  if (!media || !url || failed || media.type === 'video' && !media.previewUrl) {
    return <div className="flex size-16 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground" aria-hidden="true"><ImageOff className="size-4" /></div>
  }
  // eslint-disable-next-line @next/next/no-img-element -- remote CDN hosts are not known ahead of time
  return <img src={url} alt="" className="size-16 shrink-0 rounded-md border object-cover" loading="lazy" onError={() => setFailed(true)} />
}

function AdLine({ ad }: { ad: AdRecord }) {
  const running = ad.is_active === true
  return <li className="flex gap-3 border-b py-3 last:border-b-0">
    <Thumb ad={ad} />
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant={running ? 'default' : 'outline'} className="h-5 px-1.5 text-[10px]">{running ? 'Running' : ad.is_active === false ? 'Stopped' : 'Status unknown'}</Badge>
        {ad.days_since_start !== null && <span className="text-[11px] text-muted-foreground">{running ? 'running' : 'ran'} {NUMBER.format(ad.days_since_start)} d{ad.start_date ? ` · since ${observedDate(ad.start_date)}` : ''}</span>}
        {ad.freshness === 'stale' && <span className="text-[11px] text-muted-foreground">· not seen at the last observation</span>}
        {ad.platforms.map(platform => <Badge key={platform} variant="secondary" className="h-5 px-1.5 text-[10px] font-normal capitalize">{platform}</Badge>)}
      </div>
      <p className="truncate text-sm font-medium" title={ad.headline || undefined}>{ad.headline || <span className="font-normal text-muted-foreground">No headline</span>}</p>
      <p className="line-clamp-2 text-xs text-muted-foreground" title={ad.copy || undefined}>{ad.copy || 'No copy supplied'}</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        {ad.price_mur !== null ? <span className="font-medium text-foreground">Rs {NUMBER.format(ad.price_mur)}</span> : ad.price_text ? <span title="Currency unconfirmed">{ad.price_text}</span> : null}
        {ad.offer && <span>{ad.offer}</span>}
        {ad.cta && <span>CTA: {ad.cta.replace(/_/g, ' ').toLowerCase()}</span>}
        {ad.destination_domain && <External url={ad.destination_url} className="text-muted-foreground">{ad.destination_domain}</External>}
        <span>{ad.category}</span>
        {ad.media.length > 1 && <span>{ad.media.length} assets</span>}
        <External url={adLibraryUrl(ad.ad_id)} className="text-primary">Library</External>
      </div>
    </div>
  </li>
}

export function AdvertiserDetail({ row, ecommerce, onClose, explore }: { row: AdvertiserRow | null; ecommerce: boolean; onClose: () => void; explore: (pageId: string) => void }) {
  const key = row ? `/api/ad-intelligence?${filterParams({ advertiser: row.page_id, status: 'all', sort: 'newest', ecommerce, page: 1, pageSize: DETAIL_PAGE_SIZE })}` : null
  const { data, error } = useSWR<IntelligenceDashboard, Error>(key, fetchIntelligence, { revalidateOnFocus: false })
  const ads = data ? [...data.ads].sort((a, b) => Number(b.is_active === true) - Number(a.is_active === true) || (b.start_date ?? '').localeCompare(a.start_date ?? '')) : []
  const running = ads.filter(ad => ad.is_active === true)

  return <Sheet open={row !== null} onOpenChange={open => { if (!open) onClose() }}>
    <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-hidden sm:max-w-2xl">
      {row && <>
        <SheetHeader className="border-b">
          <SheetTitle className="flex flex-wrap items-center gap-2">
            <External url={row.page_url ?? `https://www.facebook.com/${row.page_id}`}>{row.page_name}</External>
            <span className="font-mono text-xs font-normal text-muted-foreground">{row.page_id}</span>
          </SheetTitle>
          <SheetDescription>
            {NUMBER.format(row.active_ads)} ad{row.active_ads === 1 ? '' : 's'} active at last observation · {NUMBER.format(row.total_ads)} observed in total · first seen {observedDate(row.first_seen)} · last observed {observedDate(row.last_seen)}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-b px-4 py-4 text-sm sm:grid-cols-3">
            <Datum label="New ads · 7 days">{row.new_ads_7d > 0 ? `+${NUMBER.format(row.new_ads_7d)}` : '0'}</Datum>
            <Datum label="Price range seen">{row.min_price === null || row.max_price === null ? '—' : row.min_price === row.max_price ? `Rs ${NUMBER.format(row.min_price)}` : `Rs ${NUMBER.format(row.min_price)}–${NUMBER.format(row.max_price)}`}</Datum>
            <Datum label="Newest ad start">{row.newest_start ? observedDate(row.newest_start) : '—'}</Datum>
            <Datum label="Platforms">{row.platforms.length ? <span className="capitalize">{row.platforms.join(', ')}</span> : '—'}</Datum>
            <Datum label="Categories · inferred">{row.categories.join(', ') || '—'}</Datum>
            <Datum label="Shop destinations">{row.domains.length ? <span className="flex flex-wrap gap-x-2">{row.domains.map(domain => <External key={domain} url={`https://${domain}`}>{domain}</External>)}</span> : '—'}</Datum>
            <div className="col-span-2 sm:col-span-3"><Datum label="Ecommerce signals · inferred from ad wording">{row.evidence.length ? <span className="flex flex-wrap gap-1">{row.evidence.map(item => <Badge key={item} variant="secondary" className="h-5 px-1.5 text-[10px] font-normal">{item}</Badge>)}</span> : 'None'}</Datum></div>
          </dl>

          <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4">
            <h3 className="text-sm font-semibold">{data ? `${NUMBER.format(running.length)} running · ${NUMBER.format(data.total)} observed` : 'Ads'}</h3>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => explore(row.page_id)}>Open in explorer</Button>
              <Button variant="ghost" size="sm" asChild><a href={buildPageUrl(row.page_id)} target="_blank" rel="noopener noreferrer">Ad Library</a></Button>
            </div>
          </div>
          {data && data.total > DETAIL_PAGE_SIZE && <p className="px-4 pt-2 text-xs text-muted-foreground">Showing the {DETAIL_PAGE_SIZE} most recent. Use the explorer for the rest.</p>}

          {error ? <div className="p-4"><Alert variant="destructive"><Info aria-hidden="true" /><AlertTitle>Could not load this page&apos;s ads</AlertTitle><AlertDescription>{error.message}</AlertDescription></Alert></div>
            : !data ? <div role="status" className="flex flex-col gap-3 p-4"><span className="sr-only">Loading ads</span>{[0, 1, 2, 3].map(value => <div key={value} className="flex gap-3"><Skeleton className="size-16" /><div className="flex flex-1 flex-col gap-2"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-1/2" /></div></div>)}<Loader2 className="sr-only animate-spin" /></div>
              : ads.length ? <ul className="px-4 pb-4">{ads.map(ad => <AdLine key={ad.ad_id} ad={ad} />)}</ul>
                : <p className="px-4 py-6 text-sm text-muted-foreground">{ecommerce ? 'No ecommerce-tagged ads held for this page. Turn off the ecommerce switch to see everything observed.' : 'No ads held for this page.'}</p>}
        </div>
      </>}
    </SheetContent>
  </Sheet>
}
