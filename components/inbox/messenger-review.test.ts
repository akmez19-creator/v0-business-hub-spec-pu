import { expect, it } from 'vitest'
import { reviewGroups, reviewTopic } from './messenger-review'
import type { ReviewItem } from '@/lib/messenger/review'

it('uses Mauritius midnight, keeps the last 24 hours available and never duplicates an older chat', () => {
  const checkedAt = '2026-12-25T20:07:00.000Z'
  const row = (key: string, incomingAt: string, cause: ReviewItem['cause']) => ({ key, incomingAt, cause }) as ReviewItem
  const before = row('one','2026-12-25T19:59:59Z','capture')
  const after = row('two','2026-12-25T20:00:00Z','waiting')
  const old = row('three','2026-12-24T20:06:59Z','short')
  const stale = row('two','2026-12-23T12:00:00Z','short')
  const groups = reviewGroups({rows:[after,before],checkedAt},{rows:[old,before,stale],checkedAt})
  expect(groups.today).toEqual([after])
  expect(groups.missed).toEqual([before])
  expect(groups.recent).toEqual([after,before])
  expect(groups.older).toEqual([old])
})

it('shows unanswered jobs and excludes only verified answered applications from recent and historical review', () => {
  const checkedAt = '2026-12-25T20:07:00.000Z'
  const row = { key: 'client', cause: 'capture', incomingAt: checkedAt, topic: 'recruitment' } as ReviewItem
  const verified = { ...row, key: 'job', recruitment: true, recruitmentAnswered: true }
  const waiting = { ...verified, key: 'waiting', recruitmentAnswered: false }
  const old = { ...row, key: 'old', incomingAt: '2026-12-23T20:00:00Z' }
  const stale = { ...old, key: 'job' }
  const oldWaiting = { ...old, key: 'oldWaiting', recruitment: true }
  const groups = reviewGroups({ rows: [row, verified, waiting], checkedAt },
    { rows: [old, stale, oldWaiting, { ...old, key: 'job2', recruitment: true, recruitmentAnswered: true }], checkedAt })
  expect(groups).toEqual({ missed: [row, waiting], today: [row, waiting], recent: [row, waiting], older: [old, oldWaiting] })
})

it('keeps a verified mixed chat in manual customer review even with an earlier job label', () => {
  const job = { recruitment: true, topic: 'recruitment' } as ReviewItem
  expect(reviewTopic(job, 'sales')).toBe('recruitment')
  expect(reviewTopic({ ...job, recruitmentCustomerReview: true }, 'recruitment')).toBe('review')
  expect(reviewTopic({ ...job, recruitment: false, topic: 'orders' })).toBe('orders')
})
