'use client'

import { useEffect, useState, type FormEvent } from 'react'
import useSWR from 'swr'
import { ChevronLeft, ChevronRight, Globe2, Info, LayoutGrid, Loader2, PauseCircle, Play, Radar, RefreshCw, Rows3, Search } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { DEFAULT_FILTERS, EXPLORER_PAGE_SIZES, filterParams, parseFilters } from '@/lib/ad-intelligence/filters'
import type { IntelligenceDashboard, IntelligenceFilters } from '@/lib/ad-intelligence/types'
import { AdCard } from './ad-card'
import { AdRows } from './ad-rows'
import { Advertisers } from './advertisers'
import { FilterPanel, FilterSelect } from './filters'
import { Overview } from './overview'
import { Coverage, Similarity } from './research-panels'
import { EmptyPanel, fetchIntelligence, NUMBER, observedDate, USD } from './shared'

export default function AdIntelligenceDashboard({ initialData, initialFilters = DEFAULT_FILTERS, canRefresh = false }: {
  initialData: IntelligenceDashboard; initialFilters?: IntelligenceFilters; canRefresh?: boolean
}) {
  const [filters, setFilters] = useState<IntelligenceFilters>(initialFilters)
  const [draft, setDraft] = useState<IntelligenceFilters>(initialFilters)
  const [tab, setTab] = useState('overview')
  const [validation, setValidation] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [density, setDensity] = useState<'cards' | 'rows' | null>(null)
  const key = `/api/ad-intelligence?${filterParams(filters)}`
  const initialKey = `/api/ad-intelligence?${filterParams(initialFilters)}`
  const { data = initialData, error, isValidating, mutate } = useSWR<IntelligenceDashboard, Error>(key, fetchIntelligence, {
    fallbackData: key === initialKey ? initialData : undefined,
    // SWR 2.4 otherwise reports fallback-only data as validating after a local rerender without starting a request.
    keepPreviousData: true, revalidateOnMount: key !== initialKey, revalidateIfStale: false, revalidateOnFocus: false,
    refreshInterval: value => value && value.coverage.open > 0 ? 15_000 : 0,
  })

  useEffect(() => {
    const restore = () => {
      try {
        const next = parseFilters(new URLSearchParams(window.location.search))
        setFilters(next); setDraft(next); setValidation(null)
      } catch { setValidation('The URL contains invalid filters. Reset filters to continue.') }
    }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [])

  function load(next: IntelligenceFilters) {
    try {
      const validated = parseFilters(filterParams(next))
      setValidation(null); setFilters(validated); setDraft(validated)
      window.history.pushState(null, '', `${window.location.pathname}?${filterParams(validated)}`)
    } catch (error) { setValidation(error instanceof Error ? error.message : 'Check the filter values.') }
  }
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    load({ ...draft, ecommerce: filters.ecommerce, page: 1 })
  }
  function reset() { load({ ...DEFAULT_FILTERS, ecommerce: filters.ecommerce }) }
  function exploreAdvertiser(pageId: string) {
    load({ ...DEFAULT_FILTERS, ecommerce: filters.ecommerce, status: 'all', advertiser: pageId, pageSize: 100 })
    setDensity('rows'); setTab('explorer')
  }

  async function advanceCollection() {
    setConfirmOpen(false); setRefreshing(true); setNotice(null)
    try {
      const response = await fetch('/api/ad-intelligence/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: '{}' })
      if (!response.ok) throw new Error(response.status === 409 ? 'Collection is disabled, unapproved or not fully configured.' : 'This collection step was not confirmed. Check collection health before retrying.')
      const result = await response.json() as { message?: string }
      setNotice(result.message ?? 'Collection state updated. Check collection health for its saved checkpoint.')
      await mutate()
    } catch (error) { setNotice(error instanceof Error ? error.message : 'The collection step could not finish.') }
    finally { setRefreshing(false) }
  }

  const ready = data.enabled && data.configured && data.collection.approved
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize))
  // Thousands of ads read better as rows; cards stay the default only while the result set is small.
  const layout = density ?? (data.total > 100 ? 'rows' : 'cards')
  return <div className="mx-auto flex w-full min-w-0 max-w-[1600px] flex-col gap-6 p-1 sm:p-3" data-ad-intelligence>
    <header className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
      <div className="flex flex-col gap-3"><div className="flex flex-wrap items-center gap-2"><Badge variant="outline"><Globe2 aria-hidden="true" />Mauritius · MU</Badge><span className="text-xs tracking-wide text-muted-foreground">META AD LIBRARY / PUBLIC OBSERVATIONS</span></div><div><h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Mauritius Ad Intelligence</h1><p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">Discover the broader market. Follow advertisers, compare creative signals and keep an honest record of what was observed.</p></div></div>
      <div className="flex shrink-0 flex-col gap-3 lg:items-end"><Badge variant="secondary">{ready ? <Radar aria-hidden="true" /> : <PauseCircle aria-hidden="true" />}{ready ? data.collection.mode === 'test' ? 'Approved test mode' : 'Collection enabled' : 'Collection paused'}</Badge><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={isValidating} onClick={() => void mutate()}>{isValidating ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" />}Refresh saved data</Button>{canRefresh && <Button size="sm" disabled={!ready || refreshing} onClick={() => setConfirmOpen(true)} title={!ready ? 'Requires secure credentials and explicit test-budget approval' : 'Advance one bounded collection step'}>{refreshing ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Play data-icon="inline-start" />}Collection step</Button>}</div></div>
    </header>

    {!ready && <Alert><PauseCircle aria-hidden="true" /><AlertTitle>Collection is safely paused</AlertTitle><AlertDescription><p>No paid run or recurring collection is enabled. Connect Apify securely and approve the one-off test budget before enabling collection. Existing observations remain available.</p><Button variant="link" size="sm" onClick={() => setTab('coverage')} className="w-fit px-0">View setup &amp; collection health</Button></AlertDescription></Alert>}
    {(error || validation) && <Alert variant="destructive"><Info aria-hidden="true" /><AlertTitle>Could not update this view</AlertTitle><AlertDescription>{validation || error?.message} Previously displayed observations are retained, not replaced by zeros.</AlertDescription></Alert>}
    {notice && <Alert role="status"><Info aria-hidden="true" /><AlertTitle>Collection update</AlertTitle><AlertDescription>{notice}</AlertDescription></Alert>}

    <Tabs value={tab} onValueChange={setTab} className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
        <div className="min-w-0 overflow-x-auto pb-1"><TabsList className="h-auto min-h-10 w-max gap-1 p-1" aria-label="Ad Intelligence views"><TabsTrigger value="overview">Overview</TabsTrigger><TabsTrigger value="advertisers">Advertisers</TabsTrigger><TabsTrigger value="explorer">Ad explorer</TabsTrigger><TabsTrigger value="similarity">MBM / DBM similarity</TabsTrigger><TabsTrigger value="coverage">Collection health</TabsTrigger></TabsList></div>
        <Field orientation="horizontal" className="w-auto shrink-0"><Switch id="int-ecommerce" checked={Boolean(filters.ecommerce)} onCheckedChange={checked => load({ ...filters, ecommerce: checked, page: 1 })} /><FieldLabel htmlFor="int-ecommerce">Ecommerce only <span className="font-normal text-muted-foreground">· inferred</span></FieldLabel></Field>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-muted-foreground"><span>{filters.ecommerce ? 'Ecommerce sellers · inferred from ad wording and shop links' : 'All sectors'} · Mauritius-filtered discovery, not a census</span><span role="status">{isValidating ? 'Updating from saved observations…' : `Latest observation: ${observedDate(data.overview.latestObservation, true)}`}</span></div>
      <TabsContent value="overview"><Overview data={data} ecommerce={Boolean(filters.ecommerce)} showExplorer={() => setTab('explorer')} /></TabsContent>
      <TabsContent value="advertisers"><Advertisers ecommerce={Boolean(filters.ecommerce)} active={tab === 'advertisers'} explore={exploreAdvertiser} /></TabsContent>
      <TabsContent value="explorer" className="flex flex-col gap-5">
        <FilterPanel draft={draft} setDraft={setDraft} categories={data.overview.categories.map(item => item.category)} loading={isValidating} apply={apply} reset={reset} />
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between"><div><h2 className="text-lg font-semibold">Observed ads <span className="ml-2 text-sm font-normal text-muted-foreground">{NUMBER.format(data.total)} results</span></h2><p className="mt-1 text-xs text-muted-foreground">Active means active at the last observation. Open a card to see evidence and immutable history.</p></div><div className="flex flex-wrap items-end gap-3"><div className="w-full sm:w-52"><FilterSelect id="int-sort" label="Sort by" value={filters.sort ?? 'newest'} options={[{ value: 'newest', label: 'Recently discovered' }, { value: 'oldest', label: 'Oldest reported start' }, { value: 'last_seen', label: 'Recently observed' }]} onChange={value => load({ ...filters, sort: value as IntelligenceFilters['sort'], page: 1 })} /></div><div className="w-full sm:w-32"><FilterSelect id="int-size" label="Per page" value={String(filters.pageSize ?? 24)} options={EXPLORER_PAGE_SIZES.map(size => ({ value: String(size), label: `${size} ads` }))} onChange={value => load({ ...filters, pageSize: Number(value), page: 1 })} /></div><ToggleGroup type="single" variant="outline" value={layout} onValueChange={value => { if (value) setDensity(value as 'cards' | 'rows') }} aria-label="Result layout"><ToggleGroupItem value="rows" aria-label="Compact rows"><Rows3 aria-hidden="true" /></ToggleGroupItem><ToggleGroupItem value="cards" aria-label="Cards"><LayoutGrid aria-hidden="true" /></ToggleGroupItem></ToggleGroup></div></div>
        <div aria-busy={isValidating}>{isValidating && !data.ads.length ? <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" role="status"><span className="sr-only">Loading saved ads</span>{[0, 1, 2].map(value => <Skeleton key={value} className="h-80 w-full" />)}</div> : data.ads.length ? layout === 'rows' ? <AdRows ads={data.ads} offset={(data.page - 1) * data.pageSize} /> : <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">{data.ads.map(ad => <AdCard key={ad.ad_id} ad={ad} />)}</div> : <EmptyPanel icon={Search} title={data.overview.latestObservation ? 'No ads match these filters' : 'No public ads collected yet'}>{data.overview.latestObservation ? 'Try a broader keyword or reset the filters. Unknown fields are not invented to match a filter.' : 'This view will use real Apify observations after the approved test. There are no demo records.'}</EmptyPanel>}</div>
        <nav aria-label="Ad result pages" className="flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-muted-foreground">Page {data.page} of {pages} · up to {data.pageSize} ads per page</p><div className="flex gap-2"><Button variant="outline" disabled={isValidating || data.page <= 1} onClick={() => load({ ...filters, page: data.page - 1 })}><ChevronLeft data-icon="inline-start" />Previous</Button><Button variant="outline" disabled={isValidating || data.page >= pages} onClick={() => load({ ...filters, page: data.page + 1 })}>Next<ChevronRight data-icon="inline-end" /></Button></div></nav>
      </TabsContent>
      <TabsContent value="similarity"><Similarity data={data} /></TabsContent>
      <TabsContent value="coverage"><Coverage data={data} /></TabsContent>
    </Tabs>
    <p className="border-t pt-4 text-xs leading-relaxed text-muted-foreground">Public observations only. Inferences are explained, absent ads are not marked inactive, and no spend, sales, ROAS, conversion or impression estimates are produced.</p>

    <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}><DialogContent><DialogHeader><DialogTitle>Advance one collection step?</DialogTitle><DialogDescription>{data.collection.mode === 'test' ? 'Only the single approved Mauritius test is eligible. Once it exists, later steps resume it rather than launch another run.' : 'This step resumes a saved run, or reserves one due all-sector search or page refresh.'}</DialogDescription></DialogHeader><p className="text-sm leading-relaxed">A new run reserves at most <strong>{USD.format(data.collection.maxRunUsd)}</strong>, with a {data.collection.maxAdsPerRun}-result limit and {data.collection.timeoutSeconds}-second provider timeout. Optional enrichments are off. Polling or importing does not launch a new run.</p><DialogFooter><Button variant="outline" onClick={() => setConfirmOpen(false)}>Cancel</Button><Button onClick={() => void advanceCollection()} disabled={refreshing || !ready}>Advance approved collection</Button></DialogFooter></DialogContent></Dialog>
  </div>
}
