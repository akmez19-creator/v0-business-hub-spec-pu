'use client'

import { useState } from 'react'
import { ArrowRightLeft, BriefcaseBusiness, MessageSquare, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { UnifiedThread } from '@/lib/inbox/unified'
import { jobReviewWaiting } from './inbox-behavior'
import { canSortTurn, jobQueue, needsCustomerList, type SortDestination, type TeamSort } from './lead-sorting'

export function SortLeadButton({ row, display, saved, latestId, disabled, onSave }: {
  row: UnifiedThread
  display: UnifiedThread
  saved: TeamSort | null
  latestId?: string
  disabled: boolean
  onSave: (id: string, target: SortDestination | null) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  if (!canSortTurn(row) || (needsCustomerList(row) && !saved)) return null
  const job = jobQueue(display)
  const check = jobReviewWaiting(display)
  const save = async (destination: SortDestination | null) => {
    if (!latestId || busy || disabled) return
    setBusy(true)
    try { await onSave(latestId, destination) } finally { setBusy(false) }
  }
  const name = row.channel === 'comment' ? 'Job comments' : 'Recruitment'
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="sm" variant="outline" className="shrink-0 gap-1.5 px-2" disabled={!latestId || busy || disabled}
          aria-label={saved ? 'Change or undo team sorting' : 'Sort this message for the team'}>
          <ArrowRightLeft className="size-4" aria-hidden />{busy ? 'Saving…' : saved ? 'Sorted' : 'Sort'}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="z-[70] w-64">
        <DropdownMenuLabel>Sort this message for everyone</DropdownMenuLabel>
        {(!job || check) && !needsCustomerList(row) && <DropdownMenuItem className="min-h-10" onSelect={() => void save('recruitment')}>
          <BriefcaseBusiness /> Move to {name}
        </DropdownMenuItem>}
        {job && <DropdownMenuItem className="min-h-10" onSelect={() => void save('customer')}>
          <MessageSquare /> Move to Customer replies
        </DropdownMenuItem>}
        {saved && <DropdownMenuItem className="min-h-10" onSelect={() => void save(null)}>
          <Undo2 /> Undo team sorting
        </DropdownMenuItem>}
        <p className="px-2 py-1.5 text-xs text-muted-foreground">Keeps the message unanswered. The next message will be sorted automatically.</p>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
