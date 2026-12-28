'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { ThreadAdvice } from '@/lib/inbox-ai-agent/thread-advice'

const HEADING = /^(WHAT HAPPENED|WHAT WENT WRONG|DO NOW FOR THIS CUSTOMER|SAME THING HAPPENING ELSEWHERE)\b/

/** The model's plain-words answer, with its four headings set apart from the lines under them. */
function Advice({ text }: { text: string }) {
  const blocks: { heading: string; lines: string[] }[] = []
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^[#*\s-]+|[*:\s-]+$/g, '').trim()
    if (!line) continue
    const heading = HEADING.exec(line.toUpperCase())
    if (heading) blocks.push({ heading: heading[1], lines: [] })
    else if (blocks.length) blocks[blocks.length - 1].lines.push(raw.trim().replace(/^[-*•]\s*/, ''))
    else blocks.push({ heading: '', lines: [raw.trim()] })
  }
  return (
    <div className="space-y-4 text-sm leading-relaxed">
      {blocks.map((block, i) => (
        <section key={`${block.heading}-${i}`}>
          {block.heading ? <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{block.heading}</h3> : null}
          <ul className="space-y-1 text-foreground">
            {block.lines.map((line, j) => <li key={j}>{line}</li>)}
          </ul>
        </section>
      ))}
    </div>
  )
}

export function ThreadAdviceDialog({ threadKey, customerName, open, onOpenChange }: { threadKey: string; customerName: string | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [advice, setAdvice] = useState<ThreadAdvice | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const ask = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/inbox/ai-agent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'advise', threadKey, customerName }) })
      const body = (await res.json()) as { advice?: ThreadAdvice; error?: string }
      if (!res.ok || !body.advice) throw new Error(body.error ?? `HTTP ${res.status}`)
      setAdvice(body.advice)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The advice could not be produced.')
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    if (open && !advice && !loading && !error) void ask()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90dvh] w-[min(100vw-1rem,40rem)] max-w-none flex-col gap-0 p-0">
        <DialogHeader className="border-b border-border px-5 py-4">
          <DialogTitle>{customerName ?? 'This customer'} - what do we do?</DialogTitle>
          <DialogDescription>
            {advice
              ? `Reviewed the latest ${advice.events} of ${advice.availableEvents} available events${advice.hasGaps ? ' · Some history is missing' : ''}${advice.similar.count ? ` · ${advice.similar.count} similar holds in ${advice.similar.threads} other chats over 48 hours · ${advice.similar.examples} examples reviewed` : ''} · ${advice.model}`
              : 'The AI reviews up to 120 recent events and compares similar holds from the last 48 hours.'}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {loading ? <p className="text-sm text-muted-foreground">Reading the history and thinking…</p> : null}
          {error ? <p className="text-sm text-red-600 dark:text-red-400">{error}</p> : null}
          {advice ? <Advice text={advice.text} /> : null}
        </div>
        <DialogFooter className="border-t border-border px-5 py-3">
          <Button variant="ghost" size="sm" onClick={() => void ask()} disabled={loading}>Ask again</Button>
          <Button size="sm" onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
