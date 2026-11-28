import { describeSeconds, isMeaningfulReason, type CancelTrail } from '@/lib/orders/cancel-trail'

const day = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : null

export function CancelTrailNote({ trail }: { trail: CancelTrail }) {
  const quick = trail.afterEntrySeconds !== null && trail.afterEntrySeconds <= 600
  const reasonOk = isMeaningfulReason(trail.reason)
  const full = [
    `Cancelled${trail.by ? ` by ${trail.by}` : ''}${trail.afterEntrySeconds !== null ? ` ${describeSeconds(trail.afterEntrySeconds)} after it was entered` : ''}`,
    reasonOk ? `Reason: ${trail.reason}` : 'No usable reason was given',
    trail.replacedBy ? `Replaced by ${trail.replacedBy.code}${trail.replacedBy.sameItem ? ' (same item)' : ' (different item)'}` : null,
  ]
    .filter(Boolean)
    .join('\n')

  return (
    <div className="max-w-[170px] space-y-0.5 text-[10px] leading-snug" title={full}>
      <p className="text-muted-foreground">
        {trail.by ? `by ${trail.by}` : 'by unknown'}
        {trail.afterEntrySeconds !== null && (
          <span className={quick ? 'text-amber-500' : undefined}> · {describeSeconds(trail.afterEntrySeconds)} after entry</span>
        )}
      </p>
      <p className={reasonOk ? 'text-foreground' : 'text-destructive'}>
        {reasonOk ? trail.reason : trail.reason ? `"${trail.reason}" - no real reason` : 'no reason given'}
      </p>
      {trail.replacedBy && (
        <p className="text-primary">
          replaced by {trail.replacedBy.code}
          {trail.replacedBy.date ? ` · ${day(trail.replacedBy.date)}` : ''}
          {trail.replacedBy.sameItem ? ' · same item' : ' · different item'}
        </p>
      )}
    </div>
  )
}
