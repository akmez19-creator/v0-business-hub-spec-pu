'use client'

import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { AdRecord } from '@/lib/ad-intelligence/types'
import { adLibraryUrl } from '@/lib/ad-intelligence/urls'
import { External, NUMBER, observedDate } from './shared'

function status(ad: AdRecord) {
  if (ad.is_active === true) return { label: 'Active', variant: 'secondary' as const }
  if (ad.is_active === false) return { label: 'Inactive', variant: 'outline' as const }
  return { label: 'Unknown', variant: 'outline' as const }
}

export function AdRows({ ads, offset }: { ads: AdRecord[]; offset: number }) {
  return <div className="overflow-hidden rounded-lg border">
    <div className="max-h-[70vh] overflow-auto">
      <Table className="min-w-[1000px]">
        <TableHeader className="sticky top-0 z-10 bg-background shadow-[inset_0_-1px_0_0_var(--border)]">
          <TableRow className="text-xs [&>th]:h-9">
            <TableHead className="text-right">#</TableHead><TableHead>Advertiser</TableHead><TableHead>Headline / copy</TableHead><TableHead>Category</TableHead>
            <TableHead>Price</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Days</TableHead><TableHead>Start</TableHead><TableHead>Last observed</TableHead><TableHead><span className="sr-only">Open</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {ads.map((ad, index) => {
            const state = status(ad)
            return <TableRow key={ad.ad_id} className="text-xs [&>td]:py-1.5">
              <TableCell className="w-10 text-right tabular-nums text-muted-foreground">{NUMBER.format(offset + index + 1)}</TableCell>
              <TableCell className="max-w-48"><External url={ad.page_url ?? `https://www.facebook.com/${ad.page_id}`} className="max-w-full font-medium"><span className="truncate" title={ad.page_name}>{ad.page_name}</span></External></TableCell>
              <TableCell className="max-w-md"><p className="truncate font-medium" title={ad.headline || undefined}>{ad.headline || <span className="font-normal text-muted-foreground">No headline</span>}</p><p className="truncate text-muted-foreground" title={ad.copy || undefined}>{ad.copy || 'No copy supplied'}</p></TableCell>
              <TableCell className="max-w-36 truncate text-muted-foreground">{ad.category}</TableCell>
              <TableCell className="whitespace-nowrap tabular-nums">{ad.price_mur !== null ? `Rs ${NUMBER.format(ad.price_mur)}` : ad.price_text ? <span title="Currency unconfirmed">{ad.price_text}</span> : <span className="text-muted-foreground">—</span>}</TableCell>
              <TableCell><Badge variant={state.variant} className="h-5 px-1.5 text-[10px]">{state.label}</Badge>{ad.freshness === 'stale' && <span className="ml-1 text-[10px] text-muted-foreground">stale</span>}</TableCell>
              <TableCell className="text-right tabular-nums">{ad.days_since_start === null ? <span className="text-muted-foreground">—</span> : NUMBER.format(ad.days_since_start)}</TableCell>
              <TableCell className="whitespace-nowrap text-muted-foreground">{ad.start_date ? observedDate(ad.start_date) : '—'}</TableCell>
              <TableCell className="whitespace-nowrap text-muted-foreground">{observedDate(ad.last_seen)}</TableCell>
              <TableCell className="whitespace-nowrap"><External url={adLibraryUrl(ad.ad_id)} className="text-primary">Library</External></TableCell>
            </TableRow>
          })}
        </TableBody>
      </Table>
    </div>
  </div>
}
