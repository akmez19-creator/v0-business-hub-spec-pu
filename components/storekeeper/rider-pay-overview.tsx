import Link from 'next/link'
import { AlertTriangle, HandCoins } from 'lucide-react'
import { handoverAmounts, monthPay, type ContractorPay } from '@/lib/rider-pay'
import { cn } from '@/lib/utils'
import { PaySettleButton } from './pay-settle-button'
import { RiderPayExport } from './rider-pay-export'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const rs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`
const utc = (day: string) => new Date(`${day}T00:00:00Z`)
const shortDate = (day: string) => `${utc(day).getUTCDate()} ${MONTHS[utc(day).getUTCMonth()]}`
const saturday = (monday: string) => new Date(utc(monday).getTime() + 5 * 86400000).toISOString().slice(0, 10)

export type DuesLine = { cash: number; juice: number; settled: number; due: number }
export type SettlementLine = { id: string; name: string; at: string; gross: number; deducted: number; handedOver: number; through: string; note: string | null; by: string | null }

export function RiderPayOverview({ contractors, dues, throughMonday, throughLabel: label, settlements }: {
  /** Shown instead of "Sat <date>" (e.g. "today" when the running week is paid too). */
  throughLabel?: string
  contractors: ContractorPay[]
  dues: Record<string, DuesLine>
  /** Last closed pay week: "pay up to" covers every unpaid week up to its Saturday. */
  throughMonday: string
  settlements: SettlementLine[]
}) {
  const throughLabel = label ?? `Sat ${shortDate(saturday(throughMonday))}`
  const nextMonday = new Date(utc(throughMonday).getTime() + 7 * 86400000).toISOString().slice(0, 10)
  const rows = contractors.map((c) => {
    const d = dues[c.contractorId] ?? { cash: 0, juice: 0, settled: 0, due: 0 }
    return { c, d, ...handoverAmounts(c, throughMonday, d.due) }
  }).filter((r) => r.owed > 0 || r.running > 0 || r.d.due > 0)
    .sort((a, b) => b.handOver - a.handOver || b.d.due - a.d.due || a.c.name.localeCompare(b.c.name))
  const total = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + pick(r), 0)

  return (
    <div className="flex flex-col gap-3">
      <section aria-labelledby="all-pay-title" className="glass-card flex flex-col gap-3 rounded-xl p-4">
        <div className="flex flex-col gap-1">
          <h2 id="all-pay-title" className="text-base font-semibold">Everyone, up to {throughLabel}</h2>
          <p className="text-sm leading-relaxed text-muted-foreground text-pretty">
            Pay still owed for every closed week, his shortages still due (cash the store counted short + Juice never sent), and what to hand over once they are taken off. Pay &amp; settle records the payout and clears those shortages in one step. Every delivery up to today is paid, the week still running included; each card shows how his Earnings months add up to it.
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2">
            <dt className="text-xs text-amber-500">Pay owed</dt>
            <dd className="text-lg font-semibold tabular-nums text-amber-500">{rs(total((r) => r.owed))}</dd>
          </div>
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2">
            <dt className="text-xs text-red-500">Shortages taken off</dt>
            <dd className="text-lg font-semibold tabular-nums text-red-500">{rs(total((r) => r.deducted))}</dd>
          </div>
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2">
            <dt className="text-xs text-emerald-500">To hand over</dt>
            <dd className="text-lg font-semibold tabular-nums text-emerald-500">{rs(total((r) => r.handOver))}</dd>
          </div>
          <div className="rounded-lg border border-border px-3 py-2">
            <dt className="text-xs text-muted-foreground">Shortages left after</dt>
            <dd className={cn('text-lg font-semibold tabular-nums', total((r) => r.left) > 0 && 'text-red-500')}>{rs(total((r) => r.left))}</dd>
          </div>
        </dl>
        {contractors.length > 0 && (
          <RiderPayExport contractors={contractors.map(({ contractorId, name }) => ({ contractorId, name }))} />
        )}
      </section>

      {rows.length === 0 ? (
        <p className="glass-card rounded-xl p-6 text-center text-sm text-muted-foreground">Nothing owed and no shortage due.</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label="Contractors">
          {rows.map(({ c, owed, running, d, deducted, handOver, left }) => (
            <li key={c.contractorId} className="glass-card flex flex-col gap-2 rounded-xl p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p className="truncate font-semibold">{c.name}</p>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {c.salary > 0 ? `Fixed salary ${rs(c.salary)} a month - settled by month in Finance` : `Rs ${c.rate} a delivery`}
                    {running > 0 ? ` · this week so far ${rs(running)}` : ''}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-lg font-semibold tabular-nums text-emerald-500">{rs(handOver)}</p>
                  <p className="text-[11px] text-muted-foreground">to hand over</p>
                </div>
              </div>
              <dl className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                <div className="flex flex-col"><dt className="text-muted-foreground">Pay owed</dt><dd className="text-sm font-medium">{rs(owed)}</dd></div>
                <div className="flex flex-col">
                  <dt className="text-muted-foreground">Shortages due</dt>
                  <dd className={cn('text-sm font-medium', d.due > 0 && 'text-red-500')}>{rs(d.due)}</dd>
                  {d.due > 0 && <dd className="text-[11px] text-muted-foreground">Cash {rs(d.cash)} · Juice {rs(d.juice)}{d.settled > 0 ? ` · settled ${rs(d.settled)}` : ''}</dd>}
                </div>
                <div className="flex flex-col"><dt className="text-muted-foreground">Taken off</dt><dd className={cn('text-sm font-medium', deducted > 0 && 'text-red-500')}>{deducted > 0 ? `-${rs(deducted)}` : rs(0)}</dd></div>
              </dl>
              {c.salary === 0 && (
                <p className="rounded-lg bg-muted/40 px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground tabular-nums text-pretty">
                  {/* Same months as his Earnings page; the pay week (Mon-Sat) cuts them differently, so the sum is shown. */}
                  Earned {[...c.months].reverse().map((m) => `${MONTHS[Number(m.month.slice(5)) - 1]} ${rs(monthPay(c, m.month).earned)}`).join(' + ')}
                  {c.paidOut > 0 ? ` - paid ${rs(c.paidOut)}` : ''} = {rs(owed + running)} still to pay: {rs(owed)} for the weeks up to {throughLabel}
                  {running > 0 ? ` + ${rs(running)} this week (from Mon ${shortDate(nextMonday)}, paid next time)` : ''}.
                </p>
              )}
              {left > 0 && (
                <p className="flex items-start gap-1 text-[11px] text-red-500 text-pretty">
                  <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                  {owed > 0 ? `${rs(left)} of shortages is more than his pay and stays due.` : `No pay owed up to ${throughLabel}: ${rs(left)} stays due.`}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <RiderPayExport contractor={{ contractorId: c.contractorId, name: c.name }} />
                {d.due > 0 && <Link href={`/dashboard/storekeeper/shortages?c=${c.contractorId}`} className="text-xs text-red-500 underline">See his shortage days</Link>}
                {c.salary > 0 ? null : <PaySettleButton contractorId={c.contractorId} name={c.name} throughMonday={throughMonday} throughLabel={throughLabel} gross={owed} due={d.due} />}
              </div>
            </li>
          ))}
        </ul>
      )}

      {settlements.length > 0 && (
        <section aria-labelledby="settled-title" className="glass-card flex flex-col gap-2 rounded-xl p-3">
          <h2 id="settled-title" className="flex items-center gap-1.5 px-1 text-sm font-semibold"><HandCoins className="size-4 text-primary" aria-hidden="true" />Recent payouts from here</h2>
          <ul className="flex flex-col divide-y divide-border text-xs">
            {settlements.map((s) => (
              <li key={s.id} className="flex items-start justify-between gap-3 py-2">
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium">{s.name}</span>
                  <span className="text-muted-foreground">{shortDate(s.at.slice(0, 10))} · up to {shortDate(s.through)}{s.by ? ` · by ${s.by}` : ''}{s.note ? ` · ${s.note}` : ''}</span>
                </span>
                <span className="flex shrink-0 flex-col items-end tabular-nums">
                  <span className="font-semibold text-emerald-500">{rs(s.handedOver)} handed</span>
                  <span className="text-muted-foreground">{rs(s.gross)} pay{s.deducted > 0 ? ` - ${rs(s.deducted)} shortages` : ''}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
