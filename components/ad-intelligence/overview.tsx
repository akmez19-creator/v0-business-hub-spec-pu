import { Activity, ArrowDownRight, ArrowUpRight, Building2, Clock3, Eye, Layers3, Sparkles } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { adLibraryUrl } from '@/lib/ad-intelligence/urls'
import type { IntelligenceDashboard } from '@/lib/ad-intelligence/types'
import { EmptyPanel, External, Metric, NUMBER, observedDate } from './shared'

export function Overview({ data, ecommerce, showExplorer }: { data: IntelligenceDashboard; ecommerce: boolean; showExplorer: () => void }) {
  const overview = data.overview
  const categoriesTotal = overview.categories.reduce((sum, item) => sum + item.count, 0)
  return <div className="flex flex-col gap-5">
    <p className="text-xs text-muted-foreground">{ecommerce ? 'Ecommerce subset · inferred' : 'All-sector observed pool'} · Explorer filters other than ecommerce do not change this overview.</p>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <Metric label="Last observed active" value={overview.activeAds} description="Unique ad IDs, not a live market total" icon={Eye} />
      <Metric label="Advertisers observed" value={overview.advertisers} description="Pages with last-observed-active ads" icon={Building2} />
      <Metric label="Discovered in 7 days" value={overview.newAds7d} description="First seen here; not necessarily new ads" icon={Sparkles} />
      <Metric label="Stale active observations" value={overview.staleAds} description="Not observed again in the past 3 days" icon={Clock3} />
    </div>
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <Card><CardHeader><CardTitle>Category distribution</CardTitle><CardDescription>Inferred from public creative and page categories. Counts refer to the observed active subset.</CardDescription></CardHeader><CardContent>
        {overview.categories.length ? <Table><TableHeader><TableRow><TableHead>Sector · inferred</TableHead><TableHead className="text-right">Ads</TableHead><TableHead className="text-right">Share</TableHead></TableRow></TableHeader><TableBody>{overview.categories.map(item => <TableRow key={item.category}><TableCell>{item.category}</TableCell><TableCell className="text-right tabular-nums">{NUMBER.format(item.count)}</TableCell><TableCell className="text-right tabular-nums">{Math.round(item.count / Math.max(1, categoriesTotal) * 100)}%</TableCell></TableRow>)}</TableBody></Table>
          : <EmptyPanel icon={Layers3} title="The observed market starts here">Categories appear after the first approved collection. No sample advertisers have been added.</EmptyPanel>}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Advertiser activity changes</CardTitle><CardDescription>Two complete, comparable page snapshots are required. This is not a change in advertising spend.</CardDescription></CardHeader><CardContent>
        {ecommerce ? <EmptyPanel icon={Activity} title="Page movement uses all ads">Switch to all sectors to compare complete page totals. An inferred ecommerce subset cannot establish a complete count.</EmptyPanel>
          : overview.activity.length ? <ol className="flex flex-col divide-y">{overview.activity.map(item => <li key={item.page_id} className="flex items-start justify-between gap-3 py-3 first:pt-0"><div className="min-w-0"><External url={`https://www.facebook.com/${item.page_id}`} className="text-sm font-medium">{item.page_name}</External><p className="mt-1 text-xs text-muted-foreground">{item.previous} to {item.current} observed active</p><p className="mt-1 text-xs text-muted-foreground">{observedDate(item.previous_observed_at, true)} → {observedDate(item.observed_at, true)}</p></div><Badge variant="secondary">{item.change > 0 ? <ArrowUpRight aria-hidden="true" /> : <ArrowDownRight aria-hidden="true" />}{item.change > 0 ? '+' : ''}{item.change}</Badge></li>)}</ol>
            : <EmptyPanel icon={Activity} title="Waiting for comparable snapshots">Missing, capped, failed or status-unknown results never establish a decrease. The provider must explicitly certify completeness.</EmptyPanel>}
      </CardContent></Card>
    </div>
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <Card><CardHeader><CardTitle>Newly discovered</CardTitle><CardDescription>Ads first observed in the past 7 days. Their reported start may be earlier.</CardDescription></CardHeader><CardContent>
        {overview.newAds.length ? <ol className="flex flex-col divide-y">{overview.newAds.map(ad => <li key={ad.ad_id} className="flex items-start justify-between gap-3 py-3 first:pt-0"><div className="min-w-0"><External url={adLibraryUrl(ad.ad_id)} className="text-sm font-medium">{ad.page_name}</External><p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{ad.headline || `Ad ${ad.ad_id}`}</p></div><span className="shrink-0 text-xs text-muted-foreground">{observedDate(ad.first_seen)}</span></li>)}</ol>
          : <EmptyPanel icon={Sparkles} title="No recent discoveries yet">Each new ad will retain its first-observed timestamp.</EmptyPanel>}
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Longest-running signals</CardTitle><CardDescription>Days since the reported start for last-observed-active ads. Delivery may have paused.</CardDescription></CardHeader><CardContent>
        {overview.longestRunning.length ? <ol className="flex flex-col divide-y">{overview.longestRunning.map(ad => <li key={ad.ad_id} className="flex items-start justify-between gap-3 py-3 first:pt-0"><div className="min-w-0"><External url={adLibraryUrl(ad.ad_id)} className="text-sm font-medium">{ad.page_name}</External><p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{ad.headline || `Ad ${ad.ad_id}`}</p><p className="mt-1 text-xs text-muted-foreground">Started {observedDate(ad.start_date)} · seen {observedDate(ad.last_seen)}</p></div><Badge variant="secondary">{NUMBER.format(ad.days)} days</Badge></li>)}</ol>
          : <EmptyPanel icon={Clock3} title="No reported start dates yet">Unknown start dates stay unknown. Age is not evidence of profitability.</EmptyPanel>}
      </CardContent></Card>
    </div>
    <Card><CardHeader><CardTitle>Repeated products &amp; creatives</CardTitle><CardDescription>Inferred headline matches and non-empty creative fingerprints. Repetition does not prove that two products are identical.</CardDescription></CardHeader><CardContent className="flex flex-col gap-4">
      {overview.patterns.length ? <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{overview.patterns.map((pattern, index) => <li key={`${pattern.kind}-${index}`} className="flex flex-col gap-2 rounded-lg border p-4"><Badge variant="outline" className="w-fit">{pattern.kind === 'creative' ? 'Creative fingerprint' : 'Product / subject · inferred'}</Badge><p className="break-words text-sm font-medium">{pattern.label}</p><p className="text-xs text-muted-foreground">{NUMBER.format(pattern.ads)} ads · {NUMBER.format(pattern.advertisers)} advertisers</p></li>)}</ul>
        : <EmptyPanel icon={Layers3} title="Repetition needs evidence">Unrelated ads with blank creatives are never grouped together.</EmptyPanel>}
      <div className="flex justify-end"><Button variant="outline" onClick={showExplorer}>Explore individual ads<ArrowUpRight data-icon="inline-end" /></Button></div>
    </CardContent></Card>
    {overview.unknownAds > 0 && <p className="text-xs text-muted-foreground">{NUMBER.format(overview.unknownAds)} saved ads have an unknown last-reported status. They are excluded from active totals.</p>}
  </div>
}
