// A stable color per contractor so a name can be recognized by its dot/tint
// instead of re-read every time — the routes grid repeats the same few names
// dozens of times a screen. Hashed by id, so a contractor always gets the
// same color across routes, days, and reloads.

export interface ContractorColor {
  dot: string
  text: string
  bg: string
  border: string
}

const PALETTE: ContractorColor[] = [
  { dot: 'bg-sky-400', text: 'text-sky-300', bg: 'bg-sky-500/10', border: 'border-sky-500/40' },
  { dot: 'bg-emerald-400', text: 'text-emerald-300', bg: 'bg-emerald-500/10', border: 'border-emerald-500/40' },
  { dot: 'bg-violet-400', text: 'text-violet-300', bg: 'bg-violet-500/10', border: 'border-violet-500/40' },
  { dot: 'bg-rose-400', text: 'text-rose-300', bg: 'bg-rose-500/10', border: 'border-rose-500/40' },
  { dot: 'bg-teal-400', text: 'text-teal-300', bg: 'bg-teal-500/10', border: 'border-teal-500/40' },
  { dot: 'bg-orange-400', text: 'text-orange-300', bg: 'bg-orange-500/10', border: 'border-orange-500/40' },
  { dot: 'bg-indigo-400', text: 'text-indigo-300', bg: 'bg-indigo-500/10', border: 'border-indigo-500/40' },
  { dot: 'bg-pink-400', text: 'text-pink-300', bg: 'bg-pink-500/10', border: 'border-pink-500/40' },
  { dot: 'bg-lime-400', text: 'text-lime-300', bg: 'bg-lime-500/10', border: 'border-lime-500/40' },
  { dot: 'bg-cyan-400', text: 'text-cyan-300', bg: 'bg-cyan-500/10', border: 'border-cyan-500/40' },
]

const NOBODY: ContractorColor = { dot: 'bg-muted-foreground/40', text: 'text-muted-foreground', bg: 'bg-muted/40', border: 'border-border' }

function hash(id: string): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return h
}

/** Deterministic color for a contractor id. Null/undefined (no one assigned) gets a neutral gray. */
export function contractorColor(id: string | null | undefined): ContractorColor {
  if (!id) return NOBODY
  return PALETTE[hash(id) % PALETTE.length]
}
