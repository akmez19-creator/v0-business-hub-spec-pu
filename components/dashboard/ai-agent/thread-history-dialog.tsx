'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { Bot, Flag, History, Megaphone, PackageCheck, PackagePlus, PencilLine, Phone, UserRound } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { HistoryEvent, ThreadHistoryPage } from '@/lib/inbox-ai-agent/thread-history'
import { cn } from '@/lib/utils'
import { DECISION_LABELS, DECISION_TONE, rupees } from './vocabulary'

const fetcher = async (url: string): Promise<ThreadHistoryPage> => {
  const res = await fetch(url, { cache: 'no-store' })
  const body = (await res.json()) as ThreadHistoryPage & { error?: string }
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
  return body
}

const DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Indian/Mauritius' })
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Indian/Mauritius' })
const dayOf = (iso: string) => DAY.format(new Date(iso))
const timeOf = (iso: string) => TIME.format(new Date(iso))

function Event({ event }: { event: HistoryEvent }) {
  const time = <time dateTime={event.at} className="w-12 shrink-0 pt-1 text-[11px] tabular-nums text-muted-foreground">{timeOf(event.at)}</time>
  switch (event.kind) {
    case 'message':
      return (
        <div className={cn('flex gap-3', event.from === 'business' ? 'flex-row-reverse text-right' : null)}>
          {time}
          <div className={cn('max-w-[85%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap break-words', event.from === 'business' ? 'rounded-tr-sm bg-primary/15 text-foreground' : 'rounded-tl-sm bg-muted text-foreground')}>
            {event.text || <em className="text-muted-foreground">{event.attachments ? `${event.attachments} attachment${event.attachments > 1 ? 's' : ''}` : 'no readable text'}</em>}
            {event.text && event.attachments ? <span className="block text-xs text-muted-foreground">+ {event.attachments} attachment{event.attachments > 1 ? 's' : ''}</span> : null}
            {event.note ? <span className="block text-xs text-muted-foreground">{event.note}</span> : null}
          </div>
        </div>
      )
    case 'ad':
      return (
        <div className="flex gap-3">
          {time}
          <p className="flex-1 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs text-foreground">
            <Megaphone className="mr-1 inline h-3.5 w-3.5 text-primary" aria-hidden="true" />
            <span className="font-medium">Clicked ad</span>{event.adName ? <span className="text-muted-foreground"> {event.adName}</span> : null}
            {' → '}
            {event.product
              ? <>
                  <span className="font-medium">{event.product}</span>
                  {event.price !== null ? <> · {rupees(event.price)}{event.setSize > 1 ? ` (Set of ${event.setSize})` : ''}{event.isB1g1 ? ' · Buy 1 Get 1' : ''}</> : <span className="text-amber-600 dark:text-amber-400"> · no price set</span>}
                  {!event.linked ? <span className="text-amber-600 dark:text-amber-400"> · not linked to a catalogue product</span> : null}
                </>
              : <span className="text-amber-600 dark:text-amber-400">no product linked in the Ads hub</span>}
            {event.adStatus && event.adStatus !== 'ACTIVE' ? <span className="text-muted-foreground"> · ad {event.adStatus.toLowerCase()}</span> : null}
          </p>
        </div>
      )
    case 'ai': {
      const tone = DECISION_TONE[event.decision]
      return (
        <div className="flex gap-3">
          {time}
          <div className={cn('flex-1 rounded-lg border px-3 py-2 text-xs', event.decision === 'sent' ? 'border-border' : 'border-dashed border-border')}>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Bot className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
              <span className={cn('inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-medium', tone.chip)}>
                <span className={cn('h-1.5 w-1.5 rounded-full', tone.dot)} aria-hidden="true" />{DECISION_LABELS[event.decision]}
              </span>
              {event.reason ? <span className="font-medium text-foreground/80">{event.reason}</span> : null}
              {event.flagged ? <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400"><Flag className="h-3 w-3" aria-hidden="true" />marked wrong{event.flagNote ? `: ${event.flagNote}` : ''}</span> : null}
            </p>
            {event.detail ? <p className="mt-1 text-muted-foreground">{event.detail}</p> : null}
            {event.reply && event.decision !== 'sent' ? <p className="mt-1.5 whitespace-pre-wrap border-l-2 border-border pl-2 text-muted-foreground">{event.reply}</p> : null}
            {event.deliveryId ? <p className="mt-1 inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400"><PackageCheck className="h-3 w-3" aria-hidden="true" />created the order</p> : null}
          </div>
        </div>
      )
    }
    case 'human':
      return (
        <div className="flex gap-3">
          {time}
          <p className="flex-1 text-xs text-muted-foreground">
            <UserRound className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
            <span className="font-medium text-foreground/80">{event.who}</span> sent a reply
            {event.origin === 'order_link' ? ' (an order link)' : event.origin === 'ai' && !event.editedDraft ? ' (the AI draft as it was)' : event.editedDraft ? ' (edited the AI draft)' : event.origin ? ` (${event.origin})` : ''}
            {event.orderAction && event.orderAction !== 'none' ? ` · order ${event.orderAction}` : ''}
          </p>
        </div>
      )
    case 'order':
      return (
        <div className="flex gap-3">
          {time}
          <p className="flex-1 rounded-lg border border-emerald-600/30 bg-emerald-500/5 px-3 py-2 text-xs text-foreground">
            <PackagePlus className="mr-1 inline h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <span className="font-medium">Order {event.code ?? event.id.slice(0, 8)}</span> by {event.createdBy}: {event.qty} x {event.products} · {rupees(event.amount)}
            {event.locality ? ` · ${event.locality}` : ''} · delivery {event.activeDate ?? event.deliveryDate ?? '?'}
            {event.status ? <span className="text-muted-foreground"> · {event.status}</span> : null}
            {event.salesType && event.salesType !== 'sale' ? <span className="text-muted-foreground"> · {event.salesType}</span> : null}
          </p>
        </div>
      )
    case 'change':
      return (
        <div className="flex gap-3">
          {time}
          <p className="flex-1 text-xs text-muted-foreground">
            <PencilLine className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
            <span className="font-medium text-foreground/80">{event.by}</span> changed {event.field} {event.from ? <>from <span className="text-foreground/80">{event.from}</span> </> : null}to <span className="text-foreground/80">{event.to ?? '-'}</span>
            {event.reason ? ` · ${event.reason}` : ''}
          </p>
        </div>
      )
    case 'call':
      return (
        <div className="flex gap-3">
          {time}
          <p className="flex-1 text-xs text-muted-foreground">
            <Phone className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
            Confirmation call: <span className="font-medium text-foreground/80">{event.outcome}</span>{event.by ? ` by ${event.by}` : ''}{event.note ? ` · ${event.note}` : ''}
          </p>
        </div>
      )
  }
}

export function CaseHistoryButton({ action }: { action: string }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" aria-haspopup="dialog" className="inline-flex min-h-11 items-center gap-2 rounded-xl border bg-card px-4 text-sm font-medium hover:border-teal-600" onClick={() => setOpen(true)}>
      <History size={16} aria-hidden="true"/> Conversation history
    </button>
    {open && <ThreadHistoryDialog actionId={action} customerName={'Case #' + action} open onOpenChange={setOpen}/>}
  </>
}

type Props = { customerName: string | null; open: boolean; onOpenChange: (open: boolean) => void } &
  ({ threadKey: string; actionId?: never } | { actionId: string; threadKey?: never })

export function ThreadHistoryDialog({ threadKey, actionId, customerName, open, onOpenChange }: Props) {
  const [cursor, setCursor] = useState<{ page: number; until: number } | null>(null)
  const params = new URLSearchParams(actionId === undefined ? { history: threadKey } : { historyAction: actionId })
  params.set('historyPage', String(cursor?.page ?? 0))
  if (cursor) params.set('historyUntil', String(cursor.until))
  const { data, error, isLoading } = useSWR(open ? `/api/inbox/ai-agent?${params}` : null, fetcher, { revalidateOnFocus: false })
  const navigate = (page: number) => {
    if (data) setCursor({ page, until: data.until })
  }
  const days: { day: string; events: HistoryEvent[] }[] = []
  for (const event of data?.events ?? []) {
    const day = dayOf(event.at)
    const last = days[days.length - 1]
    if (last && last.day === day) last.events.push(event)
    else days.push({ day, events: [event] })
  }
  const counts = data?.counts

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90dvh] w-[min(100vw-1rem,56rem)] max-w-none flex-col gap-0 p-0">
        <DialogHeader className="border-b border-border px-5 py-4">
          <DialogTitle>{customerName ?? 'Customer'} · Conversation history</DialogTitle>
          <DialogDescription>
            {counts
              ? `${counts.ads} ad click${counts.ads === 1 ? '' : 's'} · ${counts.messages} messages · ${counts.ai} AI decisions · ${counts.human} replies by the team · ${counts.orders} order${counts.orders === 1 ? '' : 's'}${data?.phones.length ? ` · ${data.phones.join(', ')}` : ''}`
              : 'Opening the latest page of messages, AI decisions, team replies, orders and calls.'}
          </DialogDescription>
        </DialogHeader>
        {data && data.pages > 1 && (
          <nav aria-label="Timeline pages" className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-sm">
            <button type="button" className="min-h-11 rounded-lg border px-3 disabled:opacity-40" disabled={data.page === data.pages - 1}
              onClick={() => navigate(data.page + 1)}>Older</button>
            <select aria-label="Choose timeline events" className="min-h-11 min-w-0 max-w-full rounded-lg border bg-background px-2 text-xs tabular-nums"
              value={data.page} onChange={e => navigate(Number(e.target.value))}>
              {Array.from({ length: data.pages }, (_, i) => {
                const end = data.total - i * data.pageSize
                return <option key={i} value={i}>{Math.max(1, end - data.pageSize + 1)}–{end} of {data.total}</option>
              })}
            </select>
            <button type="button" className="min-h-11 rounded-lg border px-3 disabled:opacity-40" disabled={!data.page}
              onClick={() => navigate(data.page - 1)}>Newer</button>
          </nav>
        )}
        <div key={data?.page ?? 'loading'} className="min-h-0 flex-1 overflow-y-auto px-4 py-4 [overflow-wrap:anywhere] sm:px-5">
          {isLoading ? <p className="text-sm text-muted-foreground">Loading conversation events…</p> : null}
          {error ? <p role="alert" className="text-sm text-red-600 dark:text-red-400">Could not load the history. {error.message}</p> : null}
          {error && cursor ? <button type="button" onClick={() => setCursor(null)} className="min-h-11 text-sm underline">Back to latest events</button> : null}
          {data?.gaps.length ? (
            <ul className="mb-4 space-y-1 rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
              {data.gaps.map((gap) => <li key={gap}>{gap}</li>)}
            </ul>
          ) : null}
          {data && !data.events.length ? <p className="text-sm text-muted-foreground">Nothing recorded for this thread.</p> : null}
          {data && data.pages > 1 && <p className="mb-3 text-xs text-muted-foreground" role="status">
            {data.page === 0 ? 'Latest events' : 'Earlier events'} · Oldest first on each page
          </p>}
          <div className="space-y-6">
            {days.map(({ day, events }) => (
              <section key={day} aria-label={day}>
                <h3 className="sticky top-0 z-10 mb-3 w-fit rounded-full border border-border bg-background px-3 py-0.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{day}</h3>
                <ol className="space-y-3">
                  {events.map((event, i) => <li key={`${event.kind}-${event.at}-${i}`}><Event event={event} /></li>)}
                </ol>
              </section>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
