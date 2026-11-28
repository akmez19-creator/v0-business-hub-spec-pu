'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { format, formatDistanceToNowStrict } from 'date-fns'
import { ChevronDown, Loader2, Phone, PhoneMissed, PhoneOff, PhoneForwarded, PackageCheck, UserX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { CALL_OUTCOMES, CALL_OUTCOME_LABEL, MAX_CALL_ATTEMPTS, displayPhone, telHref, type CallBrief, type CallOutcome, type CallRecord } from '@/lib/inbox/call-list'
import { readInbox } from './inbox-session'

const OUTCOME_HINT: Record<CallOutcome, string> = {
  ordered: 'They confirmed on the phone - book it in Quick order',
  callback: 'They asked to be called again; back on the list in 3 h',
  'no-answer': `Rang out; back on the list tomorrow (up to ${MAX_CALL_ATTEMPTS} tries)`,
  'not-interested': 'They declined; off the list until they write again',
  'wrong-number': 'Not the customer; off the list',
}

function OutcomeIcon({ outcome, className }: { outcome: CallOutcome; className?: string }) {
  const Icon = outcome === 'ordered' ? PackageCheck : outcome === 'callback' ? PhoneForwarded : outcome === 'no-answer' ? PhoneMissed : outcome === 'not-interested' ? UserX : PhoneOff
  return <Icon className={className} aria-hidden="true" />
}

export function callSummary(call: CallRecord): string {
  const who = call.calledByName ? ` by ${call.calledByName.split(' ')[0]}` : ''
  const when = format(new Date(call.calledAt), 'd MMM HH:mm')
  const tries = call.outcome === 'no-answer' ? ` · try ${call.attempts}/${MAX_CALL_ATTEMPTS}` : ''
  const retry = call.retryAt && Date.parse(call.retryAt) > Date.now() ? ` · again in ${formatDistanceToNowStrict(new Date(call.retryAt))}` : ''
  return `Called · ${CALL_OUTCOME_LABEL[call.outcome]}${tries} · ${when}${who}${retry}`
}

/**
 * Tap-to-dial from the agent's own phone, then log how it went. The AI brief
 * (two lines on what the chat was about) loads when the menu opens so the
 * agent reads it before dialling.
 */
export function CallButton({ threadKey, waId, call, onOutcome }: {
  threadKey: string
  waId: string
  call: CallRecord | null | undefined
  onOutcome: (outcome: CallOutcome | null) => Promise<void> | void
}) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState<CallOutcome | 'clear' | null>(null)
  const href = telHref(waId)
  const { data, error, isLoading } = useSWR<{ brief?: CallBrief }>(open ? `/api/inbox/calls/brief?key=${encodeURIComponent(threadKey)}` : null, readInbox, { revalidateOnFocus: false, dedupingInterval: 60_000, shouldRetryOnError: false })
  if (!href) return null

  const record = async (outcome: CallOutcome | null) => {
    setSaving(outcome ?? 'clear')
    try { await onOutcome(outcome) } finally { setSaving(null) }
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant={call ? 'secondary' : 'outline'} className={`h-7 gap-1.5 text-xs ${call ? '' : 'border-emerald-500/40 text-emerald-500 hover:text-emerald-500'}`} title={call ? callSummary(call) : `Call ${displayPhone(waId)} from your phone`}>
          {call ? <OutcomeIcon outcome={call.outcome} className="h-3.5 w-3.5" /> : <Phone className="h-3.5 w-3.5" aria-hidden="true" />}
          {call ? CALL_OUTCOME_LABEL[call.outcome] : 'Call'}
          <ChevronDown className="h-3 w-3 opacity-60" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuLabel className="space-y-1.5">
          <a href={href} className="flex items-center gap-2 rounded-md bg-emerald-500/10 px-2.5 py-2 text-sm font-medium text-emerald-500 hover:bg-emerald-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Phone className="h-4 w-4" aria-hidden="true" />
            Call {displayPhone(waId)}
            <span className="ml-auto text-[11px] font-normal text-emerald-500/80">opens your phone app</span>
          </a>
          <p className="text-xs font-normal text-muted-foreground">
            {isLoading ? <span className="flex items-center gap-1.5"><Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />Reading the chat...</span>
              : data?.brief ? <>{data.brief.brief}{data.brief.facts.previousOrders > 0 ? ` Ordered ${data.brief.facts.previousOrders}x before.` : ''}</>
              : error ? `Brief unavailable (${error instanceof Error ? error.message : 'error'}) - read the chat above.` : null}
          </p>
          {call ? <p className="text-xs font-normal text-muted-foreground">{callSummary(call)}</p> : null}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">How did the call go?</DropdownMenuLabel>
        {CALL_OUTCOMES.map((outcome) => (
          <DropdownMenuItem key={outcome} onSelect={(e) => { e.preventDefault(); void record(outcome).then(() => setOpen(false)) }} disabled={saving !== null} className="flex-col items-start gap-0.5" role="menuitemradio" aria-checked={call?.outcome === outcome}>
            <span className="flex items-center gap-2 text-sm">
              {saving === outcome ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <OutcomeIcon outcome={outcome} className="h-3.5 w-3.5" />}
              {CALL_OUTCOME_LABEL[outcome]}{call?.outcome === outcome ? <span className="text-xs text-muted-foreground">· current</span> : null}
            </span>
            <span className="text-xs text-muted-foreground">{OUTCOME_HINT[outcome]}</span>
          </DropdownMenuItem>
        ))}
        {call ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={(e) => { e.preventDefault(); void record(null).then(() => setOpen(false)) }} disabled={saving !== null}>Clear the call record</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
