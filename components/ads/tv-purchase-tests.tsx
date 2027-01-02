'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { FlaskConical, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { periodWindow, periodLabel, type TvPeriod } from '@/lib/ads/tv-period'
import type { PurchaseTest, ReconciliationRow, TestReport } from '@/lib/ads/purchase-tests'

const API = '/api/facebook-ads/purchase-tests'
async function readJson(url: string) {
  const res = await fetch(url)
  const json = await res.json()
  if (!res.ok) throw new Error(json.error || 'Could not load purchase twins')
  return json
}
const money = (n: number, currency = 'MUR') => new Intl.NumberFormat('en-GB', { style: 'currency', currency, maximumFractionDigits: 2 }).format(n)

type Arm = { name: string; spend: number; purchases: number; clients: number; cac: number | null; bookedValue: number }

function OutcomeTable({ rows, names }: { rows: ReconciliationRow[]; names: Record<string, string> }) {
  return <div className="overflow-x-auto rounded-lg border"><table className="w-full text-left text-xs">
    <caption className="sr-only">Booked order rows and recorded outcomes, grouped by exact ad ID</caption>
    <thead className="bg-muted text-muted-foreground"><tr>{['Attribution', 'Booked rows', 'Cancelled', 'Booked value', 'Delivered rows', 'Paid rows'].map(h => <th className="whitespace-nowrap p-3 font-medium" key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr className="border-t" key={row.key}><th className="max-w-64 p-3 font-medium">{names[row.key] || row.key}</th>
      <td className="p-3 font-mono">{row.booked_rows}</td><td className="p-3 font-mono">{row.cancelled_rows}</td><td className="whitespace-nowrap p-3 font-mono">{money(row.booked_value)}</td><td className="p-3 font-mono">{row.delivered_rows}</td><td className="p-3 font-mono">{row.paid_rows}</td></tr>)}</tbody>
  </table></div>
}

function Comparison({ test }: { test: PurchaseTest }) {
  const { data, error, isLoading } = useSWR(test.launched_at ? `${API}?compare=${test.id}` : null, readJson, { revalidateOnFocus: false, shouldRetryOnError: false })
  if (!test.launched_at) return <p className="text-xs text-muted-foreground">Comparison starts once the twin is running.</p>
  if (isLoading) return <p className="text-xs text-muted-foreground">Loading side-by-side results…</p>
  if (error) return <p role="alert" className="text-xs text-destructive">{error.message}</p>
  if (!data?.arms) return <p className="text-xs text-muted-foreground">{data?.note}</p>
  const [original, twin] = data.arms as Arm[]
  const metric = (label: string, a: string, b: string) => <div className="grid grid-cols-3 gap-2 border-t py-2 text-xs" key={label}><span className="text-muted-foreground">{label}</span><span className="font-mono tabular-nums">{a}</span><span className="font-mono tabular-nums">{b}</span></div>
  return <div className="flex flex-col">
    <div className="grid grid-cols-3 gap-2 pb-2 text-xs font-medium"><span>{data.since} to {data.until}</span><span>Original · conversations</span><span>Twin · purchases</span></div>
    {metric('Spend', money(original.spend, 'USD'), money(twin.spend, 'USD'))}
    {metric('Booked clients', String(original.clients), String(twin.clients))}
    {metric('USD per booked client', original.cac === null ? '—' : money(original.cac, 'USD'), twin.cac === null ? '—' : money(twin.cac, 'USD'))}
    {metric('Booked value', money(original.bookedValue), money(twin.bookedValue))}
    {metric('Meta purchase events', String(original.purchases), String(twin.purchases))}
    <p className="pt-2 text-xs text-muted-foreground">{data.note}</p>
  </div>
}

