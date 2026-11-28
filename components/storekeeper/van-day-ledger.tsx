import Link from 'next/link'
import { createAdminClient } from '@/lib/supabase/server'
import { muToday } from '@/lib/business-date'
import { cn } from '@/lib/utils'
import { computeSheetLedger, type SheetLine, type SheetNote } from '@/lib/stock/day-ledger'
import { SHEET_BASELINE_FROM } from '@/lib/stock/return-check'

const NOTE_LABEL: Record<SheetNote['kind'], string> = { not_loaded: 'Not loaded', removed: 'Other rider', moved: 'Moved after print', added: 'Added', van_sale: 'From van', off_sheet: 'Not on sheet', qty: 'Quantity' }

/**
 * ONE DAY of a contractor's vans. LOADED IS THE PRINTED SHEET of that day, unit for unit and product for product
 * (owner, 12 Nov: "By day loaded must be exactly the print-out"); then delivered, left (loaded minus delivered) with
 * the reason - including what the paper carried but the store could not load - received back and still out.
 * The returns list under the photos reads the same sheet, so each product's line there equals "Left" here. Every difference from the paper is listed by client,
 * and the units left are followed to where they are now (CMS, next sheet, delivered since) so nothing stays open.
 */
export async function VanDayLedger({ contractorId, day }: { contractorId: string; day: string }) {
  const db = createAdminClient()
  const today = muToday()
  const monthStart = `${today.slice(0, 8)}01`
  const { data: settings } = await db.from('extension_settings').select('holidays').eq('id', 1).single()
  const holidays: { start: string; end: string }[] = Array.isArray(settings?.holidays) ? settings!.holidays : []
  const isClosed = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0 || holidays.some((h) => h.start && d >= h.start && d <= (h.end || h.start))
  const days: string[] = []
  for (let d = new Date(`${monthStart}T00:00:00Z`); d.toISOString().slice(0, 10) <= today; d.setUTCDate(d.getUTCDate() + 1)) { const s = d.toISOString().slice(0, 10); if (!isClosed(s)) days.push(s) }
  days.reverse()
  const selected = days.includes(day) ? day : today

  const { data: riders } = await db.from('riders').select('id, name').eq('contractor_id', contractorId)
  const riderIds = (riders ?? []).map((r) => r.id as string)
  if (!riderIds.length) return null
  const nameOf = new Map((riders ?? []).map((r) => [r.id as string, r.name as string]))
  const ledger = await computeSheetLedger(db, riderIds, selected, today)

  const fmt = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
  const time = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Indian/Mauritius', weekday: 'short', hour: '2-digit', minute: '2-digit' })
  /** Loaded = the paper. A rider with no saved sheet (or a day before the baseline) keeps the rebuilt figure. */
  const loadedOf = (l: SheetLine) => l.sheet ?? l.loaded
  /** Not delivered: what the paper carried (plus anything handled off the paper) minus what reached a client. */
  const leftOf = (l: SheetLine) => loadedOf(l) + (l.sheet === null ? 0 : l.added) - l.delivered
  const ridersWithRows = riderIds.filter((id) => (ledger.get(id)?.lines.size ?? 0) > 0)

  return (
    <section className="glass-card rounded-xl p-3 space-y-3">
      <div>
        <h3 className="text-sm font-semibold">By day: loaded / delivered / left</h3>
        <p className="text-[11px] text-muted-foreground">Loaded = the sheet printed for that day, unit for unit. Left = loaded minus delivered, with the reason. Back and Out = where the units that went out on the van are now.</p>
      </div>
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {days.map((d) => (
          <Link key={d} href={`?contractor=${contractorId}&day=${d}`} scroll={false} className={cn('shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium', d === selected ? 'border-primary bg-primary/15 text-primary' : 'border-border bg-background text-muted-foreground')}>
            {d === today ? 'Today' : fmt(d)}
          </Link>
        ))}
      </div>
      {ridersWithRows.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">No van loaded for this contractor on {fmt(selected)}.</p>
      ) : ridersWithRows.map((rid) => {
        const d = ledger.get(rid)!
        const m = d.lines
        const sum = (f: (l: SheetLine) => number) => [...m.values()].reduce((t, l) => t + f(l), 0)
        const tot = { loaded: sum(loadedOf), delivered: sum((l) => l.delivered), left: sum((l) => Math.max(0, leftOf(l))), received: sum((l) => l.received), stillOut: sum((l) => l.stillOut), notLoaded: sum((l) => l.notLoaded), removed: sum((l) => l.removed), added: sum((l) => l.added), vanSold: sum((l) => l.vanSold), over: sum((l) => Math.max(0, -leftOf(l))) }
        const stayed = tot.notLoaded + tot.removed
        const follow = [...d.followUp.entries()].filter(([, n]) => n > 0).sort((a, b) => (a[0] === 'UNRESOLVED' ? -1 : b[0] === 'UNRESOLVED' ? 1 : a[0].localeCompare(b[0])))
        const followLabel = (k: string) => (k.startsWith('due ') ? `due ${fmt(k.slice(4))}` : k.startsWith('delivered ') ? `delivered ${fmt(k.slice(10))}` : k === 'UNRESOLVED' ? 'no new date - to resolve' : k)
        // Same order as the paper: most units first, then A-Z; products that were not on the sheet go last.
        const ordered = [...m.entries()].sort((x, y) => loadedOf(y[1]) - loadedOf(x[1]) || x[0].localeCompare(y[0]))
        return (
          <div key={rid} className="space-y-2">
            <div className="space-y-1">
              <p className="text-sm font-semibold">{nameOf.get(rid)} <span className="font-normal text-muted-foreground">· {fmt(selected)}</span></p>
              {d.hasSheet ? (
                <p className="text-[11px] text-muted-foreground">As on the printed sheet: {d.sheetOrders} orders{d.issuedAt ? ` · printed ${time(d.issuedAt)}` : ''}</p>
              ) : (
                <p className="text-[11px] text-amber-500">{selected < SHEET_BASELINE_FROM ? `Days before ${fmt(SHEET_BASELINE_FROM)} are kept as they were closed: rebuilt from the orders, not from the printed sheet.` : 'No printed sheet was saved for this rider on this day - the figures are rebuilt from the orders.'}</p>
              )}
              <p className="text-[11px] text-muted-foreground">Loaded <b className="text-foreground">{tot.loaded}</b> · Delivered <b className="text-emerald-500">{tot.delivered}</b>{tot.vanSold > 0 ? ` (${tot.vanSold} with units already on the van)` : ''}{tot.over > 0 && <> · <span className="font-medium text-red-500">{tot.over} delivered beyond the load</span></>} · Left <b className="text-amber-500">{tot.left}</b> · Received back <b className="text-foreground">{tot.received}</b> · Still out <b className={tot.stillOut ? 'text-red-500' : 'text-foreground'}>{tot.stillOut}</b>{stayed > 0 && <> · <span className="text-amber-500">{stayed} never left the store ({[tot.notLoaded ? `${tot.notLoaded} no stock` : null, tot.removed ? `${tot.removed} delivered by another rider` : null].filter(Boolean).join(', ')})</span></>}{tot.added > 0 && <> · <span className="text-sky-500">{tot.added} handled but not on the sheet</span></>}</p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead className="text-muted-foreground">
                  <tr className="text-left"><th scope="col" className="py-1 pr-2 font-medium">Product</th><th scope="col" className="py-1 px-1 text-right font-medium">Loaded</th><th scope="col" className="py-1 px-1 text-right font-medium">Deliv.</th><th scope="col" className="py-1 px-1 text-right font-medium">Left</th><th scope="col" className="py-1 px-1 font-medium">Why</th><th scope="col" className="py-1 px-1 text-right font-medium">Back</th><th scope="col" className="py-1 pl-1 text-right font-medium">Out</th></tr>
                </thead>
                <tbody>
                  {ordered.map(([product, l]) => {
                    const left = leftOf(l)
                    const why = [l.notLoaded ? `${l.notLoaded} no stock, not loaded` : null, l.removed ? `${l.removed} delivered by another rider` : null, l.moved ? `${l.moved} moved after the print, no result` : null, l.added ? `${l.added} not on the sheet` : null, l.cms ? `${l.cms} CMS` : null, l.postponed ? `${l.postponed} postponed` : null, l.notTaken ? `${l.notTaken} not taken` : null, l.open ? `${l.open} no result` : null, l.vanSold ? `${l.vanSold} sold from van` : null, left < 0 ? `${-left} more delivered than loaded` : null].filter(Boolean).join(', ')
                    return (
                      <tr key={product} className="border-t border-border/40">
                        <td className="py-1 pr-2">{product}</td>
                        <td className="py-1 px-1 text-right font-medium">{loadedOf(l) || ''}</td>
                        <td className="py-1 px-1 text-right text-emerald-500">{l.delivered || ''}</td>
                        <td className={cn('py-1 px-1 text-right font-semibold', left < 0 ? 'text-red-500' : left ? 'text-amber-500' : 'text-muted-foreground')}>{left || '·'}</td>
                        <td className="py-1 px-1 text-muted-foreground">{why}</td>
                        <td className="py-1 px-1 text-right">{l.received || ''}</td>
                        <td className={cn('py-1 pl-1 text-right font-medium', l.stillOut ? 'text-red-500' : '')}>{l.stillOut || ''}</td>
                      </tr>
                    )
                  })}
                </tbody>
                {d.hasSheet && (
                  <tfoot>
                    <tr className="border-t border-border font-semibold">
                      <td className="py-1 pr-2">Total</td>
                      <td className="py-1 px-1 text-right">{tot.loaded}</td>
                      <td className="py-1 px-1 text-right text-emerald-500">{tot.delivered}</td>
                      <td className="py-1 px-1 text-right text-amber-500">{tot.left}</td>
                      <td className="py-1 px-1" />
                      <td className="py-1 px-1 text-right">{tot.received}</td>
                      <td className={cn('py-1 pl-1 text-right', tot.stillOut ? 'text-red-500' : '')}>{tot.stillOut}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            {follow.length > 0 && (
              <p className="text-[11px] text-muted-foreground">
                Units not delivered that day, now:{' '}
                {follow.map(([k, n], i) => <span key={k} className={k === 'UNRESOLVED' ? 'font-semibold text-red-500' : undefined}>{i > 0 ? ' · ' : ''}{n} {followLabel(k)}</span>)}
              </p>
            )}
            {d.heldNoStock > 0 && <p className="text-[11px] text-muted-foreground">{d.heldNoStock} more unit{d.heldNoStock > 1 ? 's were' : ' was'} held back before the print for lack of stock (never on the paper).</p>}
            {d.notes.length > 0 && (
              <details className="rounded-lg border border-border/60 px-2 py-1.5">
                <summary className="cursor-pointer text-[11px] font-medium">Differences from the printed sheet ({d.notes.length})</summary>
                <ul className="mt-1.5 space-y-1 text-[11px]">
                  {d.notes.map((n, i) => (
                    <li key={`${n.orderCode}-${i}`} className="flex flex-wrap gap-x-1.5">
                      <span className={cn('rounded px-1 font-medium', n.kind === 'not_loaded' || n.kind === 'removed' || n.kind === 'moved' ? 'bg-amber-500/15 text-amber-500' : n.kind === 'off_sheet' ? 'bg-muted text-muted-foreground' : 'bg-sky-500/15 text-sky-500')}>{NOTE_LABEL[n.kind]}</span>
                      <span className="font-medium">{n.customer ?? 'Client'}</span>
                      <span className="text-muted-foreground">{n.orderCode}</span>
                      <span>{n.qty} x {n.product}</span>
                      <span className="text-muted-foreground">- {n.text}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )
      })}
    </section>
  )
}
