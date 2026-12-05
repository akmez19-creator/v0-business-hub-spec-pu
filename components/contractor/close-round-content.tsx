'use client'

import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { recordRoundOutcome } from '@/lib/round-outcome-actions'
import { compareRte } from '@/lib/allocation/rte'
import { stopRanker, type StopOrders } from '@/lib/route-order'
import { priceFor, setSize } from '@/lib/orders/quick-order'
import { readItemChange, withoutItemChange } from '@/lib/stock/item-change'
import { CheckCircle2, ChevronLeft, ChevronRight, PackageX, CalendarClock, Banknote, Smartphone, Landmark, AlertTriangle, Repeat, PackageOpen, Plus, X, Search } from 'lucide-react'
import { VanSaleForm } from './van-sale-form'
import { DeliveryAddress } from '@/components/deliveries/delivery-address'
import type { DeliveryAddressFields } from '@/lib/delivery-address'
import { useActiveRoundRefresh } from '@/lib/use-active-round-refresh'

interface Order extends DeliveryAddressFields {
  id: string
  order_code: string | null
  customer_name: string
  contact_1: string | null
  locality: string | null
  products: string | null
  qty: number
  amount: number
  sales_type: string | null
  notes: string | null
  status: string
  rider_id: string | null
  active_date: string
  payment_method: string | null
  rescheduled_to: string | null
  delivery_notes: string | null
  rte?: string | null
  list_product?: string | null
  reschedule_by?: string | null
  reschedule_reason?: string | null
  reschedule_at?: string | null
}

/** The rider's run order (RTE stop code, same comparator as the Regions page), then region. */
// Run order: the stop code (route then stop number), then region, then client A-Z so one stop
// with several clients lists them in a stable, readable order.
const byRunOrder = (a: Order, b: Order) => compareRte(a.rte, b.rte) || (a.locality ?? '').localeCompare(b.locality ?? '') || a.customer_name.localeCompare(b.customer_name, undefined, { sensitivity: 'base' })
/** A-Z by customer name (the sheet's other reading order), ties by run order. */
const byName = (a: Order, b: Order) => a.customer_name.localeCompare(b.customer_name, undefined, { sensitivity: 'base' }) || byRunOrder(a, b)
/** By product (same product grouped), ties by name. */
const byProduct = (a: Order, b: Order) => (a.list_product ?? a.products ?? '').localeCompare(b.list_product ?? b.products ?? '', undefined, { sensitivity: 'base' }) || byName(a, b)
/** By result: open first, then postponed, CMS, delivered - ties by name. */
const resultRank = (o: Order) => (o.status === 'pending' || o.status === 'assigned' ? (o.rescheduled_to ? 1 : 0) : o.status === 'cms' || o.status === 'nwd' ? 2 : 3)
const byResult = (a: Order, b: Order) => resultRank(a) - resultRank(b) || byName(a, b)
type SortMode = 'rte' | 'name' | 'product' | 'result'

type ResultFilter = 'all' | 'open' | 'cash' | 'juice' | 'bank' | 'cms' | 'postponed'
const RESULT_FILTERS: [ResultFilter, string][] = [['all', 'All'], ['cash', 'Cash'], ['juice', 'Juice'], ['bank', 'Bank'], ['cms', 'CMS'], ['postponed', 'Postponed'], ['open', 'Open']]
/** One word per result, the same buckets as the printed sheet's result column. */
const resultKind = (o: Order, day: string): Exclude<ResultFilter, 'all'> =>
  o.status === 'delivered' ? (o.payment_method === 'juice' ? 'juice' : o.payment_method === 'bank' ? 'bank' : 'cash')
    : o.status === 'cms' || o.status === 'nwd' ? 'cms'
      : o.rescheduled_to && o.rescheduled_to > day ? 'postponed' : 'open'
/** Words a search can hit for the result ("cms", "not reached", "postponed", "cash"...). */
const resultWords = (o: Order, day: string) => ({ cash: 'delivered cash', juice: 'delivered juice', bank: 'delivered bank', cms: o.status === 'nwd' ? 'nwd refused cms' : 'cms not reached', postponed: 'postponed moved', open: 'open to close pending' })[resultKind(o, day)]
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** What the store counted for this round, to close the sheet on the same number as the shortage. */
export interface RoundStoreCount { expected: number; counted: number }

type Mode = 'delivered' | 'swapped' | 'cms' | 'postpone' | 'no_stock'
interface Product { id: string; name: string; price: number; bundle_prices?: Record<string, number | string> | null }

/**
 * What the catalogue charges for `qty` of a product: bundle tiers count (2 Aluminium Tape = Rs 775, not 950), and a
 * product sold only in sets is priced per set (1 x Ice Cube Mold = one set of 3 = Rs 475).
 */
const cataloguePrice = (p: Product, qty: number) => {
  const sets = setSize(p)
  const price = sets > 0 ? qty * priceFor(p, sets) : priceFor(p, qty)
  return price > 0 ? price : Math.round(p.price * qty)
}

const fmtRs = (n: number) => `Rs ${n.toLocaleString()}`
const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
// UTC arithmetic on purpose: local midnight + toISOString() lands on the PREVIOUS day in any browser east of UTC
// (Mauritius is UTC+4), so "next day" from Mon 9 Nov resolved to Mon 9 Nov again (owner, 9 Nov).
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }

