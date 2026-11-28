'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { CheckCircle2, Loader2, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'

/** One card's send, or a whole plan item - an action by index, or the coaching lines (the server works out the sends it covers). */
export type SolveTarget = { ids: number[] } | { reportId: number; action: number | 'coaching' }

type Props = {
  target: SolveTarget
  solved: boolean
  /** Button text while open, e.g. "Mark solved" or "Mark solved · 52 sends". */
  label?: string
  /** Button text once solved. */
  undoLabel?: string
  disabled?: boolean
  /** Called with how many sends changed, after the page has been asked to re-render. */
  onDone?: (updated: number) => void
}

/**
 * Marks the intervention(s) as dealt with, or reopens them. The page is
 * re-rendered from the server after each change so counts, chips and the
 * card's solved line all agree.
 */
export function SolveButton({ target, solved, label = 'Mark solved', undoLabel = 'Reopen', disabled, onDone }: Props) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [, startTransition] = useTransition()

  async function toggle() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/inbox/reply-audit/solve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...target, solved: !solved }),
      })
      const data = (await res.json()) as { ok?: boolean; error?: string; updated?: number }
      if (!res.ok || !data.ok) throw new Error(data.error ?? 'Could not save.')
      startTransition(() => router.refresh())
      onDone?.(data.updated ?? 0)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.')
    } finally {
      setBusy(false)
    }
  }

  const empty = 'ids' in target && target.ids.length === 0

  return (
    <span className="inline-flex items-center gap-2">
      {error ? <span role="alert" className="text-xs text-red-600 dark:text-red-400">{error}</span> : null}
      <Button
        size="sm"
        variant={solved ? 'ghost' : 'outline'}
        disabled={busy || disabled || empty}
        onClick={toggle}
        className={solved ? 'h-7 px-2 text-xs text-muted-foreground' : 'h-7 border-emerald-500/50 px-2 text-xs text-emerald-700 hover:bg-emerald-500/10 hover:text-emerald-800 dark:text-emerald-300 dark:hover:text-emerald-200'}
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : solved ? <RotateCcw className="size-3.5" aria-hidden="true" /> : <CheckCircle2 className="size-3.5" aria-hidden="true" />}
        {solved ? undoLabel : label}
      </Button>
    </span>
  )
}
