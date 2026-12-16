'use client'

import { useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { upload } from '@vercel/blob/client'
import { ArrowLeft, Camera, ImagePlus, Loader2, Send, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { deleteListing, saveListing } from '@/app/supplier/actions'
import { STATUS_LABEL, type ListingRow, type Media, type Style } from '@/lib/supplier-portal/listing-schema'

/**
 * The supplier gives ONLY (owner, 20 Nov: "the price needed was the one if bought in bulk, Rs 100 from 50 pcs"
 * and "available in stock, and style relevant to it"): photos, name, ONE price per piece with the quantity it
 * starts from (cost_price + moq), and the styles in stock typed in one box ("Black 50, Red 30"), whose numbers
 * add up to the stock. No shop price and no quantity ladder.
 */

const field = 'h-13 w-full rounded-2xl border border-white/10 bg-background/60 px-4 text-base outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/30 aria-[invalid=true]:border-destructive'
const str = (v: number | string | null | undefined) => (v == null ? '' : String(v))
const toNum = (v: string) => (v.trim() === '' ? null : Number(v.replace(/,/g, '')))

/** "Black 50, Red 30, Blue" -> styles with an optional quantity. */
export function parseStyles(text: string): Style[] {
  return text
    .split(/[,\n;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = s.match(/^(.*?)[\s:x-]*(\d+)\s*(pcs?|pieces?)?$/i)
      return m && m[1].trim() ? { name: m[1].trim(), qty: Number(m[2]), photoUrl: null } : { name: s, qty: null, photoUrl: null }
    })
}
const stylesToText = (styles: Style[]) => styles.map((s) => (s.qty != null ? `${s.name} ${s.qty}` : s.name)).join(', ')

async function uploadFile(supplierId: string, file: File) {
  const safe = file.name.toLowerCase().replace(/[^a-z0-9.]+/g, '-').slice(-80) || 'file'
  const blob = await upload(`supplier-listings/${supplierId}/${safe}`, file, { access: 'public', handleUploadUrl: '/api/supplier/upload' })
  return blob.url
}

export function ListingForm({ supplierId, listing }: { supplierId: string; listing: ListingRow | null }) {
  const router = useRouter()
  const [saving, startSaving] = useTransition()
  const [title, setTitle] = useState(listing?.title ?? '')
  // A listing sent before the form was simplified kept its bulk price as the last quantity line ("50 pcs at Rs 100").
  const oldBulk = listing && !listing.moq && listing.tiers.length ? [...listing.tiers].sort((a, b) => b.minQty - a.minQty)[0] : null
  const [costPrice, setCostPrice] = useState(oldBulk ? String(oldBulk.unitPrice) : str(listing?.cost_price))
  const [bulkQty, setBulkQty] = useState(oldBulk ? String(oldBulk.minQty) : str(listing?.moq))
  const [stockQty, setStockQty] = useState(str(listing?.stock_qty))
  const [media, setMedia] = useState<Media[]>(listing?.media ?? [])
  const [stylesText, setStylesText] = useState(stylesToText(listing?.styles ?? []))
  const [uploading, setUploading] = useState(0)
  const [message, setMessage] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})
  const fileRef = useRef<HTMLInputElement>(null)
  const cover = media.find((m) => m.kind === 'image') ?? media[0]
  // Stock follows the styles: when every style has a number, their sum IS the stock; otherwise he types the total.
  const styles = parseStyles(stylesText)
  const styleTotal = styles.reduce((n, s) => n + (s.qty ?? 0), 0)
  const allCounted = styles.length > 0 && styles.every((s) => s.qty != null)
  const stock = allCounted ? styleTotal : toNum(stockQty)

  async function addFiles(files: FileList | null) {
    if (!files?.length) return
    setMessage(null)
    const list = [...files].slice(0, 20 - media.length)
    setUploading((n) => n + list.length)
    for (const file of list) {
      const kind = file.type.startsWith('video/') ? 'video' : file.type.startsWith('image/') ? 'image' : null
      if (!kind) {
        setMessage({ tone: 'error', text: `${file.name} is not a photo or video.` })
        setUploading((n) => n - 1)
        continue
      }
      try {
        const url = await uploadFile(supplierId, file)
        setMedia((m) => [...m, { url, kind, name: file.name }])
      } catch (e) {
        setMessage({ tone: 'error', text: `Could not upload ${file.name}: ${(e as Error).message}` })
      } finally {
        setUploading((n) => n - 1)
      }
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  function save(submit: boolean) {
    setMessage(null)
    setFields({})
    startSaving(async () => {
      // The supplier gives only: photos, name, the price he offers, what is in stock and the styles.
      const res = await saveListing(listing?.id ?? null, {
        title,
        description: listing?.description ?? '',
        category: listing?.category ?? '',
        costPrice: toNum(costPrice),
        retailPrice: null,
        moq: toNum(bulkQty),
        stockQty: stock,
        tiers: [],
        styles,
        media,
      }, submit)
      if (!res.ok) {
        setMessage({ tone: 'error', text: res.error })
        setFields(res.fields ?? {})
        return
      }
      if (submit) {
        router.push('/supplier?sent=1')
        return
      }
      setMessage({ tone: 'ok', text: 'Saved.' })
      if (!listing) router.replace(`/supplier/listings/${res.id}`)
      else router.refresh()
    })
  }

  function remove() {
    if (!listing || !window.confirm('Delete this product?')) return
    startSaving(async () => {
      const res = await deleteListing(listing.id)
      if (res.ok) router.push('/supplier')
      else setMessage({ tone: 'error', text: res.error ?? 'Could not delete.' })
    })
  }

  const err = (path: string) => fields[path]
  const busy = saving || uploading > 0

  return (
    <form onSubmit={(e) => { e.preventDefault(); save(true) }} className="space-y-4 pb-36" noValidate>
      <div className="flex items-center justify-between gap-3">
        <Link href="/supplier" className="inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-sm text-muted-foreground transition-colors hover:bg-white/5 hover:text-foreground">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </Link>
        {listing && <span className="rounded-full bg-white/10 px-2.5 py-1 text-xs font-semibold">{STATUS_LABEL[listing.status]}</span>}
      </div>

      {listing?.status === 'rejected' && listing.review_note && (
        <p className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400">Made by Moris: {listing.review_note}</p>
      )}

      {/* Photos: the cover fills the width; more photos sit in a strip under it. */}
      <div className="space-y-2">
        <label className={cn('relative flex aspect-[4/3] w-full cursor-pointer flex-col items-center justify-center overflow-hidden rounded-3xl text-center transition-colors focus-within:ring-2 focus-within:ring-primary/40', cover ? 'bg-muted' : 'border-2 border-dashed border-primary/50 bg-gradient-to-b from-primary/10 to-transparent hover:from-primary/15')}>
          {cover ? (
            cover.kind === 'image' ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={cover.url} alt="Cover photo" className="h-full w-full object-cover" />
            ) : (
              <video src={cover.url} className="h-full w-full object-cover" muted playsInline preload="metadata" aria-label="Cover video" />
            )
          ) : (
            <span className="flex flex-col items-center gap-3 px-6">
              <span className="flex h-16 w-16 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg shadow-primary/30">
                {uploading > 0 ? <Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" /> : <Camera className="h-7 w-7" aria-hidden="true" />}
              </span>
              <span className="text-lg font-semibold">{uploading > 0 ? 'Uploading...' : 'Take or choose a photo'}</span>
              <span className="text-sm text-muted-foreground">Photos or a short video</span>
            </span>
          )}
          {cover && (
            <span className="absolute bottom-3 right-3 inline-flex h-10 items-center gap-1.5 rounded-full bg-background/90 px-3 text-sm font-medium shadow backdrop-blur">
              {uploading > 0 ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ImagePlus className="h-4 w-4" aria-hidden="true" />}
              {uploading > 0 ? 'Uploading...' : 'Add more'}
            </span>
          )}
          <input ref={fileRef} type="file" accept="image/*,video/*" multiple className="sr-only" onChange={(e) => addFiles(e.target.files)} />
        </label>
        {media.length > 0 && (
          <ul className="flex gap-2 overflow-x-auto pb-1" aria-label="Your photos">
            {media.map((m, i) => (
              <li key={m.url} className="relative h-20 w-20 shrink-0 overflow-hidden rounded-2xl border border-white/10 bg-muted">
                {m.kind === 'image' ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={m.url} alt={`Photo ${i + 1}`} className="h-full w-full object-cover" />
                ) : (
                  <video src={m.url} className="h-full w-full object-cover" muted playsInline preload="metadata" aria-label={`Video ${i + 1}`} />
                )}
                <button type="button" onClick={() => setMedia((all) => all.filter((x) => x.url !== m.url))} className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white" aria-label={`Remove ${m.kind} ${i + 1}`}>
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {err('media') && <p className="text-xs text-destructive">{err('media')}</p>}
      </div>

      {/* Everything else in one card. */}
      <div className="divide-y divide-white/5 rounded-3xl border border-white/5 bg-card/60">
        <div className="space-y-2 p-4">
          <label htmlFor="title" className="text-sm font-medium text-muted-foreground">Product</label>
          <input id="title" value={title} onChange={(e) => setTitle(e.target.value)} className={cn(field, 'text-lg font-semibold')} aria-invalid={!!err('title')} placeholder="What is it?" />
          {err('title') && <p className="text-xs text-destructive">{err('title')}</p>}
        </div>

        <div className="space-y-2 p-4">
          <p id="bulk-price" className="text-sm font-medium text-muted-foreground">Your price in bulk</p>
          <div className="flex items-center gap-2" role="group" aria-labelledby="bulk-price">
            <span className="text-sm text-muted-foreground">From</span>
            <input inputMode="numeric" value={bulkQty} onChange={(e) => setBulkQty(e.target.value.replace(/[^0-9]/g, ''))} className={cn(field, 'w-20 px-2 text-center')} aria-label="From how many pieces" aria-invalid={!!err('moq')} placeholder="50" />
            <span className="text-sm text-muted-foreground">pcs</span>
            <div className="min-w-0 flex-1"><Money id="cost" value={costPrice} onChange={setCostPrice} invalid={!!err('costPrice')} label="Price per piece" accent /></div>
          </div>
          <p className="text-xs text-muted-foreground">Price per piece when Made by Moris buys this many or more.</p>
          {(err('moq') || err('costPrice')) && <p role="alert" className="text-xs text-destructive">{err('moq') ?? err('costPrice')}</p>}
        </div>

        <div className="space-y-2 p-4">
          <label htmlFor="styles" className="text-sm font-medium text-muted-foreground">Available in stock</label>
          <input id="styles" value={stylesText} onChange={(e) => setStylesText(e.target.value)} className={field} placeholder="Black 50, Red 30" />
          <p className="text-xs text-muted-foreground">Each style you have, then how many. Commas between.</p>
          {allCounted ? (
            <p className="flex items-baseline justify-between rounded-2xl bg-primary/10 px-4 py-3 text-sm">
              <span className="text-muted-foreground">Total in stock</span>
              <span className="text-lg font-bold tabular-nums text-primary">{styleTotal}</span>
            </p>
          ) : (
            <div className="flex items-center justify-between gap-3 pt-1">
              <label htmlFor="stock" className="text-sm text-muted-foreground">{styles.length ? 'Total in stock' : 'No styles? How many in stock'}</label>
              <input id="stock" inputMode="numeric" value={stockQty} onChange={(e) => setStockQty(e.target.value.replace(/[^0-9]/g, ''))} className={cn(field, 'w-32 text-center')} placeholder="200" />
            </div>
          )}
        </div>
      </div>

      {listing && (listing.status === 'draft' || listing.status === 'rejected') && (
        <button type="button" onClick={remove} className="text-sm text-red-400 underline-offset-2 hover:underline">Delete this product</button>
      )}

      {/* Actions, always in reach on a phone. */}
      <div className="fixed inset-x-0 bottom-0 z-20 bg-gradient-to-t from-background via-background/95 to-transparent pt-6">
        <div className="mx-auto max-w-3xl space-y-2 px-4 pb-4">
          {message && <p role={message.tone === 'error' ? 'alert' : 'status'} className={cn('rounded-xl px-3 py-2 text-sm', message.tone === 'error' ? 'bg-destructive/10 text-destructive' : 'bg-emerald-500/10 text-emerald-400')}>{message.text}</p>}
          <button type="submit" disabled={busy} className="flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-primary text-base font-semibold text-primary-foreground shadow-lg shadow-primary/30 transition-transform active:scale-[0.98] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {saving ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <Send className="h-5 w-5" aria-hidden="true" />}
            {uploading > 0 ? 'Uploading...' : 'Send to Made by Moris'}
          </button>
          <button type="button" className="block w-full py-1 text-center text-sm text-muted-foreground underline-offset-2 hover:underline disabled:opacity-50" disabled={busy} onClick={() => save(false)}>Save for later</button>
        </div>
      </div>
    </form>
  )
}

function Money({ id, value, onChange, invalid, label, accent }: { id?: string; value: string; onChange: (v: string) => void; invalid?: boolean; label?: string; accent?: boolean }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-sm font-medium text-muted-foreground" aria-hidden="true">Rs</span>
      <input id={id} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value.replace(/[^0-9.]/g, ''))} className={cn(field, 'pl-11 text-lg font-semibold tabular-nums', accent && 'text-primary')} aria-invalid={invalid} aria-label={label} placeholder="0" />
    </div>
  )
}