export function CloseRoundContent({ selectedDate, availableDates, today, riders, orders, products, localities = [], basePath = '/dashboard/contractors/close-round', title = 'Close the round', onBehalfOf, currentUserId = null, stopOrders = {}, storeCount = null }: { storeCount?: RoundStoreCount | null; stopOrders?: StopOrders; selectedDate: string; availableDates: string[]; today: string; riders: { id: string; name: string }[]; orders: Order[]; products: Product[]; localities?: string[]; basePath?: string; title?: string; onBehalfOf?: string; currentUserId?: string | null }) {
  const router = useRouter()
  useActiveRoundRefresh(orders.some((order) => order.status === 'pending' || order.status === 'assigned'))
  const [riderFilter, setRiderFilter] = useState<string>('all')
  // Default A-Z: the contractor reads his sheet by client name; run order is one tap away.
  const [sortMode, setSortMode] = useState<SortMode>('rte')
  const [editing, setEditing] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const idx = availableDates.indexOf(selectedDate)
  const go = (d: string) => router.push(`${basePath}?date=${d}`)

  // A route rearranged in the Route check before printing is the run order of that rider, as on his sheet.
  const rankOf = stopRanker(stopOrders)
  const byCheckedRoute = (a: Order, b: Order) => {
    if (a.rider_id !== b.rider_id) return 0
    const ra = rankOf(a.rider_id, a.locality)
    const rb = rankOf(b.rider_id, b.locality)
    return ra !== null && rb !== null ? ra - rb : 0
  }
  const sorter = sortMode === 'rte' ? (a: Order, b: Order) => byCheckedRoute(a, b) || byRunOrder(a, b) : sortMode === 'product' ? byProduct : sortMode === 'result' ? byResult : byName
  const open = orders.filter((o) => (o.status === 'pending' || o.status === 'assigned') && o.active_date === selectedDate).sort(sorter)
  const done = orders.filter((o) => !open.includes(o)).sort(sorter)
  // Same client with several items that day = one stop: badge so the rider does not read it as two deliveries.
  const stopKey = (o: Order) => { const ph = (o.contact_1 ?? '').replace(/\D/g, '').slice(-7); return `${o.rider_id ?? ''}|${ph || o.customer_name.trim().toLowerCase()}` }
  const stopCount = new Map<string, number>()
  for (const o of orders) if (o.active_date === selectedDate && o.status !== 'cancelled') stopCount.set(stopKey(o), (stopCount.get(stopKey(o)) ?? 0) + 1)
  const q = query.trim()
  const riderName = (id: string | null) => riders.find((r) => r.id === id)?.name ?? '—'
  // Every word must match somewhere (accents ignored): "patrice cms", "475 juice", "5912 3456" or "+230 5912..." for a phone.
  const terms = fold(q).split(/\s+/).filter(Boolean)
  const matches = (o: Order) => {
    if (!terms.length) return true
    const hay = fold([o.customer_name, o.products, o.list_product, o.locality, o.contact_1, o.order_code, o.notes, o.delivery_notes, o.rte, riderName(o.rider_id), resultWords(o, selectedDate), String(o.amount)].join(' '))
    const phone = (o.contact_1 ?? '').replace(/\D/g, '').replace(/^230/, '')
    const phoneQuery = q.replace(/\D/g, '').replace(/^230/, '')
    if (/^[\d\s+-]+$/.test(q) && phoneQuery.length >= 3 && phone.includes(phoneQuery)) return true
    return terms.every((t) => hay.includes(t))
  }
  const [resultFilter, setResultFilter] = useState<ResultFilter>('all')
  const shown = (list: Order[]) => (riderFilter === 'all' ? list : list.filter((o) => o.rider_id === riderFilter)).filter((o) => resultFilter === 'all' || resultKind(o, selectedDate) === resultFilter).filter(matches)

  // Postponements made by someone else (agent / office / storekeeper) on this round day - the rider did not do them.
  const officeChanged = useMemo(() => orders.filter((o) => o.rescheduled_to && o.rescheduled_to > selectedDate && o.reschedule_by && o.reschedule_by !== currentUserId && (o.reschedule_at ?? '').slice(0, 10) >= selectedDate), [orders, selectedDate, currentUserId])
  const totals = useMemo(() => {
    const dlv = done.filter((o) => o.status === 'delivered')
    return {
      delivered: dlv.length,
      cash: dlv.filter((o) => o.payment_method === 'cash').reduce((s, o) => s + o.amount, 0),
      juice: dlv.filter((o) => o.payment_method === 'juice').reduce((s, o) => s + o.amount, 0),
      cms: done.filter((o) => o.status === 'cms').length,
      postponed: done.filter((o) => o.rescheduled_to && o.rescheduled_to > selectedDate).length,
    }
  }, [done, selectedDate])

  return (
    <div className="space-y-4 pb-24">
      <div>
        <h1 className="text-xl font-bold">{title}{onBehalfOf && <span className="text-base font-normal text-muted-foreground"> · {onBehalfOf}</span>}</h1>
        <p className="text-sm text-muted-foreground">Record what happened to each order: delivered and how it was paid, not delivered (CMS) and why, or postponed to which day.</p>
      </div>

      <div className="flex items-center justify-between glass-card rounded-xl px-2 py-2">
        <button type="button" onClick={() => idx < availableDates.length - 1 && go(availableDates[idx + 1])} disabled={idx >= availableDates.length - 1} className="p-2 rounded-lg disabled:opacity-30" aria-label="Earlier day"><ChevronLeft className="w-5 h-5" /></button>
        <div className="text-center">
          <p className="font-semibold">{fmtDay(selectedDate)}</p>
          <p className="text-[11px] text-muted-foreground">{open.length} to close · {done.length} closed</p>
        </div>
        <button type="button" onClick={() => idx > 0 && go(availableDates[idx - 1])} disabled={idx <= 0} className="p-2 rounded-lg disabled:opacity-30" aria-label="Later day"><ChevronRight className="w-5 h-5" /></button>
      </div>

      <div className="grid grid-cols-4 gap-2 text-center">
        <Stat label="Delivered" value={String(totals.delivered)} tone="text-emerald-500" />
        <Stat label="Cash" value={fmtRs(totals.cash)} tone="text-amber-500" />
        <Stat label="Juice" value={fmtRs(totals.juice)} tone="text-sky-500" />
        <Stat label="CMS / Post." value={`${totals.cms} / ${totals.postponed}`} tone="text-red-500" />
      </div>

      <div className="space-y-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Client, phone, product, region, AK code, amount, cms…" className="h-11 pl-8 text-sm" aria-label="Search orders" />
          {query && <button type="button" onClick={() => setQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground underline">clear</button>}
        </div>
        <div className="flex items-center gap-1.5 overflow-x-auto -mx-1 px-1" role="group" aria-label="Show only">
          {RESULT_FILTERS.map(([k, l]) => {
            const n = orders.filter((o) => (riderFilter === 'all' || o.rider_id === riderFilter) && (k === 'all' || resultKind(o, selectedDate) === k)).length
            if (k !== 'all' && n === 0) return null
            return (
              <button key={k} type="button" onClick={() => setResultFilter(k)} aria-pressed={resultFilter === k} className={cn('shrink-0 rounded-full border px-3 py-1.5 text-xs', resultFilter === k ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-muted/30 text-muted-foreground')}>
                {l} <span className="opacity-70 tabular-nums">{n}</span>
              </button>
            )
          })}
        </div>
        {(q || resultFilter !== 'all') && <p className="text-[11px] text-muted-foreground" role="status">{shown(open).length + shown(done).length} of {open.length + done.length} orders match</p>}
        <div className="flex items-center gap-2 overflow-x-auto -mx-1 px-1">
          <p className="text-xs text-muted-foreground shrink-0">Sort</p>
          <div className="inline-flex rounded-lg border border-border p-0.5 shrink-0" role="group" aria-label="Sort orders">
            {([['rte', 'Run order'], ['name', 'Name A–Z'], ['product', 'Product'], ['result', 'Result']] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => setSortMode(k)} aria-pressed={sortMode === k} className={cn('px-2.5 py-1 rounded-md text-xs whitespace-nowrap', sortMode === k ? 'bg-primary text-primary-foreground' : 'text-muted-foreground')}>{l}</button>
            ))}
          </div>
        </div>
      </div>

      {riders.length > 1 && (
        <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
          {[{ id: 'all', name: 'All riders' }, ...riders].map((r) => (
            <button key={r.id} type="button" onClick={() => setRiderFilter(r.id)} className={cn('shrink-0 px-3 py-1.5 rounded-full text-xs border', riderFilter === r.id ? 'bg-primary text-primary-foreground border-primary' : 'bg-muted/30 border-border')}>
              {r.name} <span className="opacity-70">{r.id === 'all' ? open.length : open.filter((o) => o.rider_id === r.id).length}</span>
            </button>
          ))}
        </div>
      )}

      <VanSaleForm riders={riders} products={products} localities={localities} roundDate={selectedDate} defaultRiderId={riderFilter !== 'all' ? riderFilter : undefined} />

      <section className="space-y-2" aria-label="Orders to close">
        {shown(open).length === 0 && <p className="text-sm text-muted-foreground text-center py-6">Nothing left to close for this day.</p>}
        {shown(open).map((o) => <OrderRow key={o.id} order={o} products={products} localities={localities} riderName={riderName(o.rider_id)} today={today} roundDate={selectedDate} onDone={() => router.refresh()} sameClient={stopCount.get(stopKey(o)) ?? 1} />)}
      </section>

      {officeChanged.length > 0 && (
        <div role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 text-xs space-y-1">
          <p className="font-semibold text-amber-500">Changed by the office after loading ({officeChanged.length})</p>
          <p className="text-[11px] text-muted-foreground">The client asked for another day or place while the order was on the van. The goods stay with the rider; nothing to deliver today for these.</p>
          <ul className="space-y-0.5">
            {officeChanged.map((o) => <li key={o.id}>{o.customer_name} · {o.list_product ?? o.products} — <span className="text-amber-500">{o.rescheduled_to ? `moved to ${fmtDay(o.rescheduled_to)}` : 'moved'}</span>{o.reschedule_reason ? <span className="text-muted-foreground"> · {o.reschedule_reason.replace(/\s*\(amendment.*\)$/, '').replace(/\s*\(agent amendment.*\)$/, '')}</span> : null}</li>)}
          </ul>
        </div>
      )}

      {done.length > 0 && (
        <section aria-labelledby="sheet-title" className="glass-card rounded-xl p-3 flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-2">
            <h2 id="sheet-title" className="text-sm font-semibold">Round sheet · {fmtDay(selectedDate)}</h2>
            <p className="text-[11px] text-muted-foreground">{done.length} closed · in {sortMode === 'rte' ? 'run order' : 'the chosen order'}</p>
          </div>
          <p className="text-[11px] text-muted-foreground">Every order of the round as on the printed list, with its result and the money. Tap Edit to correct one. If the store already counted the money, the change is logged as an adjustment and the new amount is counted again; goods already received back by the store can only be changed by the storekeeper.</p>
          {shown(done).length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">No closed order matches.</p>
          ) : (
            <ol className="flex flex-col divide-y divide-border">
              {shown(done).map((o) => {
                const kind = resultKind(o, selectedDate)
                const n = done.indexOf(o) + 1
                return editing === o.id ? (
                  <li key={o.id} className="py-2"><OrderRow order={o} products={products} localities={localities} riderName={riderName(o.rider_id)} today={today} roundDate={selectedDate} revising onDone={() => { setEditing(null); router.refresh() }} /></li>
                ) : (
                  <li key={o.id} className="flex items-start gap-2 py-2 text-xs">
                    <span className="w-6 shrink-0 pt-0.5 text-right tabular-nums text-muted-foreground">{n}</span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">{o.customer_name}</span>
                      <span className="truncate text-muted-foreground">{o.qty > 1 ? `${o.qty} × ` : ''}{o.list_product ?? o.products}</span>
                      <span className="truncate text-[11px] text-muted-foreground">{[o.locality, o.order_code, riders.length > 1 ? riderName(o.rider_id) : null].filter(Boolean).join(' · ')}</span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-0.5">
                      <span className={cn('font-semibold tabular-nums', kind === 'cash' ? 'text-amber-500' : kind === 'juice' || kind === 'bank' ? 'text-sky-500' : kind === 'cms' ? 'text-red-500' : 'text-muted-foreground')}>
                        {kind === 'cash' || kind === 'juice' || kind === 'bank' ? fmtRs(o.amount) : kind === 'cms' ? (o.status === 'nwd' ? 'NWD' : 'CMS') : kind === 'postponed' ? `→ ${fmtDay(o.rescheduled_to!)}` : 'Open'}
                      </span>
                      <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
                        {kind === 'cash' ? 'Cash' : kind === 'juice' ? 'Juice' : kind === 'bank' ? 'Bank' : kind === 'cms' ? 'Not delivered' : kind === 'postponed' ? `Postponed${readItemChange(o.delivery_notes, selectedDate) ? ' · item changed' : ''}` : ''}
                        <button type="button" onClick={() => setEditing(o.id)} className="underline" aria-label={`Edit ${o.customer_name}`}>Edit</button>
                      </span>
                    </span>
                  </li>
                )
              })}
            </ol>
          )}
          <RoundSheetTotals done={done} day={selectedDate} storeCount={storeCount} />
        </section>
      )}
    </div>
  )
}

/**
 * The bottom of the sheet: the cash the delivered orders say the rider holds (= what the store expects),
 * then what the store counted and the difference - the same number the shortage calendar shows.
 */
function RoundSheetTotals({ done, day, storeCount }: { done: Order[]; day: string; storeCount: RoundStoreCount | null }) {
  const sum = (k: ResultFilter) => done.filter((o) => resultKind(o, day) === k)
  const cash = sum('cash')
  const cashTotal = cash.reduce((s, o) => s + o.amount, 0)
  const juice = [...sum('juice'), ...sum('bank')]
  const Line = ({ label, value, tone, strong }: { label: string; value: string; tone?: string; strong?: boolean }) => (
    <div className={cn('flex justify-between gap-2', strong && 'font-semibold')}><span className="text-muted-foreground">{label}</span><span className={cn('tabular-nums', tone)}>{value}</span></div>
  )
  const diff = storeCount ? storeCount.counted - storeCount.expected : 0
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-border bg-background/40 px-3 py-2.5 text-xs">
      <Line label={`Cash from ${cash.length} delivered ${cash.length === 1 ? 'order' : 'orders'}`} value={fmtRs(cashTotal)} tone="text-amber-500" strong />
      {juice.length > 0 && <Line label={`Juice / bank (${juice.length}) - not in the cash bag`} value={fmtRs(juice.reduce((s, o) => s + o.amount, 0))} tone="text-sky-500" />}
      {storeCount ? (
        <>
          {storeCount.expected !== cashTotal && <Line label="Expected when the store counted" value={fmtRs(storeCount.expected)} />}
          <Line label="Counted by the store" value={fmtRs(storeCount.counted)} />
          <Line label={diff < 0 ? 'Short' : diff > 0 ? 'Over' : 'Matched'} value={diff === 0 ? fmtRs(0) : `${diff < 0 ? '-' : '+'}${fmtRs(Math.abs(diff))}`} tone={diff < 0 ? 'text-red-500' : diff > 0 ? 'text-sky-500' : 'text-emerald-500'} strong />
          {storeCount.expected !== cashTotal && <p className="text-[11px] text-amber-500">An order was changed after the count: the store counted against {fmtRs(storeCount.expected)}, the sheet now says {fmtRs(cashTotal)}.</p>}
        </>
      ) : (
        <p className="text-[11px] text-muted-foreground">The store has not counted this round&apos;s cash yet.</p>
      )}
    </div>
  )
}

