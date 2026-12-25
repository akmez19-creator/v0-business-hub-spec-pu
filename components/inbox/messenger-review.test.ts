import { expect, it } from 'vitest'
import { reviewGroups } from './messenger-review'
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
