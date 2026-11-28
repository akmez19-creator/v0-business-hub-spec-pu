import { Star } from 'lucide-react'

/** A 1-5 star rating read by screen readers as "<label>: n of 5". */
export function Stars({ value, label, size = 'sm' }: { value: number; label: string; size?: 'sm' | 'md' }) {
  const icon = size === 'md' ? 'size-4' : 'size-3'
  return (
    <span role="img" aria-label={`${label}: ${value} of 5`} title={`${label}: ${value}/5`} className="inline-flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} aria-hidden="true" className={`${icon} ${n <= value ? 'fill-amber-400 text-amber-400' : 'text-muted-foreground/35'}`} />
      ))}
    </span>
  )
}
