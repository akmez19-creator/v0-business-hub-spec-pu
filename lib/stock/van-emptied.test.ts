import { describe, expect, it } from 'vitest'
import { latestEmptying, latestReturnAt, roundOutAt, stillCarryingPostponedUnit, unitBackInStore } from './van-emptied'

const at = (iso: string) => Date.parse(iso)
// Sat 14 Nov round; "Return everything" on all vans Sun 15 Nov 22:20 Mauritius.
const EMPTIED = at('2026-11-15T22:20:00+04:00')

describe('after "Return everything" nothing from that round is on the van', () => {
  it('a postponed order printed on the sheet and never ticked is back, with no mark of its own (Zarina, 15 Nov)', () => {
    expect(unitBackInStore('2026-11-14', EMPTIED, { stock_verified: false, stock_verified_at: null })).toBe(true)
  })

  it('an order the keep rule ticked "from the van" a minute after the receipt is still back (Hema, 22:21)', () => {
    expect(unitBackInStore('2026-11-13', EMPTIED, { stock_verified: false, stock_verified_at: '2026-11-15T18:20:40Z' })).toBe(true)
  })

  it('an order whose received-back mark was wiped by another screen is still back', () => {
    expect(unitBackInStore('2026-11-14', EMPTIED, { stock_verified: false, stock_verified_at: '2026-11-14T05:55:00Z' })).toBe(true)
  })

  it('the morning receipt of the previous round does not empty the round that leaves afterwards', () => {
    // 14 Nov 09:54: Friday's vans received, then Saturday's round went out.
    expect(unitBackInStore('2026-11-14', at('2026-11-14T09:54:00+04:00'), { stock_verified: false, stock_verified_at: '2026-11-14T05:54:00Z' })).toBe(false)
  })

  it('a round that left after the receipt is on the van', () => {
    expect(unitBackInStore('2026-11-16', EMPTIED, {})).toBe(false)
  })

  it('a unit a person put back on the van after the receipt stays on it', () => {
    expect(unitBackInStore('2026-11-14', EMPTIED, { van_confirmed_by: 'storekeeper', van_confirmed_at: '2026-11-15T18:40:00Z' })).toBe(false)
  })

  it('a "still on his van" statement made BEFORE the receipt does not survive it', () => {
    expect(unitBackInStore('2026-11-14', EMPTIED, { van_confirmed_by: 'storekeeper', van_confirmed_at: '2026-11-15T14:00:00Z' })).toBe(true)
  })
})

describe('a unit received on its own, with no whole-van receipt', () => {
  it('received that evening, ticked again next morning as a fresh issue: not carried (Jennifer, 10 Nov)', () => {
    expect(unitBackInStore('2026-11-10', null, { stock_verified: false, stock_verified_at: '2026-11-10T19:09:00Z' })).toBe(true)
  })

  it('received in the morning, then out again that day and postponed: on the van', () => {
    expect(unitBackInStore('2026-11-14', null, { stock_verified: false, stock_verified_at: '2026-11-14T05:55:00Z' })).toBe(false)
  })

  it('kept on the van at Settle van is not a receipt', () => {
    expect(unitBackInStore('2026-11-14', null, { stock_verified: true, stock_verified_at: '2026-11-14T16:00:00Z', van_confirmed_by: 'storekeeper', van_confirmed_at: '2026-11-14T16:00:00Z' })).toBe(false)
  })

  it('"cannot find it, the rider still has it" keeps it on the van', () => {
    expect(unitBackInStore('2026-11-14', null, { stock_verified: false, stock_verified_at: '2026-11-14T16:00:00Z', van_confirmed_by: 'storekeeper', van_confirmed_at: '2026-11-14T16:05:00Z' })).toBe(false)
  })

  it('never received: on the van', () => {
    expect(unitBackInStore('2026-11-14', null, { stock_verified: false, stock_verified_at: null })).toBe(false)
  })

  it('no round on record: nothing can be concluded', () => {
    expect(unitBackInStore(null, EMPTIED, {})).toBe(false)
    expect(unitBackInStore('not-a-day', EMPTIED, {})).toBe(false)
  })
})

describe('postponing an order again is not a new load', () => {
  const returned = { stock_verified: false, stock_verified_at: '2026-11-18T04:26:46Z' }
  const receipt = latestReturnAt(at('2026-11-18T04:26:45Z'), returned)
  const moved = { date: '2026-11-20', status: 'not_attempted', createdAt: '2026-11-20T15:37:48Z' }

  it('does not recreate the van stock after a returned order is moved twice', () => {
    expect(stillCarryingPostponedUnit({ ...returned, stock_out_at: '2026-11-21T17:31:18Z', replacement_from_van: true, reschedule_stock_mode: 'from_van' }, receipt, moved, roundOutAt('2026-11-17'))).toBe(false)
  })

  it('does not let a generated keep tick, even one predating the attempt, count as a fresh issue', () => {
    expect(stillCarryingPostponedUnit({ ...returned, stock_out_at: '2026-11-20T05:00:00Z', reschedule_stock_mode: 'from_van' }, receipt, moved, 0)).toBe(false)
  })

  it('accepts a real issue before the later result, but not a tick made for the next round', () => {
    expect(stillCarryingPostponedUnit({ ...returned, stock_out_at: '2026-11-20T05:00:00Z' }, receipt, moved, 0)).toBe(true)
    expect(stillCarryingPostponedUnit({ ...returned, stock_out_at: '2026-11-21T17:31:18Z' }, receipt, moved, 0)).toBe(false)
    expect(stillCarryingPostponedUnit({ ...returned, stock_out_at: '2026-11-21T02:00:00Z' }, receipt, { ...moved, createdAt: '2026-11-21T04:00:00Z' }, 0)).toBe(false)
  })

  it('keeps units proven by a later printed round even after another scheduling-only move', () => {
    expect(stillCarryingPostponedUnit(returned, receipt, moved, roundOutAt('2026-11-19'))).toBe(true)
  })

  it('preserves a real later rider outcome or an explicit put-back', () => {
    expect(stillCarryingPostponedUnit(returned, receipt, { ...moved, status: 'cms' }, 0)).toBe(true)
    expect(stillCarryingPostponedUnit({ van_confirmed_by: 'staff', van_confirmed_at: '2026-11-18T05:00:00Z' }, receipt, undefined, 0)).toBe(true)
  })

  it('does not reinterpret a newer keep confirmation as a store receipt', () => {
    expect(latestReturnAt(receipt, { stock_verified: true, stock_verified_at: '2026-11-20T05:00:00Z', van_confirmed_by: 'staff' })).toBe(receipt)
    expect(stillCarryingPostponedUnit({}, 0, moved, 0)).toBe(true)
  })
})

describe('latestEmptying', () => {
  it('keeps the latest whole-van receipt per rider and ignores Settle van rows', () => {
    const map = latestEmptying([
      { rider_id: 'a', settled_at: '2026-11-14T05:54:00Z', received_all: true },
      { rider_id: 'a', settled_at: '2026-11-15T18:20:00Z', received_all: true },
      { rider_id: 'a', settled_at: '2026-11-15T19:00:00Z', received_all: null },
      { rider_id: 'b', settled_at: '2026-11-15T18:21:00Z', received_all: false },
    ])
    expect(map.get('a')).toBe(at('2026-11-15T18:20:00Z'))
    expect(map.has('b')).toBe(false)
  })
})