export function TvPurchaseTests({ period, onChanged, readOnly, tablet }: { period: TvPeriod; onChanged: () => void; readOnly?: boolean; tablet?: boolean }) {
  const [open, setOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const window = periodWindow(period)
  const params = new URLSearchParams()
  if (window.entryDate) params.set('since', window.entryDate)
  if (window.entryDate) params.set('until', window.entryTo || window.entryDate)
  const { data, error, isLoading, mutate } = useSWR<TestReport>(open ? `${API}?${params}` : null, readJson, { revalidateOnFocus: false, shouldRetryOnError: false })
  const totals = data?.rows.find(r => r.key === '__total')
  const names: Record<string, string> = { __total: 'All rows in selected period', __other: 'Other / unresolved numeric ad IDs', __label: 'CRM label, not an ad ID', __missing: 'No ad ID' }
  data?.candidates.forEach(c => { names[c.id] = c.name })
  data?.tests.forEach(t => { if (t.campaign_id) names[t.campaign_id] = `${t.source_name} · purchase twin` })
  const busy = busyId !== null

  async function act(id: string, body: Record<string, unknown>) {
    if (readOnly || busy) return
    if (tablet && (body.action === 'start' || body.action === 'pause')) {
      const test = data?.tests.find(row => row.id === id)
      if (!test || !globalThis.confirm(body.action === 'start'
        ? 'Start the purchase twin for ' + test.source_name + ' with a total budget of ' + money(test.budget_minor / 100, test.currency) + '?'
        : 'Pause the purchase twin for ' + test.source_name + '?')) return
    }
    setBusyId(id); setMessage('')
    try {
      const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const result = await res.json()
      if (!res.ok) throw new Error(result.error || 'Action failed')
      setMessage(result.message || 'Saved.')
    } catch (e) { setMessage(e instanceof Error ? e.message : 'Action failed') }
    finally { await mutate(); onChanged(); setBusyId(null) }
  }
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button variant="outline" size="sm"><FlaskConical data-icon="inline-start" />Purchase twins</Button></DialogTrigger>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-5xl" onEscapeKeyDown={e => e.stopPropagation()}>
      <DialogHeader><DialogTitle>Purchase twins</DialogTitle><DialogDescription>One click creates a purchase-optimised copy of a campaign beside the original, same ads, same audience, Meta&apos;s guideline budget for 7 days, and shows both side by side. The original is never touched.</DialogDescription></DialogHeader>
      <div className="flex flex-wrap items-center justify-between gap-3"><Badge variant="secondary">{periodLabel(period)} · booked, not paid ROAS</Badge><Button variant="outline" size="sm" disabled={busy || isLoading} onClick={() => mutate()}><RefreshCw data-icon="inline-start" />Refresh</Button></div>
      {readOnly ? <p role="status">View only. Refresh campaign data to manage purchase twins.</p>
        : tablet && period.kind !== 'today' && <p role="status">Changes to purchase twins apply now. The selected dates only filter results.</p>}
      {(error || message) && <Alert variant={error ? 'destructive' : 'default'}><AlertTitle>{error ? 'Could not load' : 'Update'}</AlertTitle><AlertDescription>{error?.message || message}</AlertDescription></Alert>}
      {isLoading && <p role="status" className="text-sm text-muted-foreground">Reading active campaigns and matching booked orders…</p>}
      {data && <>
        <section className="flex flex-col gap-3" aria-labelledby="twins-heading"><h3 id="twins-heading" className="font-semibold">Running twins</h3>
          {data.tests.length === 0 && <p className="text-sm text-muted-foreground">No twin yet. Pick a campaign below.</p>}
          {data.tests.map(test => <article className="flex flex-col gap-3 rounded-lg border p-4" key={test.id}>
            <div className="flex flex-wrap items-start justify-between gap-3"><div><h4 className="text-sm font-semibold">{test.source_name}</h4><p className="text-xs text-muted-foreground">{money(test.budget_minor / 100, test.currency)} total · {test.days} days{test.end_at ? ` · ends ${new Date(test.end_at).toLocaleString()}` : ''}</p></div><Badge variant="outline">{test.status === 'active' ? 'Running' : test.status}</Badge></div>
            {test.error && <p role="alert" className="text-sm text-destructive">{test.error}</p>}
            <Comparison test={test} />
            <div className="flex flex-wrap gap-2">
              {test.status === 'ready' && <Button size="sm" disabled={busy || readOnly} onClick={() => act(test.id, { action: 'start', testId: test.id, confirmed: true })}>{busyId === test.id ? <Loader2 data-icon="inline-start" className="animate-spin" /> : null}Start</Button>}
              {test.status === 'failed' && <Button size="sm" disabled={busy || readOnly} onClick={() => { if (globalThis.confirm(`Finish the purchase twin of "${test.source_name}" inside its existing paused campaign and start it? WhatsApp destination, purchase goal, same cap. The original is unchanged.`)) act(test.id, { action: 'twin', campaignId: test.source_campaign_id, confirmed: true }) }}>{busyId === test.id ? <Loader2 data-icon="inline-start" className="animate-spin" /> : null}Finish twin & start</Button>}
              {test.campaign_id && ['active', 'ready'].includes(test.status) && <Button variant="outline" size="sm" disabled={busy || readOnly} onClick={() => act(test.id, { action: 'pause', testId: test.id })}>Pause twin</Button>}
              {test.campaign_id && <Button variant="outline" size="sm" asChild><a href={`https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${test.account_id}&selected_campaign_ids=${test.campaign_id}`} target="_blank" rel="noopener noreferrer">View in Meta</a></Button>}
            </div>
          </article>)}
        </section>
        <section className="flex flex-col gap-3 border-t pt-4" aria-labelledby="candidates-heading"><h3 id="candidates-heading" className="font-semibold">Active campaigns without a twin</h3>
          {data.candidates.length === 0 && <p className="text-sm text-muted-foreground">Every active campaign already has a twin.</p>}
          <ul className="flex flex-col divide-y rounded-lg border">{data.candidates.map(c => <li className="flex flex-wrap items-center justify-between gap-3 p-3" key={c.id}>
            <div className="min-w-0"><p className="truncate text-sm font-medium">{c.account} · {c.name}</p><p className="text-xs text-muted-foreground">{c.goal || 'goal unknown'} · {c.destination || 'destination unknown'}{c.blocker ? ` · ${c.blocker}` : ''}</p></div>
            <Button size="sm" disabled={busy || readOnly || !!c.blocker} onClick={() => { if (globalThis.confirm(`Create and start a purchase twin of "${c.name}"? Same ads and audience, purchase goal, Meta's guideline budget x 7 days as a hard lifetime cap. The original is unchanged.`)) act(c.id, { action: 'twin', campaignId: c.id, confirmed: true }) }}>{busyId === c.id ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <FlaskConical data-icon="inline-start" />}Create twin</Button>
          </li>)}</ul>
        </section>
        <details className="border-t pt-4"><summary className="cursor-pointer text-sm font-medium">Order reconciliation for {periodLabel(period)} · {totals?.booked_rows || 0} booked rows, {totals?.cancelled_rows || 0} cancelled</summary>
          <div className="mt-3 flex flex-col gap-3"><Alert><AlertTitle>Different measurements</AlertTitle><AlertDescription>Booked clients come from our own orders tagged with the exact ad ID. Meta purchase events are Meta&apos;s attribution. Delivered and paid are empty until the ledger records them.</AlertDescription></Alert><OutcomeTable rows={data.rows} names={names} /></div>
        </details>
      </>}
    </DialogContent>
  </Dialog>
}
