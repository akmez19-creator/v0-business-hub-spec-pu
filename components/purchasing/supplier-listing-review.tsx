'use client'

import { useState, useTransition } from 'react'
import { Check, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { reviewListing } from '@/app/dashboard/purchasing/supplier-listings/actions'
import { STATUS_LABEL, bulkOffer, rs, type ListingRow } from '@/lib/supplier-portal/listing-schema'

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Indian/Mauritius', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-')

export function ListingReviewCard({ listing: l, supplierName }: { listing: ListingRow; supplierName: string }) {
  const [active, setActive] = useState(0)
  const [note, setNote] = useState(l.review_note ?? '')
  const [pending, start] = useTransition()
  const shown = l.media[active]

  const decide = (decision: 'accepted' | 'rejected') =>
    start(async () => {
      const res = await reviewListing(l.id, decision, note)
      if (res.ok) toast.success(decision === 'accepted' ? 'Accepted' : 'Sent back to the supplier')
      else toast.error(res.error ?? 'Could not save')
    })

  return (
    <article className="space-y-3 rounded-xl border border-border bg-card p-3" aria-labelledby={`listing-${l.id}`}>
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={`listing-${l.id}`} className="truncate font-semibold">{l.title}</h2>
          <p className="text-xs text-muted-foreground">{supplierName}{l.category ? ` · ${l.category}` : ''} · sent {when(l.submitted_at ?? l.updated_at)}</p>
        </div>
        <span className="shrink-0 rounded-md border border-border px-1.5 py-0.5 text-[11px] font-semibold">{STATUS_LABEL[l.status]}</span>
      </header>

      {l.media.length > 0 && (
        <div className="space-y-1.5">
          <div className="aspect-video overflow-hidden rounded-lg border border-border bg-muted">
            {shown?.kind === 'video' ? (
              <video key={shown.url} src={shown.url} controls playsInline preload="metadata" className="h-full w-full object-contain" aria-label={`Video of ${l.title}`} />
            ) : shown ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={shown.url} alt={`${l.title}, photo ${active + 1}`} className="h-full w-full object-contain" />
            ) : null}
          </div>
          {l.media.length > 1 && (
            <ul className="flex gap-1.5 overflow-x-auto" aria-label="Photos and videos">
              {l.media.map((m, i) => (
                <li key={m.url} className="shrink-0">
                  <button type="button" onClick={() => setActive(i)} aria-pressed={i === active} aria-label={`${m.kind === 'video' ? 'Video' : 'Photo'} ${i + 1}`} className={cn('h-12 w-12 overflow-hidden rounded-md border', i === active ? 'border-primary ring-2 ring-primary/40' : 'border-border')}>
                    {m.kind === 'video' ? <span className="flex h-full w-full items-center justify-center bg-muted text-[10px]">Video</span> : (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={m.url} alt="" className="h-full w-full object-cover" />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div className="rounded-lg border border-border px-2 py-1.5"><dt className="text-[11px] text-muted-foreground">His price per piece{bulkOffer(l).fromQty ? `, from ${bulkOffer(l).fromQty} pcs` : ''}</dt><dd className="font-semibold tabular-nums">{rs(bulkOffer(l).price)}</dd></div>
        <div className="rounded-lg border border-border px-2 py-1.5"><dt className="text-[11px] text-muted-foreground">In stock</dt><dd className="font-semibold tabular-nums">{l.stock_qty ?? '?'}</dd></div>
      </dl>

      <div className="text-sm">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Styles</h3>
          {l.styles.length ? (
            <ul className="flex flex-wrap gap-1">
              {l.styles.map((s) => (
                <li key={s.name} className="inline-flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-xs">
                  {s.photoUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={s.photoUrl} alt="" className="h-4 w-4 rounded object-cover" />
                  )}
                  {s.name}{s.qty != null ? ` · ${s.qty}` : ''}
                </li>
              ))}
            </ul>
          ) : <p className="text-muted-foreground">Not given</p>}
        </div>
      </div>

      {l.description && <p className="whitespace-pre-line text-sm text-muted-foreground">{l.description}</p>}

      {l.status !== 'draft' && (
        <div className="space-y-2 border-t border-border pt-3">
          <label htmlFor={`note-${l.id}`} className="text-xs font-medium">Note to the supplier</label>
          <textarea id={`note-${l.id}`} value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" placeholder="e.g. Price too high at 50 pcs; OK from 100" />
          <div className="flex gap-2">
            <Button type="button" variant="outline" className="flex-1" disabled={pending} onClick={() => decide('rejected')}>
              <X className="mr-1.5 h-4 w-4" aria-hidden="true" />Decline
            </Button>
            <Button type="button" className="flex-1" disabled={pending} onClick={() => decide('accepted')}>
              {pending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="mr-1.5 h-4 w-4" aria-hidden="true" />}Accept
            </Button>
          </div>
          {l.reviewed_at && <p className="text-[11px] text-muted-foreground">Last decided {when(l.reviewed_at)}</p>}
        </div>
      )}
    </article>
  )
}
