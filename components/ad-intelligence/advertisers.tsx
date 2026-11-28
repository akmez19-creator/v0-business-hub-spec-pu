'use client'

import { useState, type FormEvent } from 'react'
import useSWR from 'swr'
import { Building2, ChevronLeft, ChevronRight, Info, Loader2, Search } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { buildPageUrl } from '@/lib/ad-intelligence/discovery'
import { DEFAULT_ADVERTISER_FILTERS, DIRECTORY_PAGE_SIZES, filterParams } from '@/lib/ad-intelligence/filters'
import type { AdvertiserDirectory, AdvertiserFilters, AdvertiserRow } from '@/lib/ad-intelligence/types'
import { AdvertiserDetail } from './advertiser-detail'
import { FilterSelect } from './filters'
import { EmptyPanel, External, fetchIntelligence, NUMBER, observedDate } from './shared'

const SORTS: { value: NonNullable<AdvertiserFilters['sort']>; label: string }[] = [
  { value: 'active', label: 'Most active ads' }, { value: 'ads', label: 'Most ads observed' }, { value: 'new', label: 'Most new ads · 7 days' },
  { value: 'newest', label: 'Recently discovered' }, { value: 'last_seen', label: 'Recently observed' }, { value: 'name', label: 'Name A–Z' },
]

function priceRange(row: AdvertiserRow) {
  if (row.min_price === null || row.max_price === null) return '—'
  if (row.min_price === row.max_price) return `Rs ${NUMBER.format(row.min_price)}`
  return `Rs ${NUMBER.format(row.min_price)}–${NUMBER.format(row.max_price)}`
}

function Row({ row, index, ecommerce, explore, open }: { row: AdvertiserRow; index: number; ecommerce: boolean; explore: (pageId: string) => void; open: (row: AdvertiserRow) => void }) {
  return <TableRow className="text-xs [&>td]:py-1.5">
    <TableCell className="w-10 text-right tabular-nums text-muted-foreground">{NUMBER.format(index)}</TableCell>
    <TableCell className="max-w-64">
      <div className="flex min-w-0 flex-col">
        <button type="button" onClick={() => open(row)} className="max-w-full truncate text-left font-medium text-foreground underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring" title={`Details for ${row.page_name}`}>{row.page_name}</button>
        <span className="truncate font-mono text-[10px] text-muted-foreground">{row.page_id}</span>
      </div>
    </TableCell>
    <TableCell className="text-right tabular-nums font-medium">{NUMBER.format(row.active_ads)}</TableCell>
    <TableCell className="text-right tabular-nums text-muted-foreground">{NUMBER.format(row.total_ads)}</TableCell>
    <TableCell className="text-right tabular-nums">{row.new_ads_7d > 0 ? <span className="text-primary">+{NUMBER.format(row.new_ads_7d)}</span> : <span className="text-muted-foreground">0</span>}</TableCell>
    <TableCell className="max-w-56">
      {row.evidence.length ? <div className="flex flex-wrap gap-1">{row.evidence.slice(0, 3).map(item => <Badge key={item} variant="secondary" className="h-5 px-1.5 text-[10px] font-normal">{item}</Badge>)}{row.evidence.length > 3 && <span className="text-[10px] text-muted-foreground">+{row.evidence.length - 3}</span>}</div>
        : <span className="text-muted-foreground">{ecommerce ? '—' : 'No signal'}</span>}
    </TableCell>
    <TableCell className="max-w-48 truncate text-muted-foreground" title={row.categories.join(', ')}>{row.categories.join(', ') || '—'}</TableCell>
    <TableCell className="max-w-44 truncate">{row.domains[0] ? <External url={`https://${row.domains[0]}`} className="text-muted-foreground">{row.domains[0]}</External> : <span className="text-muted-foreground">—</span>}{row.domains.length > 1 && <span className="ml-1 text-[10px] text-muted-foreground">+{row.domains.length - 1}</span>}</TableCell>
    <TableCell className="whitespace-nowrap tabular-nums">{priceRange(row)}</TableCell>
    <TableCell className="whitespace-nowrap text-muted-foreground">{row.newest_start ? observedDate(row.newest_start) : '—'}</TableCell>
    <TableCell className="whitespace-nowrap text-muted-foreground">{observedDate(row.last_seen)}</TableCell>
    <TableCell className="whitespace-nowrap">
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => open(row)} aria-label={`Details for ${row.page_name}`} className="font-medium text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring">Details</button>
        <button type="button" onClick={() => explore(row.page_id)} aria-label={`Show ads from ${row.page_name}`} className="font-medium text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring">Ads</button>
        <External url={buildPageUrl(row.page_id)} className="text-muted-foreground">Library</External>
      </div>
    </TableCell>
  </TableRow>
}

