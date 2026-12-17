import { expect, it } from 'vitest'
import { cmsStage, cmsWindow, cmsWork } from './cms-review'

const window = cmsWindow(new Date('2026-12-16T23:35:00Z')) // 03:35 in Mauritius
const old = { id: 'a', delivery_date: '2026-08-24', status_updated_at: '2026-08-24T09:00:00Z' }
const current = { ...old, status_updated_at: '2026-12-16T21:05:00Z' }
const reviewed = { ...old, delivery_notes: '[REVIEWED] Not home' }
const approved = { ...old, rescheduled_to: '2026-12-17', reschedule_validated_at: '2026-12-16T20:05:00Z' }

it('uses Mauritius midnight even when the server calendar still says yesterday', () => {
  expect(window.today).toBe('2026-12-17')
  expect(window.midnight).toBe('2026-12-16T20:00:00.000Z')
  expect(new Date(window.nextMidnight).toISOString()).toBe('2026-12-17T20:00:00.000Z')
})

it('keeps exactly 48 hours of open cases and excludes future timestamps', () => {
  expect(cmsWork([old, { ...old, id: 'just in', status_updated_at: window.cutoff },
    { ...old, id: 'out', status_updated_at: '2026-12-14T23:34:59.999Z' },
    { ...old, id: 'future', status_updated_at: '2026-12-16T23:36:00Z' }], new Map(), window)
    .map(r => r.d.id)).toEqual(['just in'])
})

it('uses the review event for a treated case even if the failure is months old', () => {
  expect(cmsWork([reviewed], new Map([['a', window.midnight]]), window)[0]).toMatchObject({ treated: true })
  for (const stamp of ['2026-12-16T19:59:59Z', '2026-12-17T00:01:00Z', '']) {
    expect(cmsWork([{ ...reviewed, status_updated_at: window.now }], new Map([['a', stamp]]), window)).toEqual([])
  }
})
it('ignores a removed review marker, and never deletes undated history', () => {
  expect(cmsWork([current], new Map([['a', window.midnight]]), window)[0].treated).toBe(false)
  expect(cmsWork([old, reviewed], new Map(), window, true)).toHaveLength(2)
})
it('keeps only approvals made today, even with a future target delivery day', () => {
  expect(cmsWork([approved], new Map(), window)[0].stage.kind).toBe('scheduled')
  const earlier = { ...approved, reschedule_validated_at: '2026-12-16T18:00:00Z' }
  expect(cmsWork([earlier], new Map(), window)).toEqual([])
  expect(cmsStage({ ...approved, ...current, rescheduled_to: '2026-12-18' }).kind).toBe('scheduled')
})
it('a new CMS failure on the retry day needs a new decision', () => {
  const retry = { ...approved, ...current }
  expect(cmsWork([retry], new Map(), window)[0]).toMatchObject({treated:false,stage:{kind:'pending'}})
  expect(cmsStage({ ...retry, delivery_notes: reviewed.delivery_notes }).kind).toBe('reviewed')
})
it('a fresh rider proposal on an older delivery needs validation despite a prior approval', () => {
  const proposal = { ...approved, reschedule_requested_to: '2026-12-19', reschedule_at: window.now }
  expect(cmsWork([proposal], new Map(), window)[0].stage).toMatchObject({ kind:'validate', postponedTo:'2026-12-19', isProposal:true })
})
it('ages out old proposals and keeps newly declined cases in the work queue', () => {
  expect(cmsWork([{ ...old, reschedule_requested_to:'2026-08-25' }], new Map(), window)).toEqual([])
  expect(cmsWork([{ ...old, reschedule_declined_at:window.now }], new Map(), window)[0].treated).toBe(false)
})
it('at the next midnight yesterday’s work leaves treated while recent open work remains', () => {
  const after = cmsWindow(new Date(window.nextMidnight))
  const rows = cmsWork([reviewed, { ...current, id:'b' }], new Map([['a',window.now]]), after)
  expect(rows.map(r => r.d.id)).toEqual(['b'])
})
