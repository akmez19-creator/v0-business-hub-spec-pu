export type PaymentAdjustment = { id: string; round_date: string; kind: string; amount: number; reason: string | null; settled_at: string | null }

/** Money corrections made after the day was counted / transferred: shown with the net so the contractor settles the difference. */
export function PaymentAdjustmentsNote({ items, date, kind }: { items: PaymentAdjustment[]; date: string; kind: 'cash' | 'juice' }) {
  const list = items.filter((a) => a.kind === kind && a.round_date === date && !a.settled_at)
  if (!list.length) return null
  const net = list.reduce((s, a) => s + Number(a.amount), 0)
  return (
    <div role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 text-xs space-y-1">
      <p className="font-semibold text-amber-500">Adjustment after {kind === 'juice' ? 'transfer' : 'count'}: {net < 0 ? '-' : '+'}Rs {Math.abs(net).toLocaleString()}</p>
      <p className="text-[11px] text-muted-foreground">An entry of this day was changed after the {kind} was {kind === 'juice' ? 'transferred' : 'counted'}. The amount below is no longer due for that entry; the corrected entry (if any) appears as new {kind} to verify.</p>
      <ul className="space-y-0.5">{list.map((a) => <li key={a.id}>{Number(a.amount) < 0 ? '-' : '+'}Rs {Math.abs(Number(a.amount)).toLocaleString()} · <span className="text-muted-foreground">{a.reason}</span></li>)}</ul>
    </div>
  )
}
