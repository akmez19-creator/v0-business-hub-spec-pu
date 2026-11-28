import { describe, expect, it } from 'vitest'
import { buildCarryover } from './stock-carryover'

describe('buildCarryover - owner rule: not delivered stays on the van, netted against the next round', () => {
  it('keeps what tomorrow needs, returns the surplus, issues the shortfall', () => {
    const c = buildCarryover(
      [
        { product: 'Knife Set', qty: 2, reason: 'cms' },
        { product: 'Knife Set', qty: 2, reason: 'postponed' },
        { product: 'Hose Nozzle Gun Set', qty: 1, reason: 'leftover' },
      ],
      [
        { product: 'Knife Set', qty: 3 },
        { product: 'Cold Air Humidifier', qty: 2 },
      ],
      '2026-11-04',
    )
    const knife = c.lines.find((l) => l.label === 'Knife Set')!
    expect(knife).toMatchObject({ onHand: 4, needed: 3, keep: 3, toReturn: 1, toIssue: 0 })
    expect(c.lines.find((l) => l.label === 'Hose Nozzle Gun Set')).toMatchObject({ onHand: 1, needed: 0, keep: 0, toReturn: 1, toIssue: 0 })
    expect(c.lines.find((l) => l.label === 'Cold Air Humidifier')).toMatchObject({ onHand: 0, needed: 2, keep: 0, toReturn: 0, toIssue: 2 })
    expect(c.totals).toEqual({ onHand: 5, needed: 5, keep: 3, toIssue: 2, toReturn: 2 })
    expect(c.nothingAssigned).toBe(false)
  })

  it('a rider with nothing assigned returns everything', () => {
    const c = buildCarryover([{ product: 'Wax Candle', qty: 1, reason: 'cms' }, { product: 'Wax Candle', qty: 1, reason: 'nwd' }], [], '2026-11-04')
    expect(c.nothingAssigned).toBe(true)
    expect(c.totals).toEqual({ onHand: 2, needed: 0, keep: 0, toIssue: 0, toReturn: 2 })
  })

  it('merges spellings like the storekeeper pile view ("1x Make Up Pen" = "Make Up Pen")', () => {
    const c = buildCarryover([{ product: '1x Make Up Pen', qty: 1, reason: 'cms' }], [{ product: 'Make Up Pen', qty: 1 }], '2026-11-04')
    expect(c.lines).toHaveLength(1)
    expect(c.lines[0]).toMatchObject({ keep: 1, toReturn: 0, toIssue: 0 })
  })

  it('a row with qty 0/null still counts as one physical unit', () => {
    const c = buildCarryover([{ product: 'Funnel', qty: null, reason: 'postponed' }], [{ product: 'Funnel', qty: 0 }], '2026-11-04')
    expect(c.lines[0]).toMatchObject({ onHand: 1, needed: 1, keep: 1 })
  })
})
