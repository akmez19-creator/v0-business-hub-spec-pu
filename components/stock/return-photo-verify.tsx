'use client'

import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { Ban, Check, CheckCircle2, ChevronLeft, ChevronRight, ExternalLink, ListChecks, Loader2, Minus, Package, Phone, Plus, X, ZoomIn, ZoomOut } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { CheckLine, ExpectedLine, SeenItem } from '@/lib/stock/return-check'
import { ReturnPhotoDelete } from './return-photo-upload'

type Result = { lines: CheckLine[]; decided?: string[]; extras?: SeenItem[]; summary: { expectedUnits: number; seenUnits: number; short: number } }
type Decision = { seen: number; decided: boolean }
export type ReturnPhoto = { id: string; url: string; alt: string; note?: string | null; covers?: string | null }

/**
 * RETURNS CHECK = THE SAME VALIDATION AS OPENING STOCK (owner, 9 Nov): one row per product with its picture and
 * the quantity due back, a green tick ("all back") and a red button ("missing"). Missing opens the count and the
 * clients behind those units. Progress on top, "Returns complete" when every line is decided. Each tap is saved.
 *
 * COUNT AGAINST THE PHOTO (owner, 12 Nov: on the phone he opened the picture, came back, scrolled to the product,
 * confirmed, and again for the next one). Tapping a photo now opens one screen: the picture stays on top (tap to
 * zoom, swipe to the next), the products to confirm scroll underneath, and a confirmed product drops to the bottom
 * so the next one is always under the thumb.
 */