export function Advertisers({ ecommerce, active, explore }: { ecommerce: boolean; active: boolean; explore: (pageId: string) => void }) {
  const [filters, setFilters] = useState<AdvertiserFilters>(DEFAULT_ADVERTISER_FILTERS)
  const [keyword, setKeyword] = useState('')
  const [selected, setSelected] = useState<AdvertiserRow | null>(null)
  const effective = { ...filters, ecommerce }
  const key = active ? `/api/ad-intelligence/advertisers?${filterParams(effective)}` : null
  const { data, error, isValidating } = useSWR<AdvertiserDirectory, Error>(key, fetchIntelligence, { keepPreviousData: true, revalidateOnFocus: false })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFilters({ ...filters, keyword: keyword.trim() || undefined, page: 1 })
  }
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1

  return <section className="flex flex-col gap-4" aria-busy={isValidating}>
    <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <h2 className="text-lg font-semibold">Advertiser directory {data && <span className="ml-2 text-sm font-normal text-muted-foreground">{NUMBER.format(data.total)} {ecommerce ? 'ecommerce ' : ''}pages</span>}</h2>
        <p className="mt-1 text-xs text-muted-foreground">One row per observed page; click a name for its running ads. {data ? `${NUMBER.format(data.summary.pages)} pages observed in total, ${NUMBER.format(data.summary.ecommercePages)} with ecommerce signals, ${NUMBER.format(data.summary.activePages)} with an ad active at last observation.` : 'Counts are the observed subset, not a census.'}</p>
      </div>
      <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row sm:items-end" onKeyDown={event => { if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault() }}>
        <div className="w-full sm:w-64"><label htmlFor="dir-keyword" className="sr-only">Search pages or domains</label><InputGroup><InputGroupInput id="dir-keyword" value={keyword} onChange={event => setKeyword(event.target.value)} placeholder="Page name, ID or domain" maxLength={200} /><InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon></InputGroup></div>
        <div className="w-full sm:w-48"><FilterSelect id="dir-sort" label="Sort" value={filters.sort ?? 'active'} options={SORTS} onChange={value => setFilters({ ...filters, sort: value as AdvertiserFilters['sort'], page: 1 })} /></div>
        <div className="w-full sm:w-40"><FilterSelect id="dir-status" label="Pages" value={filters.status ?? 'active'} options={[{ value: 'active', label: 'Active ads only' }, { value: 'all', label: 'All observed' }]} onChange={value => setFilters({ ...filters, status: value as AdvertiserFilters['status'], page: 1 })} /></div>
        <div className="w-full sm:w-32"><FilterSelect id="dir-size" label="Per page" value={String(filters.pageSize ?? 200)} options={DIRECTORY_PAGE_SIZES.map(size => ({ value: String(size), label: `${size} rows` }))} onChange={value => setFilters({ ...filters, pageSize: Number(value), page: 1 })} /></div>
        <Button type="submit" variant="outline" disabled={isValidating}>{isValidating ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Search data-icon="inline-start" />}Search</Button>
      </form>
    </div>

    {error && <Alert variant="destructive"><Info aria-hidden="true" /><AlertTitle>Could not load the directory</AlertTitle><AlertDescription>{error.message}</AlertDescription></Alert>}

    {!data && !error ? <div role="status" className="flex flex-col gap-1.5"><span className="sr-only">Loading advertisers</span>{[0, 1, 2, 3, 4, 5, 6, 7].map(value => <Skeleton key={value} className="h-8 w-full" />)}</div>
      : data && data.advertisers.length ? <div className="overflow-hidden rounded-lg border">
        <div className="max-h-[70vh] overflow-auto">
          <Table className="min-w-[1100px]">
            <TableHeader className="sticky top-0 z-10 bg-background shadow-[inset_0_-1px_0_0_var(--border)]">
              <TableRow className="text-xs [&>th]:h-9">
                <TableHead className="text-right">#</TableHead><TableHead>Advertiser</TableHead><TableHead className="text-right">Active</TableHead><TableHead className="text-right">Total</TableHead><TableHead className="text-right">New 7d</TableHead>
                <TableHead>Ecommerce signals · inferred</TableHead><TableHead>Categories · inferred</TableHead><TableHead>Destination</TableHead><TableHead>Price seen</TableHead><TableHead>Newest start</TableHead><TableHead>Last observed</TableHead><TableHead><span className="sr-only">Open</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>{data.advertisers.map((row, index) => <Row key={row.page_id} row={row} index={(data.page - 1) * data.pageSize + index + 1} ecommerce={ecommerce} explore={explore} open={setSelected} />)}</TableBody>
          </Table>
        </div>
      </div>
      : data && <EmptyPanel icon={Building2} title={data.summary.pages ? 'No pages match' : 'No advertisers observed yet'}>{data.summary.pages ? 'Widen the search, include all observed pages, or turn off the ecommerce switch above.' : 'Pages appear here once an approved collection step has imported public ads.'}</EmptyPanel>}

    {data && data.total > data.pageSize && <nav aria-label="Advertiser pages" className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-xs text-muted-foreground">Page {data.page} of {NUMBER.format(pages)} · {data.pageSize} rows per page</p>
      <div className="flex gap-2"><Button variant="outline" size="sm" disabled={isValidating || data.page <= 1} onClick={() => setFilters({ ...filters, page: data.page - 1 })}><ChevronLeft data-icon="inline-start" />Previous</Button><Button variant="outline" size="sm" disabled={isValidating || data.page >= pages} onClick={() => setFilters({ ...filters, page: data.page + 1 })}>Next<ChevronRight data-icon="inline-end" /></Button></div>
    </nav>}

    <AdvertiserDetail row={selected} ecommerce={ecommerce} onClose={() => setSelected(null)} explore={pageId => { setSelected(null); explore(pageId) }} />
  </section>
}
