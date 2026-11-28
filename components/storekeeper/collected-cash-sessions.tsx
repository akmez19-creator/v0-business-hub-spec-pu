'use client'

import { useState, useTransition } from 'react'
import { createPortal } from 'react-dom'
import { useRouter } from 'next/navigation'
import { Pencil, CheckCircle2, AlertTriangle } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { recountCollectedCash, type Denoms } from '@/lib/cash-recount-actions'

const DENOMS = [2000, 1000, 500, 200, 100, 50, 25, 20, 10, 5, 1] as const
const fmtRs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`

export interface CollectedSession {
  contractorId: string
  contractorName: string
  date: string
  expected: number
  counted: number
  denoms: Partial<Denoms>
  collectedAt: string | null
  /** The agreement recorded when a shortage was collected ("Divesh returns it tonight"). */
  shortageNote?: string | null
  /** What the orders said when the money was taken, and what was taken. */
  expectedAtCollection?: number
  collectedCash?: number
  /** Orders that changed after the hand-over, with their effect on the money (+ to collect, - over). */
  changes?: { customer: string | null; code: string | null; effect: number; what: string }[]
}

/** Cash already collected for the day, with "Edit count" - the way to fix a count after a payment correction. */
export function CollectedCashSessions({ sessions }: { sessions: CollectedSession[] }) {
  const [editing, setEditing] = useState<CollectedSession | null>(null)
  if (!sessions.length) return null
  return (
    <div className="space-y-3">
      <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Collected</p>
      {sessions.map((s) => {
        const diff = s.counted - s.expected
        return (
          <Card key={`${s.contractorId}-${s.date}`} className={cn('border', diff === 0 ? 'border-emerald-500/30' : diff < 0 ? 'border-red-500/40 bg-red-500/5' : 'border-blue-500/40 bg-blue-500/5')}>
            <CardContent className="py-3 px-4 flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <p className="font-medium text-sm">{s.contractorName}</p>
                <p className="text-xs text-muted-foreground">Expected {fmtRs(s.expected)} · counted {fmtRs(s.counted)}{s.collectedAt ? ` · ${new Date(s.collectedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : ''}</p>
                {diff !== 0 && <p className={cn('text-xs font-medium flex items-center gap-1', diff < 0 ? 'text-red-500' : 'text-blue-500')}><AlertTriangle className="w-3 h-3" />{diff < 0 ? `Short by ${fmtRs(-diff)}` : `Over by ${fmtRs(diff)}`}</p>}
                {s.shortageNote && <p className="text-[11px] text-amber-500">{s.shortageNote}</p>}
                {diff === 0 && !(s.changes?.length) && <p className="text-xs text-emerald-500 flex items-center gap-1"><CheckCircle2 className="w-3 h-3" />Matched</p>}
                {s.expectedAtCollection !== undefined && s.expectedAtCollection !== s.expected && (
                  <p className="text-[11px] text-sky-500">Orders said {fmtRs(s.expectedAtCollection)} when the money was taken; they say {fmtRs(s.expected)} now ({s.expected - s.expectedAtCollection > 0 ? '+' : ''}{fmtRs(s.expected - s.expectedAtCollection)}).</p>
                )}
                {(s.changes?.length ?? 0) > 0 && (
                  <div className="mt-1 rounded-lg border border-sky-500/30 bg-sky-500/5 p-2 text-[11px]">
                    <p className="font-medium text-sky-500">Changed after the collection - to reconcile:</p>
                    <ul className="mt-0.5 space-y-0.5">
                      {s.changes!.map((c, i) => <li key={i} className="flex justify-between gap-2"><span className="truncate">{c.customer ?? '?'}{c.code ? ` · ${c.code}` : ''} - {c.what}</span>{c.effect !== 0 && <span className={cn('shrink-0 font-semibold', c.effect > 0 ? 'text-amber-500' : 'text-blue-500')}>{c.effect > 0 ? '+' : ''}{fmtRs(c.effect)}</span>}</li>)}
                    </ul>
                    {(() => { const net = s.changes!.reduce((t, c) => t + c.effect, 0); return net !== 0 ? <p className={cn('mt-1 font-semibold', net > 0 ? 'text-amber-500' : 'text-blue-500')}>{net > 0 ? `Rs ${net.toLocaleString('en-US')} more to collect from the rider` : `Rs ${Math.abs(net).toLocaleString('en-US')} collected over - to return or carry forward`}</p> : null })()}
                  </div>
                )}
              </div>
              <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => setEditing(s)}><Pencil className="w-3.5 h-3.5 mr-1" />Edit count</Button>
            </CardContent>
          </Card>
        )
      })}
      {editing && <EditCountDialog session={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

function EditCountDialog({ session, onClose }: { session: CollectedSession; onClose: () => void }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [denoms, setDenoms] = useState<Record<number, number>>(() => Object.fromEntries(DENOMS.map((d) => [d, Number(session.denoms[d] ?? 0)])))
  const counted = DENOMS.reduce((t, d) => t + d * (denoms[d] || 0), 0)
  const diff = counted - session.expected
  const save = () => start(async () => {
    setError('')
    const r = await recountCollectedCash({ contractorId: session.contractorId, date: session.date, denoms: denoms as Denoms, note })
    if (r.error) { setError(r.error); return }
    onClose(); router.refresh()
  })
  // Portal to <body>: the dashboard shell is transformed, so a fixed overlay inside it would be clipped to the shell.
  return createPortal(
    <div role="dialog" aria-modal="true" aria-labelledby="edit-count-title" className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 p-3 overflow-y-auto" onClick={onClose}>
      <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl bg-background border border-border p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
        <h2 id="edit-count-title" className="text-base font-semibold">Edit cash count · {session.contractorName}</h2>
        <p className="text-xs text-muted-foreground">Expected from the orders now: <span className="font-semibold text-foreground">{fmtRs(session.expected)}</span>. Re-enter what was physically counted.</p>
        <div className="grid grid-cols-3 gap-2">
          {DENOMS.map((d) => (
            <label key={d} className="text-xs">
              <span className="text-muted-foreground">Rs {d}</span>
              <Input inputMode="numeric" value={String(denoms[d] ?? 0)} onChange={(e) => setDenoms((p) => ({ ...p, [d]: Math.max(0, Number(e.target.value) || 0) }))} className="h-8 text-sm mt-0.5" />
            </label>
          ))}
        </div>
        <div className={cn('rounded-lg px-3 py-2 text-sm flex items-center justify-between', diff === 0 ? 'bg-emerald-500/10 text-emerald-600' : diff < 0 ? 'bg-red-500/10 text-red-600' : 'bg-blue-500/10 text-blue-600')}>
          <span>Counted {fmtRs(counted)}</span>
          <span className="font-semibold">{diff === 0 ? 'Matched' : diff < 0 ? `Short ${fmtRs(-diff)}` : `Over ${fmtRs(diff)}`}</span>
        </div>
        <Input placeholder="Reason (optional)" value={note} onChange={(e) => setNote(e.target.value)} className="h-8 text-sm" />
        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save count'}</Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