export function ReturnPhotoVerify({ photoId, expected, images = {}, saved, verifiedAt, verdict, coversFrom, day, byDay = null, photos = [], canDelete = false, riderName = '' }: {
  photoId: string; expected: ExpectedLine[]; images?: Record<string, string | null>; saved: Result | null
  verifiedAt: string | null; verdict: string | null; coversFrom?: string; day?: string
  /** "Left" of the By-day table for this rider and day, and the units on the paper that never left the store. */
  byDay?: { left: number; neverLoaded: { product: string; qty: number }[] } | null
  /** The rider's return photos of the day: shown as thumbnails here and on top of the counting screen. */
  photos?: ReturnPhoto[]; canDelete?: boolean; riderName?: string
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [state, setState] = useState<Record<string, Decision>>(() => Object.fromEntries(expected.map((e) => {
    const s = saved?.lines.find((l) => l.product === e.product)
    // A count saved against an older, longer list never reads above what is due now ("4/2").
    return [e.product, { seen: s ? Math.min(s.seen, e.expected) : e.expected, decided: Boolean(s && (saved?.decided ? saved.decided.includes(e.product) : verifiedAt)) }]
  })))
  /** Index of the photo shown on the counting screen; null = closed. */
  const [counter, setCounter] = useState<number | null>(null)
  const [zoom, setZoom] = useState(false)
  /** A product marked missing stays where it is while its count is being set; it drops once another is touched. */
  const [pinned, setPinned] = useState<string | null>(null)
  const paneRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const zoomAt = useRef({ x: 0.5, y: 0.5 })
  const swipeFrom = useRef<number | null>(null)
  const latest = useRef<Record<string, Decision> | null>(null)
  const saving = useRef(false)

  const decidedCount = expected.filter((e) => state[e.product]?.decided).length
  const allDecided = expected.length > 0 && decidedCount === expected.length
  const expectedUnits = expected.reduce((s, e) => s + e.expected, 0)
  const seenUnits = expected.reduce((s, e) => s + (state[e.product]?.seen ?? 0), 0)
  const shortLines = expected.filter((e) => (state[e.product]?.seen ?? e.expected) < e.expected)
  const rangeLabel = coversFrom && day && coversFrom !== day ? `${fmt(coversFrom)} + ${fmt(day)} together` : day ? fmt(day) : ''
  // How this list meets "Left" in the By-day table: the same units, less what the paper carried but the store never
  // loaded; units that were not on that day's sheet sit on their own lines.
  const sheetUnits = expected.filter((e) => !e.apart).reduce((s, e) => s + e.expected, 0)
  const apartUnits = expectedUnits - sheetUnits
  const neverLoadedUnits = (byDay?.neverLoaded ?? []).reduce((s, x) => s + x.qty, 0)
  const meetsByDay = !!byDay && byDay.left === sheetUnits + neverLoadedUnits
  const baseName = (v: string) => v.toLowerCase().replace(/\s*-\s*(b1g1|set of \d+|pack of \d+)\s*$/i, '').replace(/\s+/g, ' ').trim()
  const neverLoadedOf = (product: string) => (byDay?.neverLoaded ?? []).filter((x) => baseName(x.product) === baseName(product)).reduce((s, x) => s + x.qty, 0)
  const progress = `${decidedCount}/${expected.length} products confirmed · ${seenUnits}/${expectedUnits} units back${shortLines.length ? ` · ${expectedUnits - seenUnits} missing` : ''}`

  // ONE SAVE AT A TIME, ALWAYS THE LATEST STATE: on the counting screen products are confirmed one tap after the
  // other, and each tap sends the whole list - two requests in flight could land out of order and keep the older one.
  const persist = (next: Record<string, Decision>) => {
    latest.current = next
    if (saving.current) return
    saving.current = true
    setBusy(true)
    void (async () => {
      while (latest.current) {
        const snapshot = latest.current
        latest.current = null
        setError('')
        try {
          const counts = Object.fromEntries(expected.map((e) => [e.product, snapshot[e.product]?.seen ?? e.expected]))
          const decided = expected.filter((e) => snapshot[e.product]?.decided).map((e) => e.product)
          const res = await fetch('/api/stock/return-photo/verify', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photoId, counts, decided, verdict: '' }) })
          if (!res.ok) { const j = (await res.json().catch(() => ({}))) as { error?: string }; setError(j.error ?? 'Could not save') }
        } catch {
          setError('No connection - the last tap is not saved, tap it again')
        }
      }
      saving.current = false
      setBusy(false)
    })()
  }
  const decide = (product: string, seen: number, keepInPlace = false) => {
    const e = expected.find((x) => x.product === product)!
    const next = { ...state, [product]: { seen: Math.min(Math.max(0, seen), e.expected), decided: true } }
    setPinned(keepInPlace ? product : null)
    setState(next); persist(next)
  }
  const undo = (product: string) => {
    const e = expected.find((x) => x.product === product)!
    const next = { ...state, [product]: { seen: e.expected, decided: false } }
    setPinned(null)
    setState(next); persist(next)
  }

  const open = counter !== null
  useEffect(() => {
    if (!open) return
    const before = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setLightbox(null); setCounter(null) } }
    window.addEventListener('keydown', onKey)
    closeRef.current?.focus()
    return () => { document.body.style.overflow = before; window.removeEventListener('keydown', onKey) }
  }, [open])
  useEffect(() => {
    const pane = paneRef.current
    if (!pane || !zoom) return
    pane.scrollLeft = zoomAt.current.x * pane.scrollWidth - pane.clientWidth / 2
    pane.scrollTop = zoomAt.current.y * pane.scrollHeight - pane.clientHeight / 2
  }, [zoom])
  const openCounter = (index: number) => { setZoom(false); setPinned(null); setCounter(index) }
  const go = (step: number) => { if (counter === null || photos.length < 2) return; setZoom(false); setCounter((counter + step + photos.length) % photos.length) }
  const toggleZoom = (ev: MouseEvent<HTMLImageElement>) => {
    const box = ev.currentTarget.getBoundingClientRect()
    zoomAt.current = { x: (ev.clientX - box.left) / box.width, y: (ev.clientY - box.top) / box.height }
    setZoom((z) => !z)
  }

  const renderRow = (e: ExpectedLine, big = false) => {
    const d = state[e.product] ?? { seen: e.expected, decided: false }
    const missing = d.decided && d.seen < e.expected
    const ok = d.decided && d.seen >= e.expected
    const img = images[e.product] ?? null
    const tap = big ? 'h-12 w-12' : 'h-10 w-10'
    const step = big ? 'h-10 w-10' : 'h-7 w-7'
    return (
      <li key={e.product} className={cn('px-3 py-2.5', ok && 'bg-emerald-500/5', missing && 'bg-red-500/5')}>
        <div className={cn('flex items-center', big ? 'gap-2' : 'gap-3')}>
          <button type="button" onClick={() => img && setLightbox(img)} className={cn('shrink-0 overflow-hidden rounded-xl border', big ? 'h-10 w-10' : 'h-12 w-12', ok ? 'border-emerald-500/30' : missing ? 'border-red-500/30' : 'border-border')} aria-label={`Catalogue picture of ${e.product}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {img ? <img src={img} alt="" className="h-full w-full object-cover" /> : <Package className="mx-auto h-5 w-5 text-muted-foreground" aria-hidden="true" />}
          </button>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium leading-tight text-pretty">{e.product}</p>
            {!e.apart && neverLoadedOf(e.product) > 0 && <p className="text-[11px] text-amber-500">By day left {e.expected + neverLoadedOf(e.product)}: {e.expected} here + {neverLoadedOf(e.product)} never loaded (no stock)</p>}
            <details className="group text-[11px] text-muted-foreground">
              <summary className="cursor-pointer list-none">
                {e.apart ? 'Not on that day\u2019s sheet · ' : ''}{breakdownCaption(e)}{missing ? ` · ${e.expected - d.seen} missing` : ok ? ' · all back' : ''}
                <span className="ml-1 text-sky-500 group-open:hidden">who?</span>
              </summary>
              <ul className="mt-1 space-y-0.5">
                {e.clients.map((c, i) => (
                  <li key={i} className="flex flex-wrap items-baseline gap-x-1.5">
                    <span className={cn('w-6 shrink-0 text-right font-semibold tabular-nums', c.qty < 0 ? 'text-red-500' : 'text-emerald-600')}>{c.qty < 0 ? `\u2212${-c.qty}` : `+${c.qty}`}</span>
                    <span className="text-foreground">{c.customer ?? 'Leftover'}</span>{c.orderCode && <span>· {c.orderCode}</span>}<span>· {c.why}</span>
                  </li>
                ))}
              </ul>
            </details>
          </div>
          <div className={cn('min-w-[44px] shrink-0 rounded-xl px-2 py-1.5 text-center', ok ? 'bg-emerald-500/10' : missing ? 'bg-red-500/10' : 'bg-primary/10')}>
            <p className={cn('text-lg font-bold tabular-nums', ok ? 'text-emerald-600' : missing ? 'text-red-500' : 'text-primary')}>{missing ? `${d.seen}/${e.expected}` : e.expected}</p>
          </div>
          <button type="button" onClick={() => (missing ? undo(e.product) : decide(e.product, e.expected - 1, true))} aria-pressed={missing} aria-label={`${e.product} missing`} className={cn('flex shrink-0 items-center justify-center rounded-xl transition-colors', tap, missing ? 'bg-red-500 text-white' : 'bg-muted/50 text-muted-foreground hover:bg-red-500/20')}>
            <Ban className="h-5 w-5" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => (ok ? undo(e.product) : decide(e.product, e.expected))} aria-pressed={ok} aria-label={`${e.product} all back`} className={cn('flex shrink-0 items-center justify-center rounded-xl transition-colors', tap, ok ? 'bg-emerald-500 text-white' : 'bg-muted/50 text-muted-foreground hover:bg-emerald-500/20')}>
            <Check className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        {missing && (
          <div className="mt-2 rounded-lg border border-red-500/20 bg-red-500/5 p-2 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-red-500">How many are in the boxes?</span>
              <span className="inline-flex items-center gap-1">
                <button type="button" onClick={() => decide(e.product, d.seen - 1, true)} className={cn('rounded-md border border-border', step)} aria-label="One less"><Minus className="mx-auto h-3 w-3" aria-hidden="true" /></button>
                <span className="w-14 text-center font-semibold tabular-nums">{d.seen} / {e.expected}</span>
                <button type="button" onClick={() => decide(e.product, d.seen + 1, true)} className={cn('rounded-md border border-border', step)} aria-label="One more"><Plus className="mx-auto h-3 w-3" aria-hidden="true" /></button>
              </span>
            </div>
            <p className="mt-1.5 font-medium">Clients these units were for:</p>
            <ul className="mt-0.5 space-y-0.5">
              {e.clients.map((c, i) => (
                <li key={i} className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground">
                  <span className="text-foreground">{c.customer ?? 'Leftover'}</span>{c.qty > 1 && <span className="font-medium text-foreground">× {c.qty}</span>}{c.orderCode && <span>· {c.orderCode}</span>}<span>· {c.why}</span>
                  {c.phone && <a href={`tel:${c.phone}`} className="inline-flex items-center gap-0.5 text-sky-500"><Phone className="h-3 w-3" aria-hidden="true" />{c.phone}</a>}
                </li>
              ))}
            </ul>
            <p className="mt-1 text-amber-500">Could be: delivered without a result entered, still with the rider, or returned under another name - call, then fix the entry.</p>
          </div>
        )}
      </li>
    )
  }

  // On the counting screen: still to confirm first, confirmed underneath.
  const toConfirm = expected.filter((e) => !state[e.product]?.decided || e.product === pinned)
  const confirmed = expected.filter((e) => state[e.product]?.decided && e.product !== pinned)
  const shown = counter !== null ? photos[Math.min(counter, photos.length - 1)] : undefined

  return (
    <div className="space-y-2">
      {photos.length > 0 && (
        <ul className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
          {photos.map((p, i) => (
            <li key={p.id} className="relative">
              <button type="button" onClick={() => openCounter(i)} className="block w-full overflow-hidden rounded-lg border border-border" aria-label={`${p.alt} - open to count against it`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.url} alt="" className="aspect-square w-full object-cover" />
              </button>
              {p.covers && <p className="mt-0.5 text-[10px] font-medium text-sky-500">{p.covers}</p>}
              {p.note && <p className="mt-0.5 truncate text-[10px] text-muted-foreground" title={p.note}>{p.note}</p>}
              {canDelete && <ReturnPhotoDelete id={p.id} />}
            </li>
          ))}
        </ul>
      )}

      {!expected.length ? (
        <p className="text-[11px] text-muted-foreground">Nothing was due back from this rider that day - the photo is kept as a record.</p>
      ) : (
        <>
          {photos.length > 0 && (
            <button type="button" onClick={() => openCounter(0)} className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary px-3 text-sm font-semibold text-primary-foreground sm:w-auto">
              <ListChecks className="h-4 w-4" aria-hidden="true" />
              Count against the photo{photos.length > 1 ? 's' : ''}
              {!allDecided && <span className="font-normal opacity-80">· {expected.length - decidedCount} to confirm</span>}
            </button>
          )}

          <div className="flex items-center justify-between gap-2 px-1">
            <div>
              <p className="text-sm font-semibold">Returns check{rangeLabel ? ` · ${rangeLabel}` : ''}</p>
              <p className="text-[11px] text-muted-foreground">{progress}</p>
            </div>
            <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-medium', allDecided ? (shortLines.length ? 'bg-amber-500/15 text-amber-500' : 'bg-emerald-500/15 text-emerald-500') : 'bg-muted text-muted-foreground')}>
              {allDecided ? (shortLines.length ? `${shortLines.length} short` : 'all back') : 'in progress'}
            </span>
          </div>

          {byDay && (
            <p className="px-1 text-[11px] text-muted-foreground">
              {meetsByDay ? (
                <>Same as By day: left <b className="text-foreground">{byDay.left}</b>{neverLoadedUnits > 0 ? <> = <b className="text-foreground">{sheetUnits}</b> to count here + <span className="text-amber-500">{neverLoadedUnits} never loaded, no stock ({byDay.neverLoaded.map((x) => `${x.qty} ${x.product}`).join(', ')})</span></> : ' - each product below shows the same figure'}.</>
              ) : (
                <>By day left <b className="text-foreground">{byDay.left}</b> · this list <b className="text-foreground">{sheetUnits}</b>{neverLoadedUnits > 0 ? ` · ${neverLoadedUnits} never loaded (no stock)` : ''}.</>
              )}
              {apartUnits > 0 && <> Plus <b className="text-foreground">{apartUnits}</b> in the boxes that {apartUnits > 1 ? 'were' : 'was'} not on that day&apos;s sheet, on {apartUnits > 1 ? 'their own lines' : 'its own line'}.</>}
            </p>
          )}

          {allDecided && (
            <div className={cn('rounded-xl border p-3 text-center', shortLines.length ? 'border-amber-500/30 bg-amber-500/10' : 'border-emerald-500/30 bg-emerald-500/10')}>
              <CheckCircle2 className={cn('mx-auto mb-1 h-6 w-6', shortLines.length ? 'text-amber-500' : 'text-emerald-500')} aria-hidden="true" />
              <p className={cn('text-sm font-semibold', shortLines.length ? 'text-amber-500' : 'text-emerald-500')}>{shortLines.length ? 'Returns checked - items missing' : 'Returns complete'}</p>
              <p className="text-[11px] text-muted-foreground">{shortLines.length ? `${expectedUnits - seenUnits} unit${expectedUnits - seenUnits > 1 ? 's' : ''} not in the boxes - clients listed below. Call them, then fix the entries.` : `All ${expectedUnits} units due back are in the boxes.`}{verifiedAt ? ` Confirmed ${new Date(verifiedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}${verdict ? ` · ${verdict}` : ''}.` : ''}</p>
            </div>
          )}

          <ul className="divide-y divide-border/40 overflow-hidden rounded-xl border border-border/60">
            {expected.map((e) => renderRow(e))}
          </ul>
          {busy && <p className="flex items-center gap-1 px-1 text-[11px] text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />Saving…</p>}
          {error && <p role="alert" className="px-1 text-[11px] text-destructive">{error}</p>}
        </>
      )}

      {open && shown && createPortal(
        <div role="dialog" aria-modal="true" aria-label={`Count ${riderName ? `${riderName}'s ` : ''}returns against the photo`} className="fixed inset-0 z-[70] flex flex-col bg-background text-foreground lg:flex-row">
          <div className="relative h-[40dvh] shrink-0 bg-black lg:h-auto lg:min-w-0 lg:flex-1" onTouchStart={(ev) => { swipeFrom.current = ev.touches[0]?.clientX ?? null }} onTouchEnd={(ev) => { const from = swipeFrom.current; swipeFrom.current = null; const dx = (ev.changedTouches[0]?.clientX ?? 0) - (from ?? 0); if (from !== null && !zoom && Math.abs(dx) > 60) go(dx < 0 ? 1 : -1) }}>
            <div ref={paneRef} className={cn('h-full w-full overscroll-contain', zoom ? 'overflow-auto' : 'overflow-hidden')}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={shown.url} alt={shown.alt} onClick={toggleZoom} className={cn(zoom ? 'w-[260%] max-w-none cursor-zoom-out' : 'h-full w-full cursor-zoom-in object-contain')} />
            </div>
            <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-2 p-2" style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}>
              <button ref={closeRef} type="button" onClick={() => setCounter(null)} className="pointer-events-auto flex h-11 items-center gap-1.5 rounded-full bg-black/65 pl-2.5 pr-3.5 text-sm font-medium text-white" aria-label="Close the counting screen">
                <X className="h-5 w-5" aria-hidden="true" />Done
              </button>
              <div className="pointer-events-auto flex items-center gap-1.5">
                {photos.length > 1 && <span className="rounded-full bg-black/65 px-2.5 py-1 text-xs font-medium tabular-nums text-white">{(counter ?? 0) + 1} / {photos.length}</span>}
                <a href={shown.url} target="_blank" rel="noreferrer" className="flex h-11 w-11 items-center justify-center rounded-full bg-black/65 text-white" aria-label="Open the photo full size in a new tab"><ExternalLink className="h-4 w-4" aria-hidden="true" /></a>
                <button type="button" onClick={() => { zoomAt.current = { x: 0.5, y: 0.5 }; setZoom((z) => !z) }} aria-pressed={zoom} className="flex h-11 w-11 items-center justify-center rounded-full bg-black/65 text-white" aria-label={zoom ? 'Zoom out' : 'Zoom in'}>
                  {zoom ? <ZoomOut className="h-5 w-5" aria-hidden="true" /> : <ZoomIn className="h-5 w-5" aria-hidden="true" />}
                </button>
              </div>
            </div>
            {photos.length > 1 && (
              <>
                <button type="button" onClick={() => go(-1)} className="absolute left-2 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/65 text-white" aria-label="Previous photo"><ChevronLeft className="h-5 w-5" aria-hidden="true" /></button>
                <button type="button" onClick={() => go(1)} className="absolute right-2 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/65 text-white" aria-label="Next photo"><ChevronRight className="h-5 w-5" aria-hidden="true" /></button>
              </>
            )}
            {!zoom && <p className="pointer-events-none absolute inset-x-0 bottom-1.5 text-center text-[10px] text-white/70">Tap the photo to zoom{photos.length > 1 ? ' · swipe for the next one' : ''}</p>}
          </div>

          <div className="flex min-h-0 flex-1 flex-col lg:w-[460px] lg:flex-none lg:border-l lg:border-border">
            <div className="shrink-0 border-b border-border px-3 py-2">
              <div className="flex items-baseline justify-between gap-2">
                <p className="truncate text-sm font-semibold">{riderName ? `${riderName} · ` : ''}{rangeLabel || 'Returns'}</p>
                <p className={cn('shrink-0 text-xs font-medium', allDecided ? (shortLines.length ? 'text-amber-500' : 'text-emerald-500') : 'text-muted-foreground')}>{allDecided ? (shortLines.length ? `${expectedUnits - seenUnits} missing` : 'all back') : `${expected.length - decidedCount} to confirm`}</p>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Products confirmed" aria-valuemin={0} aria-valuemax={expected.length} aria-valuenow={decidedCount}>
                <div className={cn('h-full rounded-full transition-[width]', shortLines.length ? 'bg-amber-500' : 'bg-emerald-500')} style={{ width: `${expected.length ? (decidedCount / expected.length) * 100 : 0}%` }} />
              </div>
              <p className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span>{progress}</span>
                {busy && <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-label="Saving" />}
              </p>
              {error && <p role="alert" className="text-[11px] text-destructive">{error}</p>}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
              {!expected.length && <p className="p-4 text-center text-sm text-muted-foreground">Nothing was due back from this rider that day.</p>}
              {toConfirm.length > 0 && <ul className="divide-y divide-border/40" aria-label="Products to confirm">{toConfirm.map((e) => renderRow(e, true))}</ul>}
              {allDecided && (
                <div className={cn('m-3 rounded-xl border p-3 text-center', shortLines.length ? 'border-amber-500/30 bg-amber-500/10' : 'border-emerald-500/30 bg-emerald-500/10')}>
                  <p className={cn('text-sm font-semibold', shortLines.length ? 'text-amber-500' : 'text-emerald-500')}>{shortLines.length ? `Checked - ${expectedUnits - seenUnits} unit${expectedUnits - seenUnits > 1 ? 's' : ''} missing` : `Returns complete - all ${expectedUnits} units are in the boxes`}</p>
                  <button type="button" onClick={() => setCounter(null)} className="mt-2 h-11 w-full rounded-xl bg-primary text-sm font-semibold text-primary-foreground">Done</button>
                </div>
              )}
              {confirmed.length > 0 && (
                <>
                  <p className="border-y border-border bg-muted/40 px-3 py-1.5 text-[11px] font-medium text-muted-foreground">Confirmed ({confirmed.length}) - tap a button again to change it</p>
                  <ul className="divide-y divide-border/40" aria-label="Confirmed products">{confirmed.map((e) => renderRow(e, true))}</ul>
                </>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}

      {lightbox && createPortal(
        <button type="button" onClick={() => setLightbox(null)} className="fixed inset-0 z-[80] flex items-center justify-center bg-black/80 p-4" aria-label="Close picture">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={lightbox} alt="Catalogue picture of the product" className="max-h-full max-w-full rounded-xl object-contain" />
        </button>,
        document.body,
      )}
    </div>
  )
}

/** "3 coming back − 1 taken from the van" when a unit left the van for another client; else the plain client count. */
function breakdownCaption(e: ExpectedLine) {
  const back = e.clients.reduce((n, c) => n + Math.max(0, c.qty), 0)
  const taken = e.clients.reduce((n, c) => n + Math.max(0, -c.qty), 0)
  if (taken > 0) return `${back} coming back \u2212 ${taken} taken from the van`
  return `${e.clients.length} client${e.clients.length > 1 ? 's' : ''}`
}

function fmt(d: string) { return new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) }
