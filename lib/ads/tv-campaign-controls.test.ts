import { expect, it } from 'vitest'
import { campaignSnapshot, campaignWarning, snapshotCurrent, withCampaignControls } from './tv-campaign-controls'

const time = Date.parse('2027-01-02T09:00:00Z')
const history = {
  id: '123', accountId: 'act_1', name: 'Old fan', status: 'ACTIVE', lifetime_budget: '3000',
  spend: '2.00', results: 11, messages: 11, budget_remaining: '2000', stop_time: '2026-12-20T10:00:00Z',
}
const today = {
  id: history.id, accountId: history.accountId, accountName: 'MBM', name: 'Car Seat Fan', status: 'PAUSED',
  spend: '0', results: 0, messages: 0, lifetime_budget: '6500', budget_remaining: '1000',
  stop_time: '2027-01-08T11:00:00Z', last_sig_edit: '2027-01-02T08:00:00Z', ads: [{ id:'55', postId:null }],
}
const feed = { accounts: [{ id: 'act_1' }], campaigns: [today], lastRefresh: new Date(time).toISOString() }
const live = campaignSnapshot(feed, time - 100)

it('uses the actual paused campaign even with zero spend today and preserves all reporting metrics', () => {
  expect(withCampaignControls(history, live)).toMatchObject({
    ...today, spend: history.spend, messages: history.messages, results: history.results, controlsUnavailable: false,
  })
  expect(history.lifetime_budget).toBe('3000')
  expect(live.requestedAt).toBe(time - 100)
  expect(campaignSnapshot({ ...feed, fromCache: true }, time).requestedAt).toBe(0)
})

it('drops the previous budget type and end date when the current campaign has a daily budget', () => {
  const daily = { id: today.id, accountId: today.accountId, name: today.name, status: 'ACTIVE', daily_budget: '950' }
  const result = withCampaignControls(history, campaignSnapshot({ ...feed, campaigns: [daily] }, time))
  expect(result.daily_budget).toBe('950')
  expect(result.lifetime_budget).toBeUndefined()
  expect(result.budget_remaining).toBeUndefined()
  expect(result.stop_time).toBeUndefined()
})

it('never matches on name, a different account, duplicate IDs or a historical budget alone', () => {
  const duplicate = campaignSnapshot({ ...feed, campaigns: [today, today] }, time)
  for (const result of [
    withCampaignControls({ ...history, name: today.name, id: '456' }, live),
    withCampaignControls({ ...history, accountId: 'act_2' }, live),
    withCampaignControls(history, duplicate),
    withCampaignControls(history, null),
  ]) {
    expect(result).toMatchObject({ controlsUnavailable: true, lifetime_budget: null, stop_time: null, spend: '2.00' })
  }
})

it.each(['ARCHIVED', 'DELETED', ''])('keeps a campaign with status %s read only', status => {
  const snapshot = campaignSnapshot({ ...feed, campaigns: [{ ...today, status }] }, time)
  expect(withCampaignControls(history, snapshot).controlsUnavailable).toBe(true)
})

it('blocks stale, incomplete, expired, unknown and previous-day feeds in Mauritius', () => {
  expect(campaignWarning(live, ['act_1'], time)).toBe('')
  expect(campaignWarning(live, ['act_2'], time)).toBeTruthy()
  for (const extra of [{ stale: true }, { error: 'unavailable' }, { partialAccounts: true }, { partialAccountIds: ['act_1'] },
    { accounts: [{ id:'act_1', tvPartial:true }] }, { lastRefresh: 'invalid' }]) {
    expect(campaignWarning(campaignSnapshot({ ...feed, ...extra }, time), ['act_1'], time)).toBeTruthy()
  }
  expect(snapshotCurrent(live, time + 900_000)).toBe(false)
  const midnight = Date.parse('2027-01-02T20:00:00Z')
  expect(snapshotCurrent({ ...live, at:midnight - 500 }, midnight)).toBe(false)
  expect(campaignWarning({ ...live, partial: new Set(['hidden']) }, ['act_1'], time)).toBe('')
})
