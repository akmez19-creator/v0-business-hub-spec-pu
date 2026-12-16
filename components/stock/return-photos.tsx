import Link from 'next/link'
import { createAdminClient } from '@/lib/supabase/server'
import { cn } from '@/lib/utils'
import { ReturnPhotoUpload } from './return-photo-upload'
import { ReturnPhotoVerify } from './return-photo-verify'
import { BoxCount } from './box-count'
import { expectedReturnsBetween, SHEET_BASELINE_FROM } from '@/lib/stock/return-check'
import { computeSheetLedger } from '@/lib/stock/day-ledger'
import { muToday } from '@/lib/business-date'
import { productTextCandidates } from '@/lib/orders/order-lines'
import { stockPhotoLookup } from '@/lib/stock/product-photo'
import { fetchAll } from '@/lib/supabase/fetch-all'

/**
 * RETURN PHOTOS BY RIDER AND DAY (owner, 9 Nov): the picture of the boxes a rider sends ("Ouwais 07/11") sits next
 * to that day's returns so the count is confirmed against it. Works for past days too - November's rounds before the
 * system went live can be documented after the fact. `dayHref` gives the day chips a link when the page supports
 * choosing a day.
 */
export async function ReturnPhotos({ riderIds, day, days, dayHref, canDelete = false, contractorId }: {
  riderIds: string[]; day: string; days?: string[]; dayHref?: (d: string) => string; canDelete?: boolean; /** Show the morning's issued-stock photo of this contractor for the same day, as the reference. */ contractorId?: string
}) {
  if (!riderIds.length) return null
  const db = createAdminClient()
  const [{ data: riders }, { data: photos }] = await Promise.all([
    db.from('riders').select('id, name').in('id', riderIds).order('name'),
    db.from('van_return_photos').select('id, rider_id, photo_url, note, created_at, ai_result, manual_result, verified_at, verdict, covers_from').in('rider_id', riderIds).eq('return_date', day).order('created_at'),
  ])
  const { data: issued } = contractorId ? await db.from('stock_issue_photos').select('id, photo_url, note').eq('contractor_id', contractorId).eq('issue_date', day).order('created_at') : { data: [] }
  const byRider = new Map<string, NonNullable<typeof photos>>()
  for (const p of photos ?? []) byRider.set(p.rider_id as string, [...(byRider.get(p.rider_id as string) ?? []), p])
  // Expected list per photo: a picture may cover several days (covers_from..day).
  const expectedByPhoto = new Map(await Promise.all((photos ?? []).map(async (p) => [p.id as string, await expectedReturnsBetween(db, p.rider_id as string, ((p as { covers_from?: string | null }).covers_from ?? day) as string, day)] as const)))
  // Product pictures for the check rows (same look as Opening Stock). A line kept apart ("... (carried over from an
  // earlier day)") shows the picture of its product.
  const plain = (name: string) => name.replace(/ \((carried over from an earlier day|client's own item - keep apart)\)$/, '')
  const allLines = [...expectedByPhoto.values()].flat()
  const productNames = [...new Set(allLines.flatMap((l) => productTextCandidates(plain(l.product))))]
  const productRows = productNames.length ? await fetchAll((from, to) => db.from('products')
    .select('id, name, image_url').in('name', productNames).order('id').range(from, to)).catch(() => []) : []
  const photoFor = stockPhotoLookup(productRows)
  const images: Record<string, string | null> = Object.fromEntries(allLines.map((l) => [l.product, photoFor(plain(l.product))]))
  // THE SAME SHEET AS "BY DAY" (owner, 12 Nov: "need to be the same"): what By day calls Left for this rider, and the
  // units the paper carried that never left the store, so the list can say how the two figures meet.
  const photoRiders = [...byRider.keys()]
  const sheet = day >= SHEET_BASELINE_FROM && photoRiders.length ? await computeSheetLedger(db, photoRiders, day, muToday()) : null
  const byDayOf = (riderId: string) => {
    const d = sheet?.get(riderId)
    if (!d?.hasSheet) return null
    const lines = [...d.lines.entries()]
    return {
      left: lines.reduce((t, [, l]) => t + Math.max(0, (l.sheet ?? 0) + l.added - l.delivered), 0),
      neverLoaded: lines.filter(([, l]) => l.notLoaded + l.removed > 0).map(([product, l]) => ({ product, qty: l.notLoaded + l.removed })),
    }
  }
  const fmt = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })

  return (
    <section className="glass-card rounded-xl p-3 space-y-3" aria-labelledby="return-photos">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 id="return-photos" className="text-sm font-semibold">Return photos · {fmt(day)}</h3>
          <p className="text-[11px] text-muted-foreground">The rider&apos;s picture of what came back, per day. Count the returns against it; add past days&apos; photos the same way.</p>
        </div>
        {days && dayHref && (
          <div className="flex flex-wrap gap-1">
            {days.map((d) => <Link key={d} href={dayHref(d)} className={cn('rounded-full border px-2 py-0.5 text-[11px]', d === day ? 'border-sky-500 bg-sky-500/15 text-sky-500' : 'border-border text-muted-foreground')}>{fmt(d)}</Link>)}
          </div>
        )}
      </div>
      {(issued ?? []).length > 0 && (
        <div className="rounded-lg border border-sky-500/30 bg-sky-500/5 p-2">
          <p className="text-[11px] font-medium text-sky-500">What left the store that morning ({(issued ?? []).length} photo{(issued ?? []).length > 1 ? 's' : ''}) - count the returns against it</p>
          <ul className="mt-1.5 flex gap-2 overflow-x-auto pb-1">
            {(issued ?? []).map((p) => (
              <li key={p.id as string} className="shrink-0">
                <a href={p.photo_url as string} target="_blank" rel="noreferrer" className="block h-20 w-20 overflow-hidden rounded-lg border border-border">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.photo_url as string} alt={`Stock issued ${fmt(day)}${p.note ? ` - ${p.note}` : ''}`} className="h-full w-full object-cover" />
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      {contractorId && (
        <div className="rounded-lg border border-border/60 p-2">
          {/* Evening side of "each photo is a box": default = the riders' return photos of the day, compared with the morning count. */}
          <BoxCount contractorId={contractorId} contractorName={(riders ?? []).length === 1 ? String(riders![0].name) : 'this van'} day={day} side="back" suggested={(photos ?? []).length} />
        </div>
      )}
      {(riders ?? []).map((r) => {
        const list = byRider.get(r.id as string) ?? []
        return (
          <div key={r.id as string} className="rounded-lg border border-border/60 p-2 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold">{r.name as string} <span className="font-normal text-muted-foreground">· {list.length ? `${list.length} photo${list.length > 1 ? 's' : ''}` : 'no photo yet'}</span></p>
            </div>
            {list.length > 0 && (() => {
              // The thumbnails live inside the check: tapping one opens the counting screen with that photo on top.
              const shots = list.map((p) => {
                const covers = ((p as { covers_from?: string | null }).covers_from ?? day) as string
                return { id: p.id as string, url: p.photo_url as string, alt: `${r.name} returns ${fmt(day)}${p.note ? ` - ${p.note}` : ''}`, note: (p.note as string | null) ?? null, covers: covers !== day ? `covers ${fmt(covers)} - ${fmt(day)}` : null }
              })
              // One check per rider and day (owner, 10 Nov: two photos showed two lists). The saved count lives on
              // whichever photo already carries one, else the first; the expected list is the widest range covered.
              const carrier = list.find((p) => (p as { manual_result?: unknown }).manual_result) ?? list[0]
              const from = list.map((p) => ((p as { covers_from?: string | null }).covers_from ?? day) as string).sort()[0]
              const widest = list.find((p) => (((p as { covers_from?: string | null }).covers_from ?? day) as string) === from) ?? carrier
              return <ReturnPhotoVerify key={`v${r.id as string}`} photos={shots} canDelete={canDelete} riderName={r.name as string} photoId={carrier.id as string} expected={expectedByPhoto.get(widest.id as string) ?? []} images={images} coversFrom={from} day={day} byDay={from === day ? byDayOf(r.id as string) : null} saved={((carrier as { manual_result?: unknown }).manual_result ?? null) as never} verifiedAt={((carrier as { verified_at?: string | null }).verified_at) ?? null} verdict={((carrier as { verdict?: string | null }).verdict) ?? null} />
            })()}
            <ReturnPhotoUpload riderId={r.id as string} riderName={r.name as string} day={day} earlierDays={(days ?? []).filter((d) => d < day)} existingIds={list.map((p) => p.id as string)} />
          </div>
        )
      })}
    </section>
  )
}
