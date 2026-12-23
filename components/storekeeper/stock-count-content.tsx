'use client'

// Physical Stock Count - warehouse stocktake for the StoreKeeper module.
//
// Search-and-add flow: the agent finds a product, types what is physically on
// the shelf, and the line is saved immediately so a dropped connection or a
// locked phone never loses a counted shelf. Nothing touches real stock until an
// admin approves the submitted session.
import { useState, useMemo, useTransition, useRef, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { CountContext, CountGuide } from './count-guide'
import { shelfTotal, type CountReferences } from '@/lib/stock/count-reference'
import {
  ClipboardList,
  Search,
  X,
  Loader2,
  Check,
  Send,
  Trash2,
  AlertTriangle,
  Camera,
  TrendingUp,
  TrendingDown,
  Sparkles,
  MapPin,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { ImageLightbox } from '@/components/ui/image-lightbox'
import { PhotoCountSheet } from '@/components/storekeeper/photo-count-sheet'
import {
  getOrCreateDraftCount,
  saveCountItem,
  removeCountItem,
  submitCount,
  setProductShelf,
} from '@/lib/stock-count-actions'

interface CountProduct {
  id: string
  name: string
  category: string | null
  quantity: number | null
  image_url: string | null
  last_counted_at: string | null
  has_variants: boolean
  is_b1g1: boolean | null
  setSize: number
  // Shelf label like "E1"; `zone` is its derived letter prefix ("E").
  shelf_code: string | null
  zone: string | null
}

interface CountItem {
  id: string
  product_id: string
  counted_qty: number
  system_qty: number
  is_baseline: boolean
  variance: number
  notes: string | null
}

interface RecentCount {
  id: string
  count_date: string
  status: string
  submitted_at: string | null
  reviewed_at: string | null
  review_notes: string | null
}

/**
 * A product has three distinct states, and collapsing them misleads the agent:
 *
 *  1. Formally counted before  -> last_counted_at set; the book figure is trusted.
 *  2. Has stock but uncounted  -> quantity > 0, last_counted_at null. Stock predates
 *     this module, so the number is real book stock worth reconciling against, NOT
 *     something to ignore.
 *  3. No stock on record       -> quantity 0/null and never counted; a true baseline.
 *
 * Only case 3 is a genuine "never counted" opening figure.
 */
function countLabel(p: CountProduct): string {
  if (p.last_counted_at) return `System: ${p.quantity || 0}`
  if (p.quantity) return `Book: ${p.quantity} · not yet verified`
  return 'No stock on record'
}

function activeDetailLabel(p: CountProduct): string {
  if (p.last_counted_at) return `System stock: ${p.quantity || 0}`
  if (p.quantity) return `Book stock: ${p.quantity} — never physically verified`
  return 'No stock on record - this sets the opening figure'
}

const STATUS_STYLES: Record<string, string> = {
  submitted: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  approved: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  rejected: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
}

export function StockCountContent({
  products,
  draft,
  draftItems,
  recentCounts,
  references,
}: {
  products: CountProduct[]
  draft: { id: string; count_date: string; notes: string | null } | null
  draftItems: CountItem[]
  recentCounts: RecentCount[]
  references: CountReferences
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()

  const [countId, setCountId] = useState<string | null>(draft?.id ?? null)
  const [items, setItems] = useState<CountItem[]>(draftItems)
  const [search, setSearch] = useState('')
  const [activeProduct, setActiveProduct] = useState<CountProduct | null>(null)
  const [qtyInput, setQtyInput] = useState('')
  const [adding, setAdding] = useState(false)
  // Freeze what the counter opened. A refresh during editing must never
  // silently adopt a different line or a new total as the basis for this edit.
  const [existingLine, setExistingLine] = useState<CountItem | undefined>()
  const totalInput = shelfTotal(qtyInput, adding && existingLine ? existingLine.counted_qty : undefined)
  // Refreshes after a photo match also change the priority list and draft totals.
  useEffect(() => {
    if (draft?.id && draft.id === countId) setItems(draftItems)
  }, [draft?.id, draftItems, countId])
  // Shelf the agent is standing at. Prefilled from the product, and remembered
  // between products so counting a whole shelf does not mean retyping "E1" every
  // time - that retyping is exactly what leads to the field being left blank.
  const [shelfInput, setShelfInput] = useState('')
  const [lastShelf, setLastShelf] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [savingId, setSavingId] = useState<string | null>(null)
  const [showSubmit, setShowSubmit] = useState(false)
  const [submitNotes, setSubmitNotes] = useState('')
  const [showPhoto, setShowPhoto] = useState(false)

  const qtyRef = useRef<HTMLInputElement>(null)

  const countedIds = useMemo(() => new Set(items.map((i) => i.product_id)), [items])
  const productById = useMemo(() => {
    const m = new Map<string, CountProduct>()
    for (const p of products) m.set(p.id, p)
    return m
  }, [products])

  // Only search once the agent has typed something: rendering all ~488
  // products would bury the input on a phone.
  const results = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return []
    return products
      .filter((p) => p.name.toLowerCase().includes(q) || (p.category || '').toLowerCase().includes(q))
      .slice(0, 25)
  }, [products, search])

  useEffect(() => {
    if (activeProduct) qtyRef.current?.focus()
  }, [activeProduct])

  const totals = useMemo(() => {
    let counted = 0
    let baseline = 0
    let over = 0
    let short = 0
    for (const i of items) {
      counted += i.counted_qty
      if (i.is_baseline) baseline++
      else if (i.variance > 0) over++
      else if (i.variance < 0) short++
    }
    return { counted, baseline, over, short }
  }, [items])

  function openProduct(p: CountProduct) {
    if (savingId) return
    const existing = items.find((i) => i.product_id === p.id)
    setExistingLine(existing)
    setAdding(false)
    setActiveProduct(p)
    setQtyInput(existing ? String(existing.counted_qty) : '')
    // The product's own shelf wins; otherwise carry over the last one entered,
    // since an agent works through one shelf at a time.
    setShelfInput(p.shelf_code || lastShelf)
    setError(null)
  }

  /**
   * The photo flow saves as soon as the quantity is entered, so the count
   * session has to exist before the camera opens - unlike the typed flow, there
   * is no later point at which failing to create one could be reported.
   */
  async function handleOpenPhoto() {
    setError(null)
    if (countId) {
      setShowPhoto(true)
      return
    }
    const res = await getOrCreateDraftCount()
    if (!res.ok) {
      setError(res.error)
      return
    }
    setCountId(res.data!.id)
    setShowPhoto(true)
  }

  async function handleSave() {
    if (!activeProduct || savingId) return
    const qty = totalInput
    if (qty === null || (adding && (!existingLine || Number(qtyInput) <= 0))) {
      setError(adding ? 'Check the extra shelf quantity and draft total.' : 'Enter a whole number from 0 to 1,000,000.')
      return
    }

    setError(null)
    setSavingId(activeProduct.id)

    // Create the session lazily on first save so merely opening the page does
    // not leave empty draft sessions behind.
    let id = countId
    if (!id) {
      const res = await getOrCreateDraftCount()
      if (!res.ok) {
        setError(res.error)
        setSavingId(null)
        return
      }
      id = res.data!.id
      setCountId(id)
    }

    const previous = existingLine ? { id: existingLine.id, countedQty: existingLine.counted_qty } : undefined
    const res = await saveCountItem({
      countId: id,
      productId: activeProduct.id,
      countedQty: qty,
      addTo: adding ? previous : undefined,
      replace: adding ? undefined : previous,
    })

    if (!res.ok) {
      setError(res.error)
      setSavingId(null)
      startTransition(() => router.refresh())
      return
    }

    // Persist the shelf only when it actually changed. Deliberately after the
    // count has been saved and NOT allowed to fail the whole action: the counted
    // quantity is the valuable data, a shelf label is metadata.
    const shelfTrimmed = shelfInput.trim().replace(/\s+/g, '').toUpperCase()
    const shelfChanged = shelfTrimmed !== (activeProduct.shelf_code || '')
    if (shelfChanged && !adding) {
      const shelfRes = await setProductShelf(activeProduct.id, shelfTrimmed || null)
      if (shelfRes.ok) {
        // `products` is a server-provided prop, so the refreshed shelf arrives
        // via the router.refresh() at the end of this function.
        setLastShelf(shelfRes.data?.shelf_code || '')
      } else {
        // Surfaced, not swallowed - but the count still stands.
        setError(shelfRes.error)
      }
    } else if (shelfTrimmed && !adding) {
      setLastShelf(shelfTrimmed)
    }

    const saved = res.data!
    setItems(prev => [saved, ...prev.filter(i => i.product_id !== saved.product_id)])

    setSavingId(null)
    setActiveProduct(null)
    setQtyInput('')
    setSearch('')
    startTransition(() => router.refresh())
  }

  async function handleRemove(item: CountItem) {
    setSavingId(item.product_id)
    const res = await removeCountItem(item.id)
    setSavingId(null)
    if (!res.ok) {
      setError(res.error)
      return
    }
    setItems((prev) => prev.filter((i) => i.id !== item.id))
    startTransition(() => router.refresh())
  }

  async function handleSubmit() {
    if (!countId) return
    setError(null)
    const res = await submitCount(countId, submitNotes || undefined)
    if (!res.ok) {
      setError(res.error)
      return
    }
    // Clear local session state; the server has moved it out of draft.
    setItems([])
    setCountId(null)
    setShowSubmit(false)
    setSubmitNotes('')
    startTransition(() => router.refresh())
  }

  return (
    /* pb-44 clears BOTH the app's bottom tab bar (bottom-0, h-16) and the fixed
       submit bar stacked above it (bottom-16), so the last counted row stays
       readable instead of hiding behind them. */
    <div className="flex flex-col gap-4 pb-44">
      <header className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/15">
            <ClipboardList className="h-4.5 w-4.5 text-primary" />
          </div>
          <div>
            <h1 className="text-base font-semibold leading-tight text-foreground">Physical Count</h1>
            <p className="text-xs text-muted-foreground">{draft ? 'Draft started '+draft.count_date : 'Warehouse stocktake'}</p>
          </div>
        </div>
        {items.length > 0 && (
          <div className="text-right">
            <p className="text-lg font-semibold leading-none text-foreground">{items.length}</p>
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground">counted</p>
          </div>
        )}
      </header>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <p className="text-xs text-rose-300">{error}</p>
        </div>
      )}

      {/* Two ways in: search by name, or photograph the item. The photo route
          exists for the common case where the agent is holding something whose
          catalogue name they do not know. */}
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search product to count..."
            className="w-full rounded-xl border border-border bg-card py-3 pl-9 pr-9 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:outline-none"
          />
          {search && (
            <button
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <button
          onClick={handleOpenPhoto}
          disabled={isPending}
          className="flex shrink-0 items-center gap-2 rounded-xl border border-primary/40 bg-primary/10 px-4 text-sm font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
        >
          <Camera className="h-4 w-4" />
          <span className="hidden sm:inline">Photo</span>
        </button>
      </div>

      {results.length > 0 && (
        <ul className="flex flex-col gap-1.5 rounded-xl border border-border bg-card p-1.5">
          {results.map((p) => {
            const already = countedIds.has(p.id)
            return (
              <li
                key={p.id}
                className="flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-muted/50"
              >
                {/*
                  The thumbnail is its own button so it can zoom, which means it
                  cannot live inside the row button - nested buttons are invalid
                  HTML and the inner one stops being reachable.
                */}
                <ImageLightbox
                  src={p.image_url}
                  alt={p.name}
                  caption={p.shelf_code ? `${p.name} · shelf ${p.shelf_code}` : p.name}
                  className="h-10 w-10"
                />
                <button
                  onClick={() => openProduct(p)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">{p.name}</p>
                    <p className="text-[11px] text-muted-foreground">
                                {countLabel(p)}
                                {p.category ? ` · ${p.category}` : ''}
                    </p>
                  </div>
                  {already ? (
                    <span className="flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-1 text-[10px] font-medium text-emerald-400">
                      <Check className="h-3 w-3" /> Counted
                    </span>
                  ) : (
                    <span className="text-[11px] text-muted-foreground">Tap to count</span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {search.trim() && results.length === 0 && (
        <p className="py-6 text-center text-xs text-muted-foreground">
          No product matches &ldquo;{search.trim()}&rdquo;
        </p>
      )}

      {!search.trim() && <CountGuide refs={references} products={products} counted={countedIds} onPick={openProduct} />}

      {/* Counted lines */}
      {items.length > 0 ? (
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              This session
            </h2>
            <p className="text-[11px] text-muted-foreground">{totals.counted.toLocaleString()} units</p>
          </div>

          {/* Variance rollup, so the agent sees anomalies before submitting. */}
          {(totals.over > 0 || totals.short > 0 || totals.baseline > 0) && (
            <div className="flex flex-wrap gap-1.5">
              {totals.baseline > 0 && (
                <span className="flex items-center gap-1 rounded-md border border-sky-500/25 bg-sky-500/10 px-2 py-1 text-[10px] font-medium text-sky-400">
                    <Sparkles className="h-3 w-3" /> {totals.baseline} opening
                </span>
              )}
              {totals.over > 0 && (
                <span className="flex items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-1 text-[10px] font-medium text-emerald-400">
                  <TrendingUp className="h-3 w-3" /> {totals.over} over
                </span>
              )}
              {totals.short > 0 && (
                <span className="flex items-center gap-1 rounded-md border border-rose-500/25 bg-rose-500/10 px-2 py-1 text-[10px] font-medium text-rose-400">
                  <TrendingDown className="h-3 w-3" /> {totals.short} short
                </span>
              )}
            </div>
          )}

          <ul className="flex flex-col gap-1.5">
            {items.map((item) => {
              const p = productById.get(item.product_id)
              const busy = savingId === item.product_id
              return (
                <li
                  key={item.product_id}
                  className="flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5"
                >
                  <button
                    onClick={() => p && openProduct(p)}
                    className="min-w-0 flex-1 text-left"
                    disabled={!p}
                  >
                    <p className="truncate text-sm font-medium text-foreground">
                      {p?.name || 'Unknown product'}
                    </p>
                    <div className="mt-0.5 flex items-center gap-1.5">
                      {item.is_baseline ? (
                          // No variance shown: there was no book stock at all, so
                          // this count establishes the opening figure.
                          <span className="text-[10px] font-medium text-sky-400">Opening count</span>
                      ) : item.variance === 0 ? (
                        <span className="text-[10px] text-muted-foreground">
                          Matches system ({item.system_qty})
                        </span>
                      ) : (
                        <span
                          className={cn(
                            'text-[10px] font-medium',
                            item.variance > 0 ? 'text-emerald-400' : 'text-rose-400',
                          )}
                        >
                          {item.variance > 0 ? '+' : ''}
                          {item.variance} vs system {item.system_qty}
                        </span>
                      )}
                    </div>
                  </button>
                  <span className="shrink-0 text-base font-semibold text-foreground">
                    {item.counted_qty.toLocaleString()}
                  </span>
                  <button
                    onClick={() => handleRemove(item)}
                    disabled={busy}
                    aria-label={`Remove ${p?.name || 'line'}`}
                    className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-rose-500/10 hover:text-rose-400 disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      ) : (
        !search.trim() && (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border py-10">
            <ClipboardList className="h-7 w-7 text-muted-foreground/50" />
            <p className="text-sm font-medium text-foreground">No products counted yet</p>
            <p className="max-w-[15rem] text-center text-xs text-muted-foreground">
              Search for a product above and enter the quantity you physically counted.
            </p>
          </div>
        )
      )}

      {/* Recent submissions, with the admin's decision. */}
      {recentCounts.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Recent</h2>
          <ul className="flex flex-col gap-1.5">
            {recentCounts.map((c) => (
              <li
                key={c.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-3 py-2.5"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    {new Date(c.count_date).toLocaleDateString('en-GB', {
                      day: '2-digit',
                      month: 'short',
                      year: '2-digit',
                    })}
                  </p>
                  {c.review_notes && (
                    <p className="truncate text-[11px] text-muted-foreground">{c.review_notes}</p>
                  )}
                </div>
                <span
                  className={cn(
                    'shrink-0 rounded-md border px-2 py-1 text-[10px] font-medium capitalize',
                    STATUS_STYLES[c.status] || 'bg-muted text-muted-foreground border-border',
                  )}
                >
                  {c.status}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Submit bar sits above the app's bottom tab bar. */}
      {items.length > 0 && !activeProduct && (
        <div className="fixed inset-x-0 bottom-16 z-20 border-t border-border bg-background/95 px-4 py-3 backdrop-blur">
          <button
            onClick={() => setShowSubmit(true)}
            disabled={isPending}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary py-3 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
            Submit {items.length} {items.length === 1 ? 'product' : 'products'} for approval
          </button>
        </div>
      )}

      {/* Quantity entry sheet */}
      {activeProduct && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/70 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-label="Record shelf count" className="max-h-[92dvh] w-full overflow-y-auto rounded-t-2xl border-t border-border bg-card p-4 pb-8">
            <div className="mb-4 flex items-start gap-3">
              {/* Tap to enlarge - the picture is the fastest way to confirm
                  the thing in your hand is the thing on the screen. */}
              <ImageLightbox
                src={activeProduct.image_url}
                alt={activeProduct.name}
                caption={
                  activeProduct.shelf_code
                    ? `${activeProduct.name} · shelf ${activeProduct.shelf_code}`
                    : activeProduct.name
                }
                className="h-12 w-12"
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-foreground">{activeProduct.name}</p>
                <p className="text-xs text-muted-foreground">
                    {activeDetailLabel(activeProduct)}
                </p>
              </div>
              <button
                onClick={() => {
                  setActiveProduct(null)
                  setError(null)
                }}
                disabled={!!savingId}
                aria-label="Cancel"
                className="rounded-md p-1 text-muted-foreground hover:text-foreground"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <CountContext refs={references} id={activeProduct.id} />
            {(activeProduct.is_b1g1 || activeProduct.setSize > 1) && (
              <p className="mb-2 rounded-md bg-muted p-2 text-xs">
                {activeProduct.setSize > 1 && <>One set contains {activeProduct.setSize} pieces. </>}
                {activeProduct.is_b1g1 && <>Buy one, get one free is one offer on the sheet. </>}
                Check the stock unit before entering a total. No pack multiplier is applied.
              </p>
            )}
            {existingLine && <div className="mb-3 space-y-2">
              <p className="text-xs font-medium">In this draft · {existingLine.counted_qty}</p>
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 text-xs">
                {[false,true].map(add => <button type="button" key={String(add)} aria-pressed={adding===add}
                  disabled={!!savingId} className={cn('rounded-md px-1 py-2', adding===add && 'bg-background font-medium shadow-sm')}
                  onClick={() => {setAdding(add); setQtyInput(add ? '' : String(existingLine.counted_qty)); setError(null)}}>
                  {add ? 'Add another shelf' : 'Replace total'}
                </button>)}
              </div>
            </div>}

            {activeProduct.has_variants && (
              <div className="mb-3 flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <p className="text-[11px] text-amber-300">
                  This product has variants. Enter the total across all variants.
                </p>
              </div>
            )}

            <label htmlFor="counted-qty" className="mb-1.5 block text-xs font-medium text-muted-foreground">
              {adding ? 'Extra units on this shelf' : 'Total physical quantity on shelves'}
            </label>
            <input
              id="counted-qty"
              ref={qtyRef}
              type="number"
              inputMode="numeric"
              min={0}
              value={qtyInput}
              onChange={(e) => setQtyInput(e.target.value)}
              onKeyDown={(e) => {
                // Don't submit mid-IME composition.
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault()
                  handleSave()
                }
              }}
              placeholder="0"
              className="w-full rounded-xl border border-border bg-background px-4 py-3 text-2xl font-semibold text-foreground focus:border-primary/50 focus:outline-none"
            />

            {adding && <p className="mt-2 text-sm font-medium" aria-live="polite">New draft total · {totalInput ?? '—'}</p>}
            {/* Shelf location, captured while the agent is physically at the
                shelf - the only moment the true location is known. */}
            {!adding && <div className="mt-3">
              <label htmlFor="shelf-code" className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <MapPin className="h-3 w-3" />
                Shelf
                <span className="font-normal text-muted-foreground/60">
                  {activeProduct.shelf_code ? 'recorded' : 'optional'}
                </span>
              </label>
              <input
                id="shelf-code"
                value={shelfInput}
                onChange={(e) => setShelfInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault()
                    handleSave()
                  }
                }}
                placeholder="E1"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                className="w-full rounded-xl border border-border bg-background px-4 py-2.5 font-mono text-base uppercase text-foreground focus:border-primary/50 focus:outline-none"
              />
              {/* Show the zone that will be derived, so "E1" -> zone E is
                  visible rather than implied. */}
              {shelfInput.trim() !== '' && (
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {/^[A-Z]{1,3}\d{0,4}[A-Z]?$/.test(shelfInput.replace(/\s+/g, '').toUpperCase()) ? (
                    <>Zone {shelfInput.trim().replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 3)}</>
                  ) : (
                    <span className="text-amber-400">Use a shelf code like E1</span>
                  )}
                </p>
              )}
            </div>}

            {/* Live variance preview, so a mistyped digit is obvious before saving. */}
            {totalInput !== null &&
              activeProduct.last_counted_at && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {totalInput === (activeProduct.quantity || 0) ? (
                    'Matches system stock'
                  ) : (
                    <>
                      Variance:{' '}
                      <span
                        className={cn(
                          'font-medium',
                          totalInput > (activeProduct.quantity || 0)
                            ? 'text-emerald-400'
                            : 'text-rose-400',
                        )}
                      >
                        {totalInput > (activeProduct.quantity || 0) ? '+' : ''}
                        {totalInput - (activeProduct.quantity || 0)}
                      </span>
                    </>
                  )}
                </p>
              )}

            {error && <p className="mt-2 text-xs text-rose-400">{error}</p>}

            <button
              onClick={handleSave}
              disabled={savingId === activeProduct.id}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-primary py-3 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {savingId === activeProduct.id ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Check className="h-4 w-4" />
              )}
              {adding ? 'Add to draft total' : existingLine ? 'Replace draft total' : 'Save count'}
            </button>
          </div>
        </div>
      )}

      {/* Submit confirmation */}
      {showSubmit && (
        <div className="fixed inset-0 z-50 flex items-end bg-black/70 backdrop-blur-sm">
          <div className="w-full rounded-t-2xl border-t border-border bg-card p-4 pb-8">
            <h3 className="text-sm font-semibold text-foreground">Submit for approval</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {items.length} {items.length === 1 ? 'product' : 'products'} ·{' '}
              {totals.counted.toLocaleString()} units. Stock updates only once an admin approves.
            </p>

            <label htmlFor="submit-notes" className="mb-1.5 mt-3 block text-xs font-medium text-muted-foreground">
              Notes (optional)
            </label>
            <textarea
              id="submit-notes"
              value={submitNotes}
              onChange={(e) => setSubmitNotes(e.target.value)}
              rows={3}
              placeholder="Anything the admin should know..."
              className="w-full resize-none rounded-xl border border-border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:outline-none"
            />

            {error && <p className="mt-2 text-xs text-rose-400">{error}</p>}

            <div className="mt-4 flex gap-2">
              <button
                onClick={() => setShowSubmit(false)}
                className="flex-1 rounded-xl border border-border py-3 text-sm font-medium text-foreground hover:bg-muted/50"
              >
                Keep counting
              </button>
              <button
                onClick={handleSubmit}
                disabled={isPending}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-primary py-3 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                Submit
              </button>
            </div>
          </div>
        </div>
      )}

      {showPhoto && (
        <PhotoCountSheet
          countId={countId}
          products={products}
          counted={countedIds}
          onCounted={() => {
            // The count line was written server-side, so pull the authoritative
            // rows rather than trying to reconstruct them here.
            startTransition(() => router.refresh())
          }}
          onClose={() => setShowPhoto(false)}
        />
      )}
    </div>
  )
}
