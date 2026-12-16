import Link from 'next/link'
import { redirect } from 'next/navigation'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { Camera, ChevronRight, ImageIcon, PackageOpen, Play, Plus } from 'lucide-react'
import { createAdminClient } from '@/lib/supabase/server'
import { getSupplierSession, supplierRedirect } from '@/lib/supplier-portal/auth'
import { STATUS_LABEL, bulkOffer, rs, type ListingRow } from '@/lib/supplier-portal/listing-schema'
import { PortalHeader } from '@/components/supplier/portal-header'
import { cn } from '@/lib/utils'

const STATUS_TONE: Record<ListingRow['status'], string> = {
  draft: 'bg-white/10 text-muted-foreground',
  submitted: 'bg-sky-500/15 text-sky-400',
  accepted: 'bg-emerald-500/15 text-emerald-400',
  rejected: 'bg-red-500/15 text-red-400',
}

export default async function SupplierHome({ searchParams }: { searchParams: Promise<{ sent?: string }> }) {
  const { sent } = await searchParams
  const session = await getSupplierSession()
  if (session.state === 'pending' && await phoneContext()) {
    return <p className="p-6">This supplier has no linked record yet. Opening this view will not create one.</p>
  }
  if (session.state !== 'ok') redirect(supplierRedirect(session))
  const db = createAdminClient()
  const { data } = await db.from('supplier_listings').select('*').eq('supplier_id', session.supplierId).order('updated_at', { ascending: false })
  const listings = (data ?? []) as ListingRow[]
  const waiting = listings.filter((l) => l.status === 'submitted').length
  const accepted = listings.filter((l) => l.status === 'accepted').length

  return (
    <>
      <PortalHeader supplierName={session.supplierName} name={session.name} />
      <main className="mx-auto max-w-3xl space-y-5 px-4 pb-10 pt-5">
        {sent && (
          <p role="status" className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-400">
            Sent to Made by Moris. They will come back to you.
          </p>
        )}

        {/* Hero: the one thing to do here. */}
        <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-primary via-orange-500 to-amber-500 p-5 text-primary-foreground shadow-xl shadow-primary/20">
          <div className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/15 blur-2xl" aria-hidden="true" />
          <div className="pointer-events-none absolute -bottom-12 left-10 h-32 w-32 rounded-full bg-black/10 blur-2xl" aria-hidden="true" />
          <div className="relative space-y-4">
            <div>
              <h1 className="text-2xl font-bold leading-tight text-balance">Show Made by Moris what you have</h1>
              <p className="mt-1 text-sm text-primary-foreground/85">A photo, a name and your price is enough.</p>
            </div>
            <Link href="/supplier/listings/new" className="flex h-14 items-center justify-center gap-2 rounded-2xl bg-background text-base font-semibold text-foreground shadow-lg transition-transform active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">
              <Camera className="h-5 w-5 text-primary" aria-hidden="true" />
              Add a product
            </Link>
          </div>
        </section>

        {listings.length > 0 && (
          <dl className="grid grid-cols-3 gap-2">
            {[
              { label: 'Products', value: listings.length, tone: '' },
              { label: 'With Made by Moris', value: waiting, tone: waiting ? 'text-sky-400' : '' },
              { label: 'Accepted', value: accepted, tone: accepted ? 'text-emerald-400' : '' },
            ].map((k) => (
              <div key={k.label} className="rounded-2xl border border-white/5 bg-card/60 px-3 py-2.5">
                <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{k.label}</dt>
                <dd className={cn('text-xl font-bold tabular-nums', k.tone)}>{k.value}</dd>
              </div>
            ))}
          </dl>
        )}

        <section aria-labelledby="your-products" className="space-y-3">
          <h2 id="your-products" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Your products</h2>
          {listings.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-3xl border border-dashed border-white/10 px-6 py-10 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/5 text-muted-foreground"><PackageOpen className="h-7 w-7" aria-hidden="true" /></span>
              <p className="font-medium">Nothing here yet</p>
              <p className="text-sm text-muted-foreground">Your products will show here once you add them.</p>
            </div>
          ) : (
            <ul className="space-y-3">
              {listings.map((l) => {
                const cover = l.media.find((m) => m.kind === 'image')
                const videos = l.media.filter((m) => m.kind === 'video').length
                return (
                  <li key={l.id}>
                    <Link href={`/supplier/listings/${l.id}`} className="group flex gap-3 rounded-3xl border border-white/5 bg-card/60 p-3 transition-colors hover:border-white/10 hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <span className="relative flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-muted">
                        {cover ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={cover.url} alt="" className="h-full w-full object-cover transition-transform group-hover:scale-105" />
                        ) : (
                          <ImageIcon className="h-7 w-7 text-muted-foreground" aria-hidden="true" />
                        )}
                        {videos > 0 && <span className="absolute bottom-1 right-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white"><Play className="h-3 w-3 fill-current" aria-hidden="true" /></span>}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col justify-between py-0.5">
                        <span className="space-y-1">
                          <span className="flex items-start justify-between gap-2">
                            <span className="min-w-0 truncate text-base font-semibold">{l.title}</span>
                            <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold', STATUS_TONE[l.status])}>{STATUS_LABEL[l.status]}</span>
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {l.stock_qty != null ? `${l.stock_qty} in stock` : 'stock not given'}
                            {l.styles.length ? ` · ${l.styles.map((s) => s.name).join(', ')}` : ''}
                          </span>
                          {l.status === 'rejected' && l.review_note && <span className="block truncate text-xs text-red-400">{l.review_note}</span>}
                        </span>
                        <span className="flex items-end justify-between gap-2">
                          <span className="tabular-nums">
                            <span className="text-lg font-bold text-primary">{rs(bulkOffer(l).price)}</span>
                            <span className="text-xs text-muted-foreground"> / piece{bulkOffer(l).fromQty ? ` · from ${bulkOffer(l).fromQty} pcs` : ''}</span>
                          </span>
                          <ChevronRight className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                        </span>
                      </span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      </main>
    </>
  )
}
