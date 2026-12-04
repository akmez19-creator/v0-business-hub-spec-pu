import { describe, expect, it } from 'vitest'
import { isPaused, parseAdsUsage } from './ads-usage'

const h = (o: Record<string, string>) => new Headers(o)

describe('parseAdsUsage', () => {
  it('reads the MBM answer of 4 Dec: over the limit, 14 min to wait', () => {
    const u = parseAdsUsage(h({ 'x-business-use-case-usage': JSON.stringify({ '2596965990491515': [{ type: 'ads_management', call_count: 10, total_cputime: 111, total_time: 137, estimated_time_to_regain_access: 14 }] }) }))
    expect(u).toEqual({ percent: 137, waitMinutes: 14, accountId: '2596965990491515' })
    expect(isPaused(u)).toBe(true)
  })

  it('a busy but open account is not paused (DBM at 97%)', () => {
    const u = parseAdsUsage(h({ 'x-business-use-case-usage': JSON.stringify({ '1076135617295424': [{ type: 'ads_management', call_count: 15, total_cputime: 80, total_time: 97, estimated_time_to_regain_access: 0 }] }) }))
    expect(u?.percent).toBe(97)
    expect(isPaused(u)).toBe(false)
  })

  it('the ad-account header alone pauses at 100% for its reset time', () => {
    expect(parseAdsUsage(h({ 'x-ad-account-usage': JSON.stringify({ acc_id_util_pct: 100, reset_time_duration: 290 }) }))).toMatchObject({ percent: 100, waitMinutes: 5 })
  })

  it('no header or an unreadable one never blocks', () => {
    expect(parseAdsUsage(h({}))).toBeNull()
    expect(isPaused(parseAdsUsage(h({ 'x-business-use-case-usage': '{oops' })))).toBe(false)
  })
})
