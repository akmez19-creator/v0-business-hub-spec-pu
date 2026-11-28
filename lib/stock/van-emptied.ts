/**
 * IS A UNIT STILL ON THE RIDER'S VAN, OR BACK ON THE SHELF?
 *
 * Sun 15 Nov: "Return everything" was pressed on all seven vans at 22:20 and one minute later the load grid for
 * Monday still read "1 van", "3 van" - 16 units the store would not have issued. Whether a postponed order's unit
 * was on the van was read off marks on the order itself (the stock-out tick, the received-back mode), and other
 * screens rewrite those marks: an order printed on the sheet but never ticked was counted on the van yet matched
 * by no receipt, and the keep rule then ticked it, which made it look carried all over again.
 *
 * The receipt is the fact. Once the whole van was received after a round, nothing from that round is on it,
 * whatever the order's own marks say - the rule the returns check already uses (lib/stock/return-check.ts).
 */

/** A round of `day` is on the road from midday; a receipt before that is the previous round coming back. */
export const roundOutAt = (day: string): number => Date.parse(`${day}T12:00:00+04:00`)

export type ReceiptMarks = {
  stock_verified?: boolean | null
  stock_verified_at?: string | null
  van_confirmed_by?: string | null
  van_confirmed_at?: string | null
}

/**
 * @param roundDay     the last day this order was out with the rider
 * @param vanEmptiedAt his latest whole-van receipt ("Return everything"), epoch ms
 */
export function unitBackInStore(roundDay: string | null | undefined, vanEmptiedAt: number | null | undefined, row: ReceiptMarks): boolean {
  if (!roundDay) return false
  const out = roundOutAt(roundDay)
  if (!Number.isFinite(out)) return false
  const statedOnVanAt = row.van_confirmed_at ? Date.parse(row.van_confirmed_at) : 0
  // The whole van came back after that round. Only a person saying afterwards "this one is on his van"
  // (Put back, Cannot find it) overrides that.
  if (vanEmptiedAt && vanEmptiedAt >= out && !(statedOnVanAt > vanEmptiedAt)) return true
  // Received on its own after that round. A "kept on the van" mark carries a time too, but it is not a receipt.
  return !row.stock_verified && !row.van_confirmed_by && !!row.stock_verified_at && Date.parse(row.stock_verified_at) >= out
}

export function latestReturnAt(vanEmptiedAt: number | undefined, row: ReceiptMarks): number {
  const receivedAt = !row.stock_verified && !row.van_confirmed_by ? Date.parse(row.stock_verified_at ?? '') : 0
  return Math.max(vanEmptiedAt ?? 0, receivedAt || 0)
}

export function stillCarryingPostponedUnit(
  row: ReceiptMarks & { stock_out_at?: string | null; replacement_from_van?: boolean | null; reschedule_stock_mode?: string | null },
  returnedAt: number,
  attempt: { date: string; status: string; createdAt: string } | undefined,
  printedRoundAt: number,
): boolean {
  if (!returnedAt) return true
  if (row.van_confirmed_by && Date.parse(row.van_confirmed_at ?? '') > returnedAt) return true
  if (printedRoundAt > returnedAt) return true
  if (!attempt || attempt.status === 'assigned' || roundOutAt(attempt.date) <= returnedAt) return false
  if (attempt.status === 'cms' || attempt.status === 'nwd') return true
  // A scheduling entry can move an order without moving stock. A generated keep tick is not a new issue either.
  if (row.replacement_from_van || row.reschedule_stock_mode === 'from_van') return false
  const issuedAt = Date.parse(row.stock_out_at ?? '')
  const roundDayEnd = roundOutAt(attempt.date) + 12 * 60 * 60 * 1000
  return issuedAt > returnedAt && issuedAt <= Date.parse(attempt.createdAt) && issuedAt < roundDayEnd
}

/** Latest whole-van receipt per rider, from `van_settlements` rows read as { rider_id, settled_at, received_all }. */
export function latestEmptying(rows: { rider_id: string; settled_at: string; received_all: unknown }[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const s of rows) {
    if (s.received_all !== true) continue
    const at = Date.parse(s.settled_at)
    if (Number.isFinite(at) && at > (out.get(s.rider_id) ?? 0)) out.set(s.rider_id, at)
  }
  return out
}
