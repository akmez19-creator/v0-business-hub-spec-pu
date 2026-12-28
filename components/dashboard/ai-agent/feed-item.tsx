'use client'

import { useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ArrowRight, Flag, FlagOff, History, MessagesSquare, PackageCheck, PackagePlus, PackageX, Sparkles, Undo2 } from 'lucide-react'
import { ThreadHistoryDialog } from './thread-history-dialog'
import { ThreadAdviceDialog } from './thread-advice-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { HOLD_LABELS, type ActionRow } from '@/lib/inbox-ai-agent/contract'
import { cn } from '@/lib/utils'
import { CHANNEL_LABELS, CHANNEL_SHORT, clockTime, DECISION_LABELS, DECISION_TONE, initials, rupees, timeAgo } from './vocabulary'

function later(fromIso: string | null, toIso: string | null): string {
  if (!fromIso || !toIso) return ''
  const s = Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 1000)
  if (!Number.isFinite(s) || s < 0) return ''
  if (s < 60) return `${s}s later`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m later`
  return `${Math.round(m / 60)}h later`
}

function Bubble({ side, label, muted, children }: { side: 'customer' | 'ai'; label?: string; muted?: boolean; children: React.ReactNode }) {
  return (
    <div className={cn('flex flex-col gap-1', side === 'ai' ? 'items-end pl-8 sm:pl-16' : 'items-start pr-8 sm:pr-16')}>
      {label ? <span className="px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{label}</span> : null}
      <div
        className={cn(
          'max-w-full whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed',
          side === 'customer' ? 'rounded-tl-sm bg-muted text-foreground' : 'rounded-tr-sm border border-border bg-card text-foreground',
          muted ? 'border-dashed text-muted-foreground' : null,
        )}
      >
        {children}
      </div>
    </div>
  )
}

function Clamped({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const long = text.length > 320 || text.split('\n').length > 5
  return (
    <>
      <span className={cn(!open && long ? 'line-clamp-5' : null)}>{text}</span>
      {long ? (
        <button type="button" onClick={() => setOpen((v) => !v)} className="mt-1 block text-xs font-medium text-muted-foreground underline-offset-2 hover:underline">
          {open ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </>
  )
}

export function FeedItem({ row, now, onFlag, onResume }: {
  row: ActionRow
  now: number
  onFlag: (row: ActionRow, note: string | null) => Promise<void>
  onResume: (threadKey: string) => Promise<void>
}) {
  const pathname = usePathname()
  const canCompare = pathname === '/dashboard/mega-ai' &&
    row.channel !== 'comment' && row.decision !== 'pending' && !!row.customerText?.trim() &&
    Number.isSafeInteger(row.id) && row.id > 0
  const [flagOpen, setFlagOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [adviceOpen, setAdviceOpen] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const tone = DECISION_TONE[row.decision]
  const decidedAt = row.decidedAt ?? row.createdAt
  const f = row.followup
  const aiOrder = row.assist?.order ?? null
  const missing = row.assist?.missing ?? []

  const submitFlag = async () => {
    setBusy(true)
    try { await onFlag(row, note.trim() || null); setFlagOpen(false); setNote('') } finally { setBusy(false) }
  }
  const unflag = async () => {
    setBusy(true)
    try { await onFlag(row, null) } finally { setBusy(false) }
  }
  const resume = async () => {
    setBusy(true)
    try { await onResume(row.threadKey) } finally { setBusy(false) }
  }

  return (
    <li className={cn('rounded-lg border bg-card/60 p-4 transition-colors', row.flaggedAt ? 'border-red-500/50' : 'border-border')} id={`action-${row.id}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground" aria-hidden="true">
            {initials(row.customerName)}
            <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full border border-card bg-foreground text-[9px] font-bold text-background" title={CHANNEL_LABELS[row.channel]}>
              {CHANNEL_SHORT[row.channel]}
            </span>
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-foreground">{row.customerName ?? 'Unknown customer'}</p>
            <p className="truncate text-xs text-muted-foreground">
              <span className="font-medium text-foreground/80">{row.business}</span>
              <span aria-hidden="true"> · </span>{CHANNEL_LABELS[row.channel]}
              <span aria-hidden="true"> · </span><time dateTime={decidedAt} title={decidedAt}>{clockTime(decidedAt)}</time>
              <span aria-hidden="true"> · </span>{timeAgo(decidedAt, now)}
            </p>
          </div>
        </div>
        <span className={cn('inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium', tone.chip)}>
          <span className={cn('h-1.5 w-1.5 rounded-full', tone.dot)} aria-hidden="true" />
          {DECISION_LABELS[row.decision]}
        </span>
      </div>

      <div className="mt-4 space-y-3">
        {row.customerText ? (
          <Bubble side="customer"><Clamped text={row.customerText} /></Bubble>
        ) : (
          <Bubble side="customer" muted>No readable text - a photo, voice note or reaction.</Bubble>
        )}
        {row.replyText ? (
          <Bubble side="ai" label={row.decision === 'sent' ? 'AI Agent' : row.decision === 'watched' ? 'Would have sent' : 'Draft, not sent'} muted={row.decision !== 'sent'}>
            <Clamped text={row.replyText} />
          </Bubble>
        ) : null}
      </div>

      <div className="mt-4 space-y-1.5 text-xs">
        {row.decision === 'held' || row.decision === 'failed' ? (
          <p className={cn('flex flex-wrap items-baseline gap-x-1.5', tone.text)}>
            <span className="font-semibold">{row.decision === 'held' ? 'Held' : 'Failed'}{row.reason ? ` · ${HOLD_LABELS[row.reason]}` : ''}</span>
            {row.reasonDetail ? <span className="text-muted-foreground">{row.reasonDetail}</span> : null}
          </p>
        ) : null}

        {row.order ? (
          <p className="flex flex-wrap items-center gap-x-1.5 text-foreground">
            {row.deliveryId ? <PackageCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" /> : <PackagePlus className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />}
            <span className="font-medium">{row.deliveryId ? 'Order created' : row.decision === 'watched' ? 'Would create order' : 'Order planned'}</span>
            <span className="text-muted-foreground">
              {row.order.qty} x {row.order.products} · {rupees(row.order.amount)} · {row.order.region} · {row.order.deliveryDate}
              {row.order.contact1 ? ` · ${row.order.contact1}` : ''}
            </span>
          </p>
        ) : aiOrder && (row.decision === 'held' || row.decision === 'watched') ? (
          <p className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground">
            <PackageX className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="font-medium text-foreground/80">AI read</span>
            <span>
              {aiOrder.productName || 'no product'}{aiOrder.qty ? ` x${aiOrder.qty}` : ''} · {aiOrder.region || <em className="not-italic text-amber-600 dark:text-amber-400">no place</em>} · {aiOrder.contact1 || <em className="not-italic text-amber-600 dark:text-amber-400">no number</em>}
              {missing.length ? <> · missing {missing.join(', ')}</> : null}
            </span>
          </p>
        ) : null}

        {f?.customerRepliedAt || f?.agentSteppedInAt ? (
          <div className="flex flex-col gap-1 text-muted-foreground">
            {f.customerRepliedAt ? (
              <p className="flex items-center gap-1.5"><ArrowRight className="h-3 w-3" aria-hidden="true" />Customer replied {later(decidedAt, f.customerRepliedAt)}</p>
            ) : null}
            {f.agentSteppedInAt ? (
              <div>
                <p className="flex flex-wrap items-center gap-x-1.5">
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  <span className="font-medium text-foreground/80">{f.agentName ?? 'An agent'}</span> {row.decision === 'sent' ? 'stepped in' : 'answered'} {later(decidedAt, f.agentSteppedInAt)}
                  {f.sameAsAi === true ? <span className="text-emerald-600 dark:text-emerald-400">· said the same as the AI</span> : null}
                  {f.sameAsAi === false ? <span className="text-amber-600 dark:text-amber-400">· different reply{f.similarity !== null ? ` (${f.similarity}% overlap)` : ''}</span> : null}
                  {f.agentOrderAction ? <span>· {f.agentOrderAction === 'created' ? 'created the order' : `order ${f.agentOrderAction}`}</span> : null}
                </p>
                {f.agentText ? (
                  <details className="mt-1">
                    <summary className="cursor-pointer select-none text-xs underline-offset-2 hover:underline">What they sent</summary>
                    <p className="mt-1 whitespace-pre-wrap rounded-md border border-border bg-background/60 px-3 py-2 text-foreground">{f.agentText}</p>
                  </details>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {row.flaggedAt ? (
          <p className="flex flex-wrap items-center gap-x-1.5 text-red-600 dark:text-red-400">
            <Flag className="h-3 w-3" aria-hidden="true" />
            <span className="font-medium">Marked wrong</span> {timeAgo(row.flaggedAt, now)} · the AI leaves this customer to the team
            {row.flagNote ? <span className="text-muted-foreground">· {row.flagNote}</span> : null}
          </p>
        ) : null}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <Button variant="outline" size="sm" onClick={() => setHistoryOpen(true)}>
          <History className="h-3.5 w-3.5" aria-hidden="true" />Conversation history
        </Button>
        <Button variant="outline" size="sm" onClick={() => setAdviceOpen(true)} className="mr-auto">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />What do we do?
        </Button>
        {canCompare ? (
          <Button variant="outline" size="sm" asChild>
            <Link prefetch={false} href={`/dashboard/mega-ai?view=case&action=${row.id}`}>Compare replies</Link>
          </Button>
        ) : null}
        <Button variant="ghost" size="sm" asChild>
          <Link href={`/dashboard/inbox?thread=${encodeURIComponent(row.threadKey)}`} target="_blank" rel="noopener">
            <MessagesSquare className="h-3.5 w-3.5" aria-hidden="true" />Lead Desk
          </Link>
        </Button>
        {row.flaggedAt ? (
          <>
            <Button variant="ghost" size="sm" onClick={unflag} disabled={busy}><FlagOff className="h-3.5 w-3.5" aria-hidden="true" />Not wrong after all</Button>
            <Button variant="outline" size="sm" onClick={resume} disabled={busy}><Undo2 className="h-3.5 w-3.5" aria-hidden="true" />Let the AI resume here</Button>
          </>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => setFlagOpen(true)} disabled={busy} className="text-muted-foreground hover:text-red-600 dark:hover:text-red-400">
            <Flag className="h-3.5 w-3.5" aria-hidden="true" />Wrong
          </Button>
        )}
      </div>

      {historyOpen ? <ThreadHistoryDialog threadKey={row.threadKey} customerName={row.customerName} open={historyOpen} onOpenChange={setHistoryOpen} /> : null}
      {adviceOpen ? <ThreadAdviceDialog threadKey={row.threadKey} customerName={row.customerName} open={adviceOpen} onOpenChange={setAdviceOpen} /> : null}

      <Dialog open={flagOpen} onOpenChange={setFlagOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark this decision wrong</DialogTitle>
            <DialogDescription>
              The AI stops touching {row.customerName ?? 'this customer'} until someone lets it resume. Say what it should have done - the note is kept with the row.
            </DialogDescription>
          </DialogHeader>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. She asked for the size, not a confirmation" rows={3} maxLength={500} />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setFlagOpen(false)} disabled={busy}>Cancel</Button>
            <Button variant="destructive" onClick={submitFlag} disabled={busy}>Mark wrong and pause</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </li>
  )
}
