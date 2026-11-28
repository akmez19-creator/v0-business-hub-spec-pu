/**
 * The RTE code on a region (`localities.route_code`, copied to `deliveries.rte`)
 * is the STOP NUMBER inside its route: Port Louis runs 2 Cite Valijee -> 3 Cassis
 * -> ... -> 32 St Croix. Some zones carry a letter prefix (SOU04, VAC12, EAS059)
 * and stops inserted later use decimals (44.1, 44.2). A plain text sort puts 10
 * before 2, so every list a rider follows must sort with this comparator.
 */

interface RteParts {
  prefix: string
  number: number | null
  raw: string
}

const RTE_SHAPE = /^([A-Za-z]*)\s*(\d+(?:\.\d+)?)?(.*)$/

export function rteParts(code: string | null | undefined): RteParts | null {
  const raw = (code ?? '').trim()
  if (!raw) return null
  const m = RTE_SHAPE.exec(raw)
  if (!m) return { prefix: '', number: null, raw }
  return {
    prefix: m[1].toUpperCase(),
    number: m[2] !== undefined ? Number.parseFloat(m[2]) : null,
    raw,
  }
}

/** Natural order for stop codes. Empty codes sort last so unmapped stops never lead a run. */
export function compareRte(a: string | null | undefined, b: string | null | undefined): number {
  const pa = rteParts(a)
  const pb = rteParts(b)
  if (!pa && !pb) return 0
  if (!pa) return 1
  if (!pb) return -1
  if (pa.prefix !== pb.prefix) return pa.prefix.localeCompare(pb.prefix)
  if (pa.number !== null && pb.number !== null && pa.number !== pb.number) return pa.number - pb.number
  if (pa.number === null && pb.number !== null) return 1
  if (pa.number !== null && pb.number === null) return -1
  return pa.raw.localeCompare(pb.raw, undefined, { numeric: true })
}

/** Stop code first, name as the tie-break, so two regions on one stop still list the same way everywhere. */
export function compareByStop<T extends { route_code?: string | null; rte?: string | null; name?: string | null }>(a: T, b: T): number {
  const byCode = compareRte(a.route_code ?? a.rte, b.route_code ?? b.rte)
  if (byCode !== 0) return byCode
  return (a.name ?? '').localeCompare(b.name ?? '')
}
