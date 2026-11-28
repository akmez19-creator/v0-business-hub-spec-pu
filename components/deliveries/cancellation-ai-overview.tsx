'use client'

import { useState, useTransition } from 'react'
import { Loader2, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { generateCancellationReview } from '@/lib/cancellation-review-actions'
import type { CancellationSummary } from '@/lib/cancellation-review'

export function CancellationAiOverview({ day, summary }: { day: string; summary: CancellationSummary }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof generateCancellationReview>> | null>(null)
  const [pending, startTransition] = useTransition()
  const outdated = result && 'basedOn' in result && JSON.stringify(result.basedOn) !== JSON.stringify(summary)
  return (
    <section aria-labelledby="cancellation-ai" className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="cancellation-ai" className="flex items-center gap-2 text-base font-semibold"><Sparkles className="size-4" aria-hidden="true" /> AI cancellation overview</h2>
          <p className="text-sm text-muted-foreground">AI picks a recorded reason worth investigating. The counts and handover checks come from the order records. No orders are changed.</p>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={pending || !summary.total} onClick={() => startTransition(async () => {
          try { setResult(await generateCancellationReview(day)) }
          catch { setResult({ error: 'AI overview is unavailable right now. The recorded reasons and order evidence are still available below.' }) }
        })}>
          {pending && <Loader2 className="animate-spin" data-icon="inline-start" aria-hidden="true" />}
          {pending ? 'Reviewing…' : result && 'overview' in result ? 'Refresh AI overview' : 'Generate AI overview'}
        </Button>
      </div>
      <div aria-live="polite" aria-atomic="true" className="flex flex-col gap-2 text-sm" aria-busy={pending}>
        {result && 'overview' in result && <>
          {outdated && <p className="text-muted-foreground">The overview used newer figures. Reload this page to sync the order list below.</p>}
          <p>{result.overview}</p>
          <p><strong>Next step: </strong>{result.nextStep}</p>
        </>}
        {result?.error && <p className="text-muted-foreground">{result.error}</p>}
      </div>
    </section>
  )
}
