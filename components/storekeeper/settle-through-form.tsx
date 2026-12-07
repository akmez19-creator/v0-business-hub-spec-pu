'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { CheckCircle2, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { clearShortagesThrough, undoClearedShortages } from '@/lib/shortage-settle-actions'

const rs = (n: number) => `Rs ${Math.round(n).toLocaleString('en-US')}`
const dmy = (d: string) => `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(0, 4)}`

export type ClearedRow = { id: string; through: string; cash: boolean; juice: boolean; cashDue: number; juiceDue: number; pay: number; note: string | null; at: string; by: string | null }

/** Admin: mark a contractor's shortages up to a day as settled outside the app (cash and/or Juice). */
export function SettleThroughForm({ contractorId, name, maxDate, cleared }: { contractorId: string; name: string; maxDate: string; cleared: ClearedRow[] }) {
  const router = useRouter()
  const [through, setThrough] = useState('')
  const [cash, setCash] = useState(true)
  const [juice, setJuice] = useState(true)
  const [pay, setPay] = useState(false)
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [pending, start] = useTransition()

  const save = () => start(async () => {
    setMsg(null)
    const what = [cash && 'cash shortages', juice && 'Juice shortages', pay && 'his pay'].filter(Boolean).join(', ')
    if (!window.confirm(`Mark ${what} of ${name} up to ${dmy(through)} as settled outside the app?`)) return
    const res = await clearShortagesThrough({ contractorId, through, cash, juice, pay, note })
    if ('error' in res && res.error) { setMsg({ ok: false, text: res.error }); return }
    setMsg({ ok: true, text: `Settled up to ${dmy(through)}: cash ${rs(res.cashDue ?? 0)}, Juice ${rs(res.juiceDue ?? 0)}${pay ? `, pay ${rs(res.payPaid ?? 0)} recorded as paid` : ''}.` })
    setNote('')
    router.refresh()
  })
  const undo = (id: string) => start(async () => {
    if (!window.confirm('Undo this settlement? Those shortages will show as due again.')) return
    const res = await undoClearedShortages(id)
    if ('error' in res && res.error) setMsg({ ok: false, text: res.error })
    router.refresh()
  })

  return (
    <section aria-labelledby="settle-through-title" className="flex flex-col gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3">
      <div className="flex flex-col gap-0.5">
        <h3 id="settle-through-title" className="flex items-center gap-1.5 text-sm font-semibold text-emerald-500">
          <CheckCircle2 className="size-4" aria-hidden="true" />
          Settled outside the app (admin)
        </h3>
        <p className="text-xs leading-relaxed text-muted-foreground text-pretty">
          When {name} settled his shortages by hand (cash handed in, transfers checked on the bank statement), mark them settled up to that round day. The counts and orders stay as they are; only the amount due changes.
        </p>
      </div>

      {cleared.length > 0 && (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border text-xs">
          {cleared.map((c) => (
            <li key={c.id} className="flex items-start justify-between gap-3 p-2">
              <span className="flex min-w-0 flex-col">
                <span className="font-medium">Up to {dmy(c.through)} · {[c.cash && `cash ${rs(c.cashDue)}`, c.juice && `Juice ${rs(c.juiceDue)}`, c.pay > 0 && `pay ${rs(c.pay)} paid`].filter(Boolean).join(' + ')}</span>
                <span className="text-muted-foreground text-pretty">{c.note}{c.by ? ` · ${c.by}` : ''} · {dmy(c.at.slice(0, 10))}</span>
              </span>
              <Button type="button" variant="ghost" size="sm" onClick={() => undo(c.id)} disabled={pending} aria-label={`Undo settlement up to ${dmy(c.through)}`}>
                <Undo2 className="size-3.5" aria-hidden="true" /> Undo
              </Button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-col gap-2">
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">Settled up to (last round day included)</span>
          <Input type="date" value={through} max={maxDate} onChange={(e) => setThrough(e.target.value)} className="w-fit" />
        </label>
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={cash} onChange={(e) => setCash(e.target.checked)} className="size-4 accent-emerald-500" /> Cash</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={juice} onChange={(e) => setJuice(e.target.checked)} className="size-4 accent-emerald-500" /> Juice</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={pay} onChange={(e) => setPay(e.target.checked)} className="size-4 accent-emerald-500" /> His pay up to that day was also paid</label>
        </div>
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">How it was settled</span>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="e.g. Cash counted and handed in to the owner on 18 Nov; Juice checked on the MCB statement" />
        </label>
        {msg && <p role="status" className={msg.ok ? 'text-xs text-emerald-500' : 'text-xs text-red-500'}>{msg.text}</p>}
        <Button type="button" onClick={save} disabled={pending || !through || (!cash && !juice && !pay) || note.trim().length < 3} className="w-fit">
          {pending ? 'Saving...' : 'Mark as settled'}
        </Button>
      </div>
    </section>
  )
}
