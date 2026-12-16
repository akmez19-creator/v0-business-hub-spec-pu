'use client'

import type { FormEvent, ReactNode } from 'react'
import { Search, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { IntelligenceFilters } from '@/lib/ad-intelligence/types'

function FilterField({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return <Field className="min-w-0"><FieldLabel htmlFor={id}>{label}</FieldLabel>{children}</Field>
}

export function FilterSelect({ id, label, value, options, onChange }: {
  id: string; label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void
}) {
  return <FilterField id={id} label={label}><Select value={value} onValueChange={onChange}><SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>{options.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectGroup></SelectContent></Select></FilterField>
}

export function FilterPanel({ draft, setDraft, categories, loading, apply, reset }: {
  draft: IntelligenceFilters; setDraft: (value: IntelligenceFilters) => void; categories: string[]
  loading: boolean; apply: (event: FormEvent<HTMLFormElement>) => void; reset: () => void
}) {
  const set = <K extends keyof IntelligenceFilters>(key: K, value: IntelligenceFilters[K]) => setDraft({ ...draft, [key]: value })
  const numeric = (value: string) => value === '' ? undefined : Number(value)
  return <Card className="gap-4 py-5">
    <CardHeader className="px-5"><CardTitle><span className="flex items-center gap-2 text-base"><SlidersHorizontal className="size-4" aria-hidden="true" />Explore saved ads</span></CardTitle><CardDescription>These filters search observations already in Made by Moris. They do not launch a paid collection.</CardDescription></CardHeader>
    <CardContent className="px-5"><form onSubmit={apply} className="flex flex-col gap-4" onKeyDown={event => { if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault() }}>
      <FieldGroup className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <FilterField id="int-keyword" label="Keyword"><InputGroup><InputGroupInput id="int-keyword" value={draft.keyword ?? ''} onChange={event => set('keyword', event.target.value)} placeholder="Copy, headline, page…" maxLength={200} /><InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon></InputGroup></FilterField>
        <FilterField id="int-advertiser" label="Advertiser / page ID"><Input id="int-advertiser" value={draft.advertiser ?? ''} onChange={event => set('advertiser', event.target.value)} placeholder="Page name or stable ID" maxLength={200} /></FilterField>
        <FilterSelect id="int-category" label="Category · inferred" value={draft.category || 'all'} onChange={value => set('category', value === 'all' ? undefined : value)} options={[{ value: 'all', label: 'All categories' }, ...categories.map(category => ({ value: category, label: category }))]} />
        <FilterSelect id="int-status" label="Last observed status" value={draft.status ?? 'active'} onChange={value => set('status', value as IntelligenceFilters['status'])} options={[{ value: 'active', label: 'Active when last observed' }, { value: 'inactive', label: 'Explicitly inactive' }, { value: 'unknown', label: 'Status unknown' }, { value: 'all', label: 'All saved ads' }]} />
      </FieldGroup>
      <details className="rounded-lg border p-4">
        <summary className="cursor-pointer rounded-sm text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">More filters <span className="ml-2 text-xs text-muted-foreground">Platform, domain, price, offer &amp; dates</span></summary>
        <FieldGroup className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <FilterSelect id="int-platform" label="Platform" value={draft.platform || 'all'} onChange={value => set('platform', value === 'all' ? undefined : value)} options={[{ value: 'all', label: 'All platforms' }, ...['facebook', 'instagram', 'messenger', 'audience_network', 'threads', 'whatsapp'].map(value => ({ value, label: value.replaceAll('_', ' ') }))]} />
          <FilterField id="int-domain" label="Destination domain"><Input id="int-domain" value={draft.domain ?? ''} onChange={event => set('domain', event.target.value)} placeholder="Domain contains…" maxLength={200} /></FilterField>
          <FilterField id="int-min-price" label="Minimum price (MUR)"><Input id="int-min-price" type="number" min={0} max={1_000_000_000} step="0.01" value={draft.minPrice ?? ''} onChange={event => set('minPrice', numeric(event.target.value))} placeholder="Any" /></FilterField>
          <FilterField id="int-max-price" label="Maximum price (MUR)"><Input id="int-max-price" type="number" min={draft.minPrice ?? 0} max={1_000_000_000} step="0.01" value={draft.maxPrice ?? ''} onChange={event => set('maxPrice', numeric(event.target.value))} placeholder="Any" /></FilterField>
          <FilterField id="int-offer" label="Offer contains"><Input id="int-offer" value={draft.offer ?? ''} onChange={event => set('offer', event.target.value)} placeholder="Free delivery, discount…" maxLength={200} /></FilterField>
          <FilterField id="int-since" label="Reported start · from"><Input id="int-since" type="date" value={draft.since ?? ''} onChange={event => set('since', event.target.value || undefined)} /></FilterField>
          <FilterField id="int-until" label="Reported start · to"><Input id="int-until" type="date" min={draft.since} value={draft.until ?? ''} onChange={event => set('until', event.target.value || undefined)} /></FilterField>
          <FieldGroup className="grid grid-cols-2 gap-2"><FilterField id="int-min-age" label="Min. age (days)"><Input id="int-min-age" type="number" min={0} max={100_000} step={1} value={draft.minAge ?? ''} onChange={event => set('minAge', numeric(event.target.value))} placeholder="Any" /></FilterField><FilterField id="int-max-age" label="Max. age (days)"><Input id="int-max-age" type="number" min={draft.minAge ?? 0} max={100_000} step={1} value={draft.maxAge ?? ''} onChange={event => set('maxAge', numeric(event.target.value))} placeholder="Any" /></FilterField></FieldGroup>
        </FieldGroup>
      </details>
      <div className="flex flex-wrap items-center justify-between gap-3"><p className="max-w-lg text-xs leading-relaxed text-muted-foreground">Numeric prices require explicit MUR or local currency evidence. Ambiguous rupee amounts stay as text.</p><div className="flex gap-2"><Button type="button" variant="ghost" onClick={reset} disabled={loading}>Reset filters</Button><Button type="submit" disabled={loading}><Search data-icon="inline-start" />Apply filters</Button></div></div>
    </form></CardContent>
  </Card>
}
