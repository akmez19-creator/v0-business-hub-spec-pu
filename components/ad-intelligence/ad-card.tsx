'use client'

import { useState } from 'react'
import Image from 'next/image'
import { ImageOff, Layers3 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import type { AdRecord } from '@/lib/ad-intelligence/types'
import { adLibraryUrl, mediaUrl } from '@/lib/ad-intelligence/urls'
import { ObservationHistory } from './history'
import { Datum, External, NUMBER, observedDate } from './shared'

function AdMedia({ ad }: { ad: AdRecord }) {
  const [failed, setFailed] = useState(false)
  const media = ad.media.find(item => mediaUrl(item.url))
  const url = media && mediaUrl(media.url)
  return <div className="relative flex aspect-[16/10] items-center justify-center overflow-hidden bg-muted/30">
    {!media || !url || failed ? <div className="flex flex-col items-center gap-2 px-4 text-center text-muted-foreground"><ImageOff className="size-7" aria-hidden="true" /><span className="text-xs">{failed ? 'This media link is no longer available' : 'Creative preview not supplied'}</span></div>
      : media.type === 'video' ? <video src={url} poster={mediaUrl(media.previewUrl) ?? undefined} controls preload="none" className="size-full object-contain" aria-label={`Ad video from ${ad.page_name}`} onError={() => setFailed(true)} />
      : <Image src={url} alt={`Public ad creative from ${ad.page_name}`} width={640} height={400} unoptimized loading="lazy" referrerPolicy="no-referrer" className="size-full object-contain" onError={() => setFailed(true)} />}
    {ad.media.length > 1 && <Badge variant="secondary" className="absolute right-3 top-3"><Layers3 aria-hidden="true" />{ad.media.length} assets</Badge>}
  </div>
}

export function AdCard({ ad }: { ad: AdRecord }) {
  const [detailsOpen, setDetailsOpen] = useState(false)
  return <Card className="min-w-0 gap-0 overflow-hidden py-0">
    <CardHeader className="gap-3 p-4">
      <CardTitle><External url={ad.page_url ?? `https://www.facebook.com/${ad.page_id}`} className="max-w-full"><span className="truncate text-sm" title={ad.page_name}>{ad.page_name}</span></External></CardTitle>
      <p className="break-all text-xs text-muted-foreground">Page {ad.page_id} · {NUMBER.format(ad.page_active_ads)} last observed active{ad.page_stale_ads > 0 ? ` (${ad.page_stale_ads} stale)` : ''}</p>
      <div className="flex flex-wrap gap-1.5"><Badge variant={ad.is_active === true ? 'secondary' : 'outline'}>{ad.is_active === true ? 'Last observed active' : ad.is_active === false ? 'Explicitly inactive' : 'Status unknown'}</Badge>{ad.freshness === 'stale' && <Badge variant="outline">Stale · over 3 days</Badge>}</div>
    </CardHeader>
    <AdMedia key={`${ad.ad_id}-${ad.creative_hash}`} ad={ad} />
    <CardContent className="flex flex-1 flex-col gap-4 p-4">
      <div className="flex flex-wrap gap-1.5"><Badge variant="secondary">{ad.category} · inferred</Badge>{ad.platforms.map(platform => <Badge key={platform} variant="outline">{platform.replaceAll('_', ' ')}</Badge>)}</div>
      <div><h3 className="line-clamp-2 text-sm font-semibold">{ad.headline || 'No headline supplied'}</h3><p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">{ad.copy || 'No ad copy supplied.'}</p></div>
      {(ad.price_text || ad.offer) && <div className="flex flex-col gap-1 rounded-lg bg-muted/40 p-3"><p className="text-xs font-medium text-primary">Extracted from the ad</p>{ad.price_text && <p className="text-sm font-medium">{ad.price_text}{ad.price_mur === null && <span className="ml-1 text-xs font-normal text-muted-foreground">· currency unconfirmed</span>}</p>}{ad.offer && <p className="text-xs leading-relaxed text-muted-foreground">{ad.offer}</p>}</div>}
      <dl className="mt-auto grid grid-cols-2 gap-3"><Datum label="Reported start">{ad.start_date ? observedDate(ad.start_date) : 'Not reported'}</Datum><Datum label="Days since reported start">{ad.days_since_start === null ? 'Unknown' : `${NUMBER.format(ad.days_since_start)} days`}</Datum><Datum label="Call to action">{ad.cta || 'Not supplied'}</Datum><Datum label="Last observed">{observedDate(ad.last_seen)}</Datum></dl>
    </CardContent>
    <CardFooter className="flex flex-col items-stretch gap-3 px-4 pb-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs"><External url={adLibraryUrl(ad.ad_id)} className="font-medium text-primary">Ad Library · {ad.ad_id}</External>{ad.destination_domain && <External url={ad.destination_url} className="max-w-full break-all text-muted-foreground">{ad.destination_domain}</External>}</div>
      <Separator />
      <details onToggle={event => setDetailsOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer rounded-sm text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">Full creative, evidence &amp; history</summary>
        {detailsOpen && <div className="mt-4 flex flex-col gap-4">
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{ad.copy || 'No copy supplied.'}</p>
          <dl className="grid grid-cols-2 gap-4"><Datum label="First observed">{observedDate(ad.first_seen, true)}</Datum><Datum label="Last observed">{observedDate(ad.last_seen, true)}</Datum><Datum label="Last observed active">{observedDate(ad.last_active_seen, true)}</Datum><Datum label="Reported end">{ad.end_date ? observedDate(ad.end_date) : 'Not reported'}</Datum><Datum label="Extracted price (MUR)">{ad.price_mur === null ? 'Unconfirmed / not extracted' : `Rs ${NUMBER.format(ad.price_mur)}`}</Datum><Datum label="Product / subject · inferred">{ad.product_label || 'No confident headline signal'}</Datum></dl>
          {ad.destination_url && <External url={ad.destination_url} className="break-all text-xs">{ad.destination_url}</External>}
          {!!ad.media.length && <div className="flex flex-wrap gap-3">{ad.media.map((asset, i) => <External key={`${asset.url}-${i}`} url={asset.url} className="text-xs text-primary">{asset.type === 'video' ? 'Video' : 'Image'} {i + 1}</External>)}</div>}
          {ad.cards.length > 0 && <section className="flex flex-col gap-2"><h4 className="text-sm font-medium">Carousel cards</h4>{ad.cards.map((card, i) => <div key={i} className="flex flex-col gap-1 rounded-lg border p-3 text-xs"><p className="font-medium">{card.title || `Card ${i + 1}`}</p><p className="whitespace-pre-wrap break-words text-muted-foreground">{card.body || 'No card copy supplied'}</p>{card.cta && <p>CTA: {card.cta}</p>}<External url={card.link_url}>{card.link_url || 'No destination supplied'}</External></div>)}</section>}
          <div className="flex flex-col gap-2 rounded-lg bg-muted/40 p-3 text-xs leading-relaxed"><h4 className="font-medium">Why these labels? · inferred</h4><p className="text-muted-foreground">Category: {ad.category_evidence.join(', ') || 'No specific evidence found'}.</p><p className="text-muted-foreground">Product keywords: {ad.product_tokens.join(', ') || 'Not extracted'}.</p><p className="text-muted-foreground">Ecommerce: {ad.ecommerce_evidence.join(', ') || 'No affirmative signal; this does not prove the page is not ecommerce'}.</p></div>
          <Separator /><ObservationHistory adId={ad.ad_id} />
          <p className="text-xs leading-relaxed text-muted-foreground">Age does not prove uninterrupted ad delivery. Page counts are the observed subset, not a complete page total. Media links may expire.</p>
        </div>}
      </details>
    </CardFooter>
  </Card>
}
