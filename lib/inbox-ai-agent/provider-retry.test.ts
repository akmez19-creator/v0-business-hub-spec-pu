import { expect, it } from 'vitest'
import type { Candidate } from './candidates'
import { isProviderHold, retryableHolds, scheduleProviderRecovery, type ProviderHold } from './provider-retry'

const now = Date.parse('2026-12-21T12:00:00Z')
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString()
function sample(id: number, minutes: number, channel = 'messenger') {
  const key = channel + ':' + id
  const inboundAt = ago(minutes)
  const nativeId = String(id)
  const candidate = { key, thread: { channel, updatedAt: inboundAt, nativeId } } as Candidate
  const hold: ProviderHold = { id, threadKey: key, inboundMessageId: nativeId, inboundAt, decidedAt: ago(minutes - 1) }
  return { candidate, hold }
}

it('makes room for older holds even behind a full page and keeps fresh work in order', () => {
  const fresh = Array.from({ length: 60 }, (_, i) => sample(i, 1).candidate)
  const old = Array.from({ length: 30 }, (_, i) => sample(100 + i, 20 + i))
  const candidates = [...fresh, ...old.map(s => s.candidate)]
  const queue = scheduleProviderRecovery(candidates, old.map(s => s.hold), 40)
  expect(queue).toHaveLength(40)
  expect(queue.slice(0, 3)).toEqual([fresh[0], fresh[1], old[29].candidate])
  expect(queue.filter(c => fresh.includes(c))).toEqual(fresh.slice(0, 26))
  expect(queue.filter(c => !fresh.includes(c))).toEqual(old.slice(16).reverse().map(s => s.candidate))
})

it('does not reserve space for superseded DMs, other comments or unlisted conversations', () => {
  const first = sample(1, 1)
  const dm = sample(2, 2, 'whatsapp')
  const comment = sample(3, 30, 'comment')
  const due = [sample(2, 90, 'whatsapp').hold, { ...comment.hold, inboundMessageId: 'other' }, sample(5, 40).hold]
  expect(scheduleProviderRecovery([first.candidate, dm.candidate, comment.candidate], due, 1)).toEqual([first.candidate])
})

it('uses the latest hold on a waiting chat and never adds a duplicate slot', () => {
  const latest = sample(1, 22)
  const other = sample(2, 30, 'comment')
  const first = sample(3, 1)
  const all = [first, latest, other]
  const due = [latest.hold, sample(1, 90).hold, other.hold]
  expect(scheduleProviderRecovery(all.map(s => s.candidate), due, 5)).toEqual([first.candidate, other.candidate, latest.candidate])
  expect(scheduleProviderRecovery(all.map(s => s.candidate), due, 0)).toEqual([])
})

it('keeps the ten-minute cooldown and treats explicit releases separately', () => {
  const due = sample(1, 11).hold
  const newer = sample(2, 10).hold
  const manual = { ...sample(3, 5).hold, released: true }
  expect(retryableHolds([manual, newer, due], now)).toEqual([due, manual])
})

it('recognizes the direct provider credit error only on unsent drafting failures', () => {
  const error = { decision: 'held', reason: 'no_draft', reasonDetail: '429 You have no credits remaining.' }
  expect(isProviderHold(error)).toBe(true)
  expect(isProviderHold({ ...error, decision: 'sent' })).toBe(false)
  expect(isProviderHold({ ...error, reason: 'locality_unmatched' })).toBe(false)
  expect(isProviderHold({ ...error, reason: 'send_unavailable' })).toBe(false)
})

it.each([10,40])('starts fresh and oldest ordinary work alongside provider recovery at limit %i', limit => {
  const waiting = Array.from({length: 720}, (_, i) => sample(i, i+1).candidate)
  const old = sample(999, 840)
  const queue = scheduleProviderRecovery([...waiting, old.candidate], [old.hold], limit)
  expect(queue).toHaveLength(limit)
  expect(new Set(queue).size).toBe(limit)
  expect(queue.slice(0, 3)).toEqual([waiting[0],waiting[1],old.candidate])
  expect(queue).toContain(waiting[719])
})

it('does not reserve an automatic retry for a different turn in the same second', () => {
  const {candidate, hold} = sample(1,30)
  const first = sample(2,2).candidate
  expect(scheduleProviderRecovery([first,candidate],[hold],1,new Map([[candidate.key,'other']]))).toEqual([first])
})
