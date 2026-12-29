import Link from 'next/link'
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, HandCoins } from 'lucide-react'
import type { ContractorPay, PayWeekDue } from '@/lib/rider-pay'
import { cn } from '@/lib/utils'
import { RiderPayExport } from './rider-pay-export'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const rs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`
const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
const deliveries = (n: number) => count(n, 'delivery', 'deliveries')
const utc = (day: string) => new Date(`${day}T00:00:00Z`)
const addDays = (day: string, n: number) => new Date(utc(day).getTime() + n * 86400000).toISOString().slice(0, 10)
const shortDate = (day: string) => `${utc(day).getUTCDate()} ${MONTHS[utc(day).getUTCMonth()]}`
const dayLabel = (day: string) => `${WEEKDAYS[utc(day).getUTCDay()]} ${shortDate(day)}`
/** Monday to Saturday, the pay week. "10 - 14 Nov" style when both ends are in one month. */
const weekLabel = (monday: string) => {
  const sat = addDays(monday, 5)
  return utc(monday).getUTCMonth() === utc(sat).getUTCMonth() ? `${utc(monday).getUTCDate()} - ${shortDate(sat)}` : `${shortDate(monday)} - ${shortDate(sat)}`
}

/** "27 orders delivered. Not paid separately: 1 same client, same day." for the week. */
function weekNote(w: PayWeekDue): string | null {
  return w.orders === w.deliveries ? null : `${count(w.orders, 'order', 'orders')} delivered; ${w.orders - w.deliveries} not paid separately (same client same day, exchange, etc.).`
}

function WeekDays({ c, w }: { c: ContractorPay; w: PayWeekDue }) {
  return (
    <table className="w-full text-sm tabular-nums">
      <caption className="sr-only">{`${c.name}, week ${weekLabel(w.monday)}: deliveries and amount per day`}</caption>
      <thead>
        <tr className="text-[11px] text-muted-foreground">
          <th scope="col" className="py-1 text-left font-medium">Day</th>
          <th scope="col" className="py-1 text-right font-medium">Orders</th>
          <th scope="col" className="py-1 text-right font-medium">Paid del.</th>
          <th scope="col" className="py-1 text-right font-medium">Amount</th>
        </tr>
      </thead>
      <tbody>
        {w.days.map((d) => (
          <tr key={d.day} className="border-t border-border">
            <th scope="row" className="py-1.5 text-left font-normal">{dayLabel(d.day)}</th>
            <td className="py-1.5 text-right text-muted-foreground">{d.orders}</td>
            <td className="py-1.5 text-right">{d.deliveries}</td>
            <td className="py-1.5 text-right">{rs(d.deliveries * c.rate)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function AllWeeks({ c, week }: { c: ContractorPay; week: string }) {
  return (
    <table className="w-full text-sm tabular-nums">
      <caption className="sr-only">{`${c.name}: every pay week, what it is worth, what was paid and what is left`}</caption>
      <thead>
        <tr className="text-[11px] text-muted-foreground">
          <th scope="col" className="py-1 text-left font-medium">Week</th>
          <th scope="col" className="py-1 text-right font-medium">Del.</th>
          <th scope="col" className="py-1 text-right font-medium">Amount</th>
          <th scope="col" className="py-1 text-right font-medium">Paid</th>
          <th scope="col" className="py-1 text-right font-medium">To pay</th>
        </tr>
      </thead>
      <tbody>
        {c.payWeeks.map((w) => (
          <tr key={w.monday} className={cn('border-t border-border', w.monday === week && 'font-semibold')}>
            <th scope="row" className="py-1.5 text-left font-[inherit]">{weekLabel(w.monday)}</th>
            <td className="py-1.5 text-right">{w.deliveries}</td>
            <td className="py-1.5 text-right">{rs(w.value)}</td>
            <td className="py-1.5 text-right text-emerald-500">{w.paid > 0 ? rs(w.paid) : '-'}</td>
            <td className={cn('py-1.5 text-right', w.toPay > 0 && 'text-amber-500')}>{w.toPay > 0 ? rs(w.toPay) : 'Paid'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function RiderCard({ c, week }: { c: ContractorPay; week: string }) {
  const w = c.payWeeks.find((x) => x.monday === week)
  const fixed = c.salary > 0
  const earlier = c.payWeeks.filter((x) => x.monday < week).reduce((n, x) => n + x.toPay, 0)
  const note = w ? weekNote(w) : null
  const weekPaid = !!w && !fixed && w.toPay === 0
  return (
    <li>
      <details className="group glass-card rounded-xl">
        <summary className="flex cursor-pointer list-none items-center gap-3 rounded-xl p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="truncate font-semibold">{c.name}</p>
            <p className="text-xs text-muted-foreground tabular-nums">
              {w ? `${deliveries(w.deliveries)} x Rs ${c.rate} = ${rs(w.value)}` : 'No deliveries this week'}
            </p>
            {note && <p className="text-[11px] text-muted-foreground text-pretty">{note}</p>}
            {earlier > 0 && <p className="text-[11px] text-amber-500">Earlier weeks still unpaid: {rs(earlier)}</p>}
            {fixed && <p className="text-[11px] text-muted-foreground">Fixed salary {rs(c.salary)} a month: settled by month, not by week.</p>}
            {c.rateMissing && (
              <p className="flex items-start gap-1 text-[11px] text-amber-500 text-pretty">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                No rate is saved for him. Counted at the standard Rs {c.rate}; an admin must confirm his rate.
              </p>
            )}
          </div>
          <div className="shrink-0 text-right">
            {weekPaid ? (
              <p className="flex items-center justify-end gap-1 text-lg font-semibold text-emerald-500"><CheckCircle2 className="h-4 w-4" aria-hidden="true" />Paid</p>
            ) : (
              <p className={cn('text-lg font-semibold tabular-nums', w && w.toPay > 0 ? 'text-amber-500' : 'text-muted-foreground')}>{rs(w?.toPay ?? 0)}</p>
            )}
            <p className="text-[11px] text-muted-foreground">{w && w.paid > 0 && w.toPay > 0 ? `paid ${rs(w.paid)} of ${rs(w.value)}` : weekPaid ? rs(w!.value) : 'for this week'}</p>
          </div>
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="space-y-4 border-t border-border px-3 pb-3 pt-3">
          <section aria-label={`Days of the week ${weekLabel(week)}`} className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Week {weekLabel(week)}</h3>
              <RiderPayExport key={week} contractor={{ contractorId: c.contractorId, name: c.name }} week={week} />
            </div>
            {w && <WeekDays c={c} w={w} />}
          </section>
          <section aria-label="Every week" className="space-y-1">
            <h3 className="text-sm font-semibold">Every week since the start</h3>
            <AllWeeks c={c} week={week} />
            <p className="text-[11px] text-muted-foreground">Payments are set against the oldest unpaid week first.</p>
          </section>
        </div>
      </details>
    </li>
  )
}

export function RiderPayContent({ contractors, weeks, week, currentMonday, liveFrom, lastDay, unattributed }: {
  contractors: ContractorPay[]
  /** Mondays of the weeks with deliveries, newest first. */
  weeks: string[]
  week: string
  currentMonday: string
  liveFrom: string
  lastDay: string | null
  unattributed: number
}) {
  const at = weeks.indexOf(week)
  const older = at >= 0 ? weeks[at + 1] : undefined
  const newer = at > 0 ? weeks[at - 1] : undefined
  const weekOf = (c: ContractorPay) => c.payWeeks.find((w) => w.monday === week)
  const shown = contractors
    .filter((c) => weekOf(c) || c.payWeeks.some((w) => w.monday < week && w.toPay > 0))
    .sort((a, b) => (weekOf(b)?.toPay ?? 0) - (weekOf(a)?.toPay ?? 0) || (weekOf(b)?.value ?? 0) - (weekOf(a)?.value ?? 0) || a.name.localeCompare(b.name))
  const sum = (pick: (w: PayWeekDue) => number) => contractors.reduce((n, c) => n + (weekOf(c) ? pick(weekOf(c)!) : 0), 0)
  const earlier = contractors.reduce((n, c) => n + c.payWeeks.filter((w) => w.monday < week).reduce((m, w) => m + w.toPay, 0), 0)
  const running = week >= currentMonday
  const navLink = 'inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

  return (
    <div className="px-3 pt-3 pb-28 space-y-3">
      <header className="glass-card rounded-xl p-4 space-y-3">
        <div className="space-y-1">
          <h1 className="flex items-center gap-2 text-lg font-semibold"><HandCoins className="h-5 w-5 text-primary" aria-hidden="true" />Rider pay</h1>
          <p className="text-sm text-muted-foreground text-pretty max-w-2xl">
            Riders are paid by the week, Monday to Saturday. One paid delivery per client per day; exchanges, trade-ins,
            drop-offs, refunds and free items are not paid. Counted since {shortDate(liveFrom)}. Tap a rider for his days and every week.
          </p>
        </div>

        <nav aria-label="Pay week" className="flex items-center gap-2">
          {older ? <Link href={`?view=week&week=${older}`} className={navLink} aria-label={`Previous week, ${weekLabel(older)}`}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></Link> : <span className={cn(navLink, 'opacity-30')} aria-hidden="true"><ChevronLeft className="h-4 w-4" /></span>}
          <div className="min-w-0 flex-1 text-center">
            <p className="text-base font-semibold">Week {weekLabel(week)}</p>
            <p className="text-[11px] text-muted-foreground">{running ? `This week is still running${lastDay ? ` - results up to ${dayLabel(lastDay)}` : ''}` : 'Week closed'}</p>
          </div>
          {newer ? <Link href={`?view=week&week=${newer}`} className={navLink} aria-label={`Next week, ${weekLabel(newer)}`}><ChevronRight className="h-4 w-4" aria-hidden="true" /></Link> : <span className={cn(navLink, 'opacity-30')} aria-hidden="true"><ChevronRight className="h-4 w-4" /></span>}
        </nav>

        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2">
            <dt className="text-xs text-amber-500">To pay for this week</dt>
            <dd className="text-lg font-semibold tabular-nums text-amber-500">{rs(sum((w) => w.toPay))}</dd>
          </div>
          <div className="rounded-lg border border-border px-3 py-2">
            <dt className="text-xs text-muted-foreground">Paid deliveries</dt>
            <dd className="text-lg font-semibold tabular-nums">{sum((w) => w.deliveries).toLocaleString('en-US')}</dd>
          </div>
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2">
            <dt className="text-xs text-emerald-500">Already paid</dt>
            <dd className="text-lg font-semibold tabular-nums text-emerald-500">{rs(sum((w) => w.paid))}</dd>
          </div>
          <div className="rounded-lg border border-border px-3 py-2">
            <dt className="text-xs text-muted-foreground">Earlier weeks unpaid</dt>
            <dd className={cn('text-lg font-semibold tabular-nums', earlier > 0 && 'text-amber-500')}>{rs(earlier)}</dd>
          </div>
        </dl>
        {unattributed > 0 && (
          <p className="flex items-start gap-1.5 text-sm text-amber-500 text-pretty">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {count(unattributed, 'delivered order has', 'delivered orders have')} no rider or contractor and {unattributed === 1 ? 'is' : 'are'} not counted here.
          </p>
        )}
        {shown.length > 0 && (
          <RiderPayExport key={week} week={week} contractors={shown.map(({ contractorId, name }) => ({ contractorId, name }))} />
        )}
      </header>

      {shown.length === 0 ? (
        <p className="glass-card rounded-xl p-6 text-center text-sm text-muted-foreground">No deliveries in this week.</p>
      ) : (
        <ul className="space-y-2" aria-label={`Riders, week ${weekLabel(week)}`}>
          {shown.map((c) => <RiderCard key={c.contractorId} c={c} week={week} />)}
        </ul>
      )}

      <p className="px-1 text-xs text-muted-foreground text-pretty">
        Payments are recorded with Pay &amp; settle under All together (or by an admin in Finance, Payments), and are set against the oldest unpaid week first.
      </p>
    </div>
  )
}