function Stat({ label, value, tone }: { label: string; value: string; tone: string }) {
  return (
    <div className="glass-card rounded-xl p-2">
      <p className={cn('text-sm font-bold tabular-nums', tone)}>{value}</p>
      <p className="text-[10px] text-muted-foreground">{label}</p>
    </div>
  )
}

function OrderRow({ order: o, products, localities, riderName, today, roundDate, revising = false, onDone, sameClient = 1 }: { order: Order; products: Product[]; localities: string[]; riderName: string; today: string; roundDate: string; revising?: boolean; onDone: () => void; sameClient?: number }) {
  const currentKind: Mode | null = o.status === 'delivered' ? 'delivered' : o.status === 'cms' ? 'cms' : o.rescheduled_to && o.rescheduled_to > roundDate ? 'postpone' : null
  const [mode, setMode] = useState<Mode | null>(revising ? currentKind : null)
  const [qtyTaken, setQtyTaken] = useState<number>(o.qty)
  const catalogueItem = products.find((p) => p.name.trim().toLowerCase() === (o.products ?? '').trim().toLowerCase())
  const unitPrice = catalogueItem?.price && catalogueItem.price > 0 ? catalogueItem.price : o.qty > 0 ? o.amount / o.qty : o.amount
  const [payment, setPayment] = useState<'cash' | 'juice' | 'bank'>((o.payment_method === 'juice' || o.payment_method === 'bank') ? o.payment_method : 'cash')
  const [amount, setAmount] = useState(String(o.amount))
  const [note, setNote] = useState(revising ? withoutItemChange(o.delivery_notes) : '')
  // POSTPONE WITH ANOTHER ITEM: the client wants a different product, or more / fewer units, on the new day.
  // When a correction is opened on an order already changed this round, the form starts from that change and
  // "booked" is what was on the van.
  const priorChange = revising ? readItemChange(o.delivery_notes, roundDate) : null
  const booked = priorChange ? priorChange.was : { product: o.products ?? '', qty: o.qty, amount: o.amount }
  const [changeItem, setChangeItem] = useState(!!priorChange)
  const [itemQuery, setItemQuery] = useState(o.products ?? '')
  const [itemQty, setItemQty] = useState(String(o.qty))
  const [itemAmount, setItemAmount] = useState(String(o.amount))
  const sameAsBooked = itemQuery.trim().toLowerCase() === booked.product.trim().toLowerCase()
  const itemProduct = products.find((p) => p.name.toLowerCase() === itemQuery.trim().toLowerCase()) ?? null
  const itemMatches = itemQuery.trim().length >= 2 && !itemProduct && !sameAsBooked ? products.filter((p) => p.name.toLowerCase().includes(itemQuery.trim().toLowerCase())).slice(0, 8) : []
  const itemQtyNumber = Math.floor(Number(itemQty))
  const priceOfItem = (p: Product | null, qty: number) => (p ? cataloguePrice(p, qty) : booked.qty > 0 ? Math.round((booked.amount / booked.qty) * qty) : booked.amount)
  const pickItem = (p: Product) => { setItemQuery(p.name); setItemAmount(String(priceOfItem(p, itemQtyNumber >= 1 ? itemQtyNumber : 1))) }
  const itemDiffers = changeItem && (!sameAsBooked || itemQtyNumber !== booked.qty || Number(itemAmount) !== booked.amount)
  const itemStockMoves = changeItem && (!sameAsBooked || itemQtyNumber !== booked.qty)
  const [date, setDate] = useState(revising && o.rescheduled_to && o.rescheduled_to > roundDate ? o.rescheduled_to : addDays(roundDate >= today ? roundDate : today, 1))
  const [error, setError] = useState('')
  const [pending, start] = useTransition()
  const changedAmount = mode === 'delivered' && Number(amount) !== o.amount
  // "Client took another product": picker over the catalogue, price pre-filled from it.
  const [newRegion, setNewRegion] = useState('')
  const regionMatches = newRegion.trim().length >= 2 && !localities.some((l) => l.toLowerCase() === newRegion.trim().toLowerCase()) ? localities.filter((l) => l.toLowerCase().includes(newRegion.trim().toLowerCase())).slice(0, 8) : []
  const [swapQuery, setSwapQuery] = useState('')
  const [swapQty, setSwapQty] = useState('1')
  const swapProduct = products.find((p) => p.name.toLowerCase() === swapQuery.trim().toLowerCase()) ?? null
  const swapMatches = swapQuery.trim().length >= 2 && !swapProduct ? products.filter((p) => p.name.toLowerCase().includes(swapQuery.trim().toLowerCase())).slice(0, 8) : []
  const pickSwap = (p: Product) => { setSwapQuery(p.name); setAmount(String(p.price * (Number(swapQty) || 1))) }
  // "Client added a product at the door": extra lines sold from the van, each becomes its own delivered order.
  const [extras, setExtras] = useState<{ product: Product; qty: number; amount: number }[]>([])
  const [extraQuery, setExtraQuery] = useState('')
  const extraMatches = extraQuery.trim().length >= 2 ? products.filter((p) => p.name.toLowerCase().includes(extraQuery.trim().toLowerCase())).slice(0, 8) : []
  const addExtra = (p: Product) => { setExtras((xs) => [...xs, { product: p, qty: 1, amount: p.price }]); setExtraQuery('') }

  const save = () =>
    start(async () => {
      setError('')
      if (mode === 'swapped' && !swapProduct) { setError('Pick the product the client took'); return }
      if (mode === 'postpone' && changeItem) {
        if (!itemProduct && !sameAsBooked) { setError('Pick the new product from the list'); return }
        if (!Number.isInteger(itemQtyNumber) || itemQtyNumber < 1) { setError('Give the quantity the client wants'); return }
        if (!Number.isFinite(Number(itemAmount)) || itemAmount.trim() === '' || Number(itemAmount) < 0) { setError('Give the amount for the new item'); return }
      }
      const outcome =
        mode === 'delivered' && qtyTaken > o.qty && catalogueItem ? { kind: 'swapped' as const, productId: catalogueItem.id, qty: qtyTaken, payment, amount: Number(amount), note }
        : mode === 'delivered' ? { kind: 'delivered' as const, payment, amount: Number(amount), note, qtyTaken: qtyTaken < o.qty ? qtyTaken : undefined, extras: extras.map((x) => ({ productId: x.product.id, qty: x.qty, amount: x.amount })) }
        : mode === 'swapped' ? { kind: 'swapped' as const, productId: swapProduct!.id, qty: Number(swapQty) || 1, payment, amount: Number(amount), note }
        : mode === 'cms' ? { kind: 'cms' as const, note }
        : mode === 'no_stock' ? { kind: 'no_stock' as const, date, note }
        : { kind: 'postpone' as const, date, note, locality: newRegion.trim() || undefined, item: itemDiffers ? { productId: sameAsBooked ? undefined : itemProduct!.id, qty: itemQtyNumber, amount: Number(itemAmount) } : undefined }
      const r = await recordRoundOutcome(o.id, outcome, roundDate)
      if ('error' in r && r.error) { setError(r.error); return }
      // After the 23:30 cut-off tomorrow is closed: the server moved the date to the first open day.
      if ('liftedTo' in r && r.liftedTo) alert(`After the cut-off, tomorrow is closed - ${o.customer_name} is postponed to ${r.liftedTo}.`)
      onDone()
    })

  return (
    <div className="glass-card rounded-xl p-3 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-sm truncate">{o.rte && <span className="mr-1.5 rounded bg-muted px-1 py-0.5 text-[10px] font-mono text-muted-foreground">{o.rte}</span>}{o.customer_name}{sameClient > 1 && <span className="ml-1 rounded bg-sky-500/15 px-1 py-0.5 text-[10px] font-medium text-sky-500">same client · {sameClient} items</span>} <span className="text-muted-foreground font-normal">· {o.locality}</span></p>
          <DeliveryAddress order={o} />
          <p className="text-xs text-muted-foreground truncate">{o.qty > 1 ? `${o.qty} × ` : ''}{o.list_product ?? o.products} · {fmtRs(o.amount)}{o.sales_type && o.sales_type !== 'sale' ? ` · ${o.sales_type.replace('_', '-')}` : ''}</p>
          {o.notes && <p className="text-[11px] text-muted-foreground/80 truncate">{o.notes}</p>}
        </div>
        <div className="text-right shrink-0">
          <p className="text-[10px] text-muted-foreground">{riderName}</p>
          <p className="text-[10px] text-muted-foreground">{o.order_code}</p>
        </div>
      </div>

      <div className="grid grid-cols-5 gap-1">
        <ModeButton active={mode === 'delivered'} onClick={() => setMode(mode === 'delivered' ? null : 'delivered')} icon={<CheckCircle2 className="w-4 h-4" />} label="Delivered" tone="emerald" />
        <ModeButton active={mode === 'swapped'} onClick={() => setMode(mode === 'swapped' ? null : 'swapped')} icon={<Repeat className="w-4 h-4" />} label="Other item" tone="sky" />
        <ModeButton active={mode === 'cms'} onClick={() => setMode(mode === 'cms' ? null : 'cms')} icon={<PackageX className="w-4 h-4" />} label="CMS" tone="red" />
        <ModeButton active={mode === 'postpone'} onClick={() => setMode(mode === 'postpone' ? null : 'postpone')} icon={<CalendarClock className="w-4 h-4" />} label="Postpone" tone="amber" />
        <ModeButton active={mode === 'no_stock'} onClick={() => setMode(mode === 'no_stock' ? null : 'no_stock')} icon={<PackageOpen className="w-4 h-4" />} label="No stock" tone="zinc" />
      </div>

      {mode === 'swapped' && (
        <div className="space-y-2">
          <p className="text-[11px] text-muted-foreground">Client took a different product. The booked {o.qty > 1 ? `${o.qty} × ` : ''}{o.products} goes back to stock.</p>
          <Input placeholder="Search the product taken…" value={swapQuery} onChange={(e) => setSwapQuery(e.target.value)} className="h-8 text-sm" aria-label="Product taken" />
          {swapMatches.length > 0 && (
            <ul className="rounded-lg border border-border bg-muted/30 divide-y divide-border/40 text-sm" aria-label="Matching products">
              {swapMatches.map((p) => <li key={p.id}><button type="button" onClick={() => pickSwap(p)} className="w-full text-left px-3 py-1.5 hover:bg-muted flex justify-between gap-2"><span className="truncate">{p.name}</span><span className="text-muted-foreground shrink-0">{p.price ? fmtRs(p.price) : '—'}</span></button></li>)}
            </ul>
          )}
          {swapProduct && <p className="text-[11px] text-sky-500">Taken: {swapProduct.name} · catalogue {fmtRs(swapProduct.price)}</p>}
          <div className="flex items-center gap-2">
            <label className="text-xs text-muted-foreground shrink-0" htmlFor={`sq-${o.id}`}>Qty</label>
            <Input id={`sq-${o.id}`} inputMode="numeric" value={swapQty} onChange={(e) => { setSwapQty(e.target.value); if (swapProduct) setAmount(String(swapProduct.price * (Number(e.target.value) || 1))) }} className="h-8 text-sm w-16" />
            <label className="text-xs text-muted-foreground shrink-0" htmlFor={`sa-${o.id}`}>Amount taken</label>
            <Input id={`sa-${o.id}`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="h-8 text-sm" />
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {([['cash', 'Cash', Banknote], ['juice', 'Juice', Smartphone], ['bank', 'Bank', Landmark]] as const).map(([k, l, Icon]) => (
              <button key={k} type="button" onClick={() => setPayment(k)} className={cn('flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-xs', payment === k ? 'bg-primary text-primary-foreground border-primary' : 'border-border')}><Icon className="w-3.5 h-3.5" />{l}</button>
            ))}
          </div>
          <Input placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} className="h-8 text-sm" />
        </div>
      )}

      {mode === 'delivered' && (
        <div className="space-y-2">
          <div className="grid grid-cols-3 gap-1.5">
            {([['cash', 'Cash', Banknote], ['juice', 'Juice', Smartphone], ['bank', 'Bank', Landmark]] as const).map(([k, l, Icon]) => (
              <button key={k} type="button" onClick={() => setPayment(k)} className={cn('flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-xs', payment === k ? 'bg-primary text-primary-foreground border-primary' : 'border-border')}><Icon className="w-3.5 h-3.5" />{l}</button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs text-muted-foreground shrink-0" htmlFor={`amt-${o.id}`}>Amount taken</label>
            <Input id={`amt-${o.id}`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="h-8 text-sm" />
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <label className="text-xs text-muted-foreground shrink-0" htmlFor={`qt-${o.id}`}>Units taken</label>
            <select id={`qt-${o.id}`} value={qtyTaken} onChange={(e) => { const k = Number(e.target.value); setQtyTaken(k); setAmount(String(Math.round(unitPrice * k))) }} className="h-8 rounded-md border border-border bg-background px-2 text-sm">
              {Array.from({ length: o.qty + 2 }, (_, i) => i + 1).map((k) => <option key={k} value={k}>{k}{k === o.qty ? ' (booked)' : ''}</option>)}
            </select>
            <span className="text-[11px] text-muted-foreground">Rs {Math.round(unitPrice).toLocaleString()} each</span>
            {qtyTaken < o.qty && <span className="text-[11px] text-amber-500">{o.qty - qtyTaken} stay on the van</span>}
            {qtyTaken > o.qty && <span className="text-[11px] text-sky-500">{qtyTaken - o.qty} more from the van</span>}
          </div>
          {changedAmount && (
            <p className="text-[11px] text-amber-500 flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" /> Different from the booked {fmtRs(o.amount)} — this change is recorded for the admin.</p>
          )}
          <Input placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} className="h-8 text-sm" />

          {/* Client added a product at the door - sold from the van, paid the same way */}
          <div className="rounded-lg border border-dashed border-border p-2 space-y-1.5">
            <p className="text-[11px] text-muted-foreground flex items-center gap-1"><Plus className="w-3 h-3" aria-hidden="true" />Client added a product at the door? Search it and it becomes its own delivered order for this client.</p>
            {extras.map((x, i) => (
              <div key={`${x.product.id}-${i}`} className="flex items-center gap-2 text-xs">
                <span className="flex-1 truncate font-medium">{x.product.name}</span>
                <label className="sr-only" htmlFor={`xq-${o.id}-${i}`}>Quantity</label>
                <Input id={`xq-${o.id}-${i}`} inputMode="numeric" value={String(x.qty)} onChange={(e) => setExtras((xs) => xs.map((y, j) => (j === i ? { ...y, qty: Math.max(1, Number(e.target.value) || 1), amount: y.product.price * Math.max(1, Number(e.target.value) || 1) } : y)))} className="h-7 w-12 text-xs" />
                <label className="sr-only" htmlFor={`xa-${o.id}-${i}`}>Amount</label>
                <Input id={`xa-${o.id}-${i}`} inputMode="decimal" value={String(x.amount)} onChange={(e) => setExtras((xs) => xs.map((y, j) => (j === i ? { ...y, amount: Number(e.target.value) || 0 } : y)))} className="h-7 w-20 text-xs" />
                <button type="button" onClick={() => setExtras((xs) => xs.filter((_, j) => j !== i))} className="text-muted-foreground" aria-label="Remove extra item"><X className="w-3.5 h-3.5" /></button>
              </div>
            ))}
            <Input placeholder="+ Add extra product…" value={extraQuery} onChange={(e) => setExtraQuery(e.target.value)} className="h-8 text-sm" aria-label="Extra product" />
            {extraMatches.length > 0 && (
              <ul className="rounded-lg border border-border bg-muted/30 divide-y divide-border/40 text-sm" aria-label="Matching products">
                {extraMatches.map((p) => <li key={p.id}><button type="button" onClick={() => addExtra(p)} className="w-full text-left px-3 py-1.5 hover:bg-muted flex justify-between gap-2"><span className="truncate">{p.name}</span><span className="text-muted-foreground shrink-0">{p.price ? fmtRs(p.price) : '—'}</span></button></li>)}
              </ul>
            )}
            {extras.length > 0 && <p className="text-[11px] text-sky-500">Total taken incl. extras: {fmtRs(Number(amount) + extras.reduce((s, x) => s + x.amount, 0))} ({payment})</p>}
          </div>
        </div>
      )}
      {mode === 'cms' && <Input placeholder="Reason: no answer / cancelled / wrong address…" value={note} onChange={(e) => setNote(e.target.value)} className="h-8 text-sm" />}
      {mode === 'no_stock' && (
        <div className="space-y-2">
          <p className="text-[11px] text-muted-foreground">The store had nothing to load for this order: it is not a return and not on the van. It rolls to the day below for the store to issue.</p>
          <div className="flex items-center gap-2">
            <Input type="date" value={date} min={addDays(today, 0)} onChange={(e) => setDate(e.target.value)} className="h-8 text-sm" />
            <Input placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} className="h-8 text-sm" />
          </div>
        </div>
      )}
      {mode === 'postpone' && (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Input type="date" value={date} min={addDays(today, 0)} onChange={(e) => setDate(e.target.value)} className="h-8 text-sm" />
            <Input placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} className="h-8 text-sm" />
          </div>
          <Input placeholder={`New region (optional) - now ${o.locality ?? '—'}`} value={newRegion} onChange={(e) => setNewRegion(e.target.value)} className="h-8 text-sm" aria-label="New region" />
          {regionMatches.length > 0 && (
            <ul className="rounded-lg border border-border bg-muted/30 divide-y divide-border/40 text-sm" aria-label="Matching regions">
              {regionMatches.map((l) => <li key={l}><button type="button" onClick={() => setNewRegion(l)} className="w-full text-left px-3 py-1.5 hover:bg-muted">{l}</button></li>)}
            </ul>
          )}
          {newRegion.trim() && localities.some((l) => l.toLowerCase() === newRegion.trim().toLowerCase()) && newRegion.trim().toLowerCase() !== (o.locality ?? '').toLowerCase() && (
            <p className="text-[11px] text-amber-500 flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" /> Region changes to {newRegion.trim()}: the order goes back to the storekeeper to assign on the right route; the goods stay on this van to hand back.</p>
          )}

          {/* Client wants another item (or another quantity) on the new day */}
          {!changeItem ? (
            <button type="button" onClick={() => setChangeItem(true)} className="flex min-h-10 w-full items-center gap-1.5 rounded-lg border border-dashed border-border px-2 py-2 text-left text-xs text-muted-foreground">
              <Repeat className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Client wants another item or quantity on that day? <span className="font-medium text-foreground underline">Change item</span></span>
            </button>
          ) : (
            <fieldset className="space-y-2 rounded-lg border border-sky-500/40 bg-sky-500/5 p-2">
              <legend className="px-1 text-[11px] font-medium text-sky-500">Item for {fmtDay(date)}</legend>
              <div className="flex items-start justify-between gap-2">
                <p className="text-[11px] text-muted-foreground">Booked: <span className="text-foreground">{booked.qty} × {booked.product}</span> · {fmtRs(booked.amount)}</p>
                <button type="button" onClick={() => { setChangeItem(false); setItemQuery(booked.product); setItemQty(String(booked.qty)); setItemAmount(String(booked.amount)) }} className="shrink-0 text-[11px] text-muted-foreground underline">Keep the booked item</button>
              </div>
              <label className="sr-only" htmlFor={`ip-${o.id}`}>Product the client wants</label>
              <Input id={`ip-${o.id}`} placeholder="Search the product the client wants…" value={itemQuery} onChange={(e) => setItemQuery(e.target.value)} className="h-9 text-sm" />
              {itemMatches.length > 0 && (
                <ul className="divide-y divide-border/40 rounded-lg border border-border bg-muted/30 text-sm" aria-label="Matching products">
                  {itemMatches.map((p) => <li key={p.id}><button type="button" onClick={() => pickItem(p)} className="flex min-h-10 w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-muted"><span className="truncate">{p.name}</span><span className="shrink-0 text-muted-foreground">{cataloguePrice(p, 1) ? fmtRs(cataloguePrice(p, 1)) : '—'}</span></button></li>)}
                </ul>
              )}
              <div className="flex items-center gap-2">
                <label className="shrink-0 text-xs text-muted-foreground" htmlFor={`iq-${o.id}`}>Qty</label>
                <Input id={`iq-${o.id}`} inputMode="numeric" value={itemQty} onChange={(e) => { setItemQty(e.target.value); const k = Math.floor(Number(e.target.value)); if (k >= 1 && (itemProduct || sameAsBooked)) setItemAmount(String(priceOfItem(itemProduct, k))) }} className="h-9 w-16 text-sm" />
                <label className="shrink-0 text-xs text-muted-foreground" htmlFor={`ia-${o.id}`}>Amount to collect</label>
                <Input id={`ia-${o.id}`} inputMode="decimal" value={itemAmount} onChange={(e) => setItemAmount(e.target.value)} className="h-9 text-sm" />
              </div>
              {!itemDiffers && <p className="text-[11px] text-muted-foreground">Same as booked - nothing changes. Pick another product or change the quantity.</p>}
              {itemStockMoves && (itemProduct || sameAsBooked) && itemQtyNumber >= 1 && (
                <p className="flex items-start gap-1 text-[11px] text-amber-500"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span>The {booked.qty} × {booked.product} booked {booked.qty > 1 ? 'go' : 'goes'} back to the store with the returns. The store issues {itemQtyNumber} × {sameAsBooked ? booked.product : itemProduct!.name} for {fmtDay(date)}.</span></p>
              )}
              {itemDiffers && !itemStockMoves && <p className="text-[11px] text-amber-500">Same item, new amount {fmtRs(Number(itemAmount) || 0)} instead of {fmtRs(booked.amount)} - this change is recorded for the admin.</p>}
            </fieldset>
          )}
        </div>
      )}

      {mode && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] text-destructive">{error}</p>
          <div className="flex items-center gap-2">
            {revising && <Button type="button" size="sm" variant="ghost" onClick={onDone} disabled={pending} className="h-8">Cancel</Button>}
            <Button type="button" size="sm" onClick={save} disabled={pending} className="h-8">{pending ? 'Saving…' : revising ? 'Save correction' : 'Save'}</Button>
          </div>
        </div>
      )}
    </div>
  )
}

function ModeButton({ active, onClick, icon, label, tone }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string; tone: 'emerald' | 'red' | 'amber' | 'sky' | 'zinc' }) {
  const tones = { emerald: 'text-emerald-500 border-emerald-500/40 data-[active=true]:bg-emerald-500 data-[active=true]:text-white', red: 'text-red-500 border-red-500/40 data-[active=true]:bg-red-500 data-[active=true]:text-white', amber: 'text-amber-500 border-amber-500/40 data-[active=true]:bg-amber-500 data-[active=true]:text-white', sky: 'text-sky-500 border-sky-500/40 data-[active=true]:bg-sky-500 data-[active=true]:text-white', zinc: 'text-zinc-400 border-zinc-500/40 data-[active=true]:bg-zinc-500 data-[active=true]:text-white' }
  return (
    <button type="button" data-active={active} onClick={onClick} className={cn('flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-xs font-medium', tones[tone])}>
      {icon}{label}
    </button>
  )
}
