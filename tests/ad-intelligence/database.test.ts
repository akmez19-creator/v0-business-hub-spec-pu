import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildPageUrl, buildSearchUrl } from '../../lib/ad-intelligence/discovery'
import { normalizeAd } from '../../lib/ad-intelligence/normalize'
import type { AdvertiserDirectory, NormalizedAd, IntelligenceDashboard, ObservationHistoryPage } from '../../lib/ad-intelligence/types'

interface Claim {
  status?: string
  run: { id: string; lease_key: string; scope_id: string; status: string; dataset_offset: number }
  scope: { scope_id: string; kind: string; source_url: string; page_id: string | null }
}
const testScope = { scope_id: 'test:mauritius', kind: 'search', source_url: buildSearchUrl('Mauritius'), label: 'Mauritius' }
const pageScope = (id = '10001') => ({ scope_id: `page:${id}`, kind: 'page', source_url: buildPageUrl(id), page_id: id, label: `Page ${id}` })
let db: PGlite
let migration: string
async function claim(scopes: object[] = [testScope], mode = 'test', reserve = 0.5, daily = 5, maxResults = 50) {
  const result = await db.query<{ result: Claim }>('select public.ad_intelligence_claim($1::jsonb,$2,$3,$4,120,300,$5) as result', [JSON.stringify(scopes), reserve, daily, maxResults, mode])
  return result.rows[0].result
}
async function transition(run: Claim['run'], operation: string, payload: object, lease: string | null = run.lease_key) {
  const result = await db.query<{ result: { owned: boolean } }>('select public.ad_intelligence_transition($1,$2,$3,$4::jsonb) as result', [run.id, lease, operation, JSON.stringify(payload)])
  return result.rows[0].result
}
async function importing(scopes: object[] = [testScope], mode = 'test', maxResults = 50) {
  let current = await claim(scopes, mode, 0.5, 5, maxResults)
  await transition(current.run, 'submitted', { providerRunId: `run_${current.run.id.replaceAll('-', '')}`, datasetId: 'dataset' })
  current = await claim(scopes, mode, 0.5, 5, maxResults)
  await transition(current.run, 'ready', { datasetId: 'dataset' })
  return claim(scopes, mode, 0.5, 5, maxResults)
}
function ad(id: string, source: string, active: boolean | null = true, page = '10001', extra: Record<string, unknown> = {}): NormalizedAd {
  return normalizeAd({ adArchiveId: id, pageId: page, pageName: `Advertiser ${page}`, isActive: active, startDateFormatted: '2026-09-01', snapshot: { body: { text: 'Mauritius garden hose MUR 550.50. Free delivery' }, title: 'Garden hose reel', ctaText: 'Shop now', linkUrl: 'https://garden.mu/products/hose' }, ...extra }, source)!
}
async function commit(current: Claim, ads: NormalizedAd[], extra: Record<string, unknown> = {}) {
  return transition(current.run, 'commit', { offset: current.run.dataset_offset, nextOffset: current.run.dataset_offset + ads.length, ads, rejected: 0, explicitComplete: true, explicitIncomplete: false, finished: true, refreshHours: 24, ...extra })
}
async function dashboard(filters: Record<string, unknown> = {}) {
  const result = await db.query<{ result: IntelligenceDashboard }>('select public.ad_intelligence_dashboard($1::jsonb,$2::jsonb) as result', [JSON.stringify({ status: 'all', page: 1, pageSize: 24, ...filters }), JSON.stringify({ MBM: '10001', DBM: '10002' })])
  return result.rows[0].result
}
async function count(table: string) { return Number((await db.query<{ n: number }>(`select count(*) as n from public.${table}`)).rows[0].n) }

beforeAll(async () => {
  db = new PGlite()
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls;')
  migration = await readFile(new URL('../../scripts/20260926_ad_intelligence.sql', import.meta.url), 'utf8')
  await db.exec(migration)
})
beforeEach(async () => { await db.exec('reset role; truncate public.ad_intelligence_observations, public.ad_intelligence_page_snapshots, public.ad_intelligence_ads, public.ad_intelligence_pages, public.ad_intelligence_runs, public.ad_intelligence_scopes cascade;') })
afterAll(async () => { await db?.close() })

describe('migration and access boundaries', () => {
  it('reapplies without changing existing observations', async () => {
    const current = await importing()
    await commit(current, [ad('1', current.scope.source_url)])
    await db.exec(migration)
    expect(await count('ad_intelligence_observations')).toBe(1)
  })
  it('enables RLS on every module table', async () => {
    const result = await db.query<{ relrowsecurity: boolean }>("select relrowsecurity from pg_class where relname like 'ad_intelligence_%' and relkind='r'")
    expect(result.rows).toHaveLength(6)
    expect(result.rows.every(row => row.relrowsecurity)).toBe(true)
  })
  it.each(['anon', 'authenticated'])('denies %s both table reads and RPC calls', async role => {
    await db.exec(`set role ${role}`)
    await expect(db.query('select ad_id from public.ad_intelligence_ads')).rejects.toThrow(/permission denied/)
    await expect(dashboard()).rejects.toThrow(/permission denied/)
    await expect(claim()).rejects.toThrow(/permission denied/)
  })
  it('allows service-role RPC execution but forbids mutation of immutable snapshots', async () => {
    await db.exec('set role service_role')
    const current = await importing()
    await commit(current, [ad('1', current.scope.source_url)])
    expect((await dashboard()).total).toBe(1)
    await expect(db.exec("update public.ad_intelligence_observations set page_id='2'")).rejects.toThrow(/permission denied/)
    await db.exec('reset role')
    await expect(db.exec('delete from public.ad_intelligence_observations')).rejects.toThrow(/immutable/)
  })
})

describe('leases, test eligibility and atomic reservations', () => {
  it('permits only one concurrent test reservation', async () => {
    const results = await Promise.all([claim(), claim(), claim()])
    expect(results.filter(result => result.run)).toHaveLength(1)
    expect(await count('ad_intelligence_runs')).toBe(1)
  })
  it('does not start another test after the first completes', async () => {
    const current = await importing()
    await commit(current, [])
    expect((await claim()).status).toBe('test_exists')
  })
  it.each([null, '00000000-0000-0000-0000-000000000001'])('rejects a null or wrong lease (%s)', async lease => {
    const current = await claim()
    expect((await transition(current.run, 'submitted', { providerRunId: 'wrong' }, lease)).owned).toBe(false)
  })
  it('rejects a null lease after release and completion', async () => {
    const current = await importing()
    await commit(current, [])
    expect((await transition(current.run, 'commit', { ads: [], offset: 0, nextOffset: 0, finished: true }, null)).owned).toBe(false)
  })
  it('rejects expired and null stored lease expirations', async () => {
    const current = await claim()
    await db.query('update public.ad_intelligence_runs set lease_until=null where id=$1', [current.run.id])
    expect((await transition(current.run, 'submitted', { providerRunId: 'x' })).owned).toBe(false)
    await db.query("update public.ad_intelligence_runs set lease_until=now()-interval '1 second' where id=$1", [current.run.id])
    expect((await transition(current.run, 'submitted', { providerRunId: 'x' })).owned).toBe(false)
  })
  it('quarantines an expired submission and never reposts it', async () => {
    const current = await claim()
    await db.query("update public.ad_intelligence_runs set lease_until=now()-interval '1 second' where id=$1", [current.run.id])
    expect((await claim()).status).toBe('test_exists')
    expect((await db.query<{ status: string }>('select status from public.ad_intelligence_runs')).rows[0].status).toBe('uncertain')
  })
  it('retains uncertain reservations across UTC days', async () => {
    const current = await claim([pageScope()], 'recurring', 0.5, 0.5)
    await transition(current.run, 'uncertain', { error: 'Unconfirmed provider launch' })
    await db.exec("update public.ad_intelligence_runs set budget_day=current_date-1")
    expect((await claim([pageScope('10002')], 'recurring', 0.5, 0.5)).status).toBe('budget')
  })
  it('enforces one active run globally and the daily reservation cap', async () => {
    const first = await claim([pageScope(), pageScope('10002')], 'recurring', 0.5, 1)
    expect((await claim([pageScope('10003')], 'recurring', 0.5, 1)).status).toBe('busy')
    await transition(first.run, 'uncertain', { error: 'Unknown outcome' })
    const second = await claim([pageScope('10002')], 'recurring', 0.5, 1)
    await transition(second.run, 'uncertain', { error: 'Unknown outcome' })
    expect((await claim([pageScope('10003')], 'recurring', 0.5, 1)).status).toBe('budget')
  })
  it.each([[0.51, 50], [0.5, 51]])('rejects oversized one-off tests', async (reserve, max) => {
    await expect(claim([testScope], 'test', reserve, 5, max)).rejects.toThrow(/bounded Mauritius/)
  })
})

describe('persisted retries, backoff and quarantine', () => {
  async function runRow(id: string) {
    return (await db.query<{ status: string; attempts: number; error: string | null; lease_until: string | null; wait_seconds: number }>(
      'select status, attempts, error, lease_until, extract(epoch from lease_until - now()) as wait_seconds from public.ad_intelligence_runs where id=$1', [id])).rows[0]
  }
  it('a working-run release never counts as an attempt', async () => {
    let current = await claim([pageScope()], 'recurring')
    await transition(current.run, 'submitted', { providerRunId: 'run_working' })
    for (let i = 0; i < 8; i++) {
      await db.query('update public.ad_intelligence_runs set lease_until=now() where id=$1', [current.run.id])
      current = await claim([pageScope()], 'recurring')
      expect((await transition(current.run, 'release', {})).owned).toBe(true)
    }
    expect(await runRow(current.run.id)).toMatchObject({ status: 'polling', attempts: 0 })
  })
  it('backs off exponentially, keeps the cursor and resets on progress', async () => {
    let current = await importing([pageScope()], 'recurring')
    await db.query('update public.ad_intelligence_runs set dataset_offset=20 where id=$1', [current.run.id])
    const waits: number[] = []
    for (let i = 0; i < 3; i++) {
      expect((await transition(current.run, 'retry', { error: 'The dataset read was unavailable.' })).owned).toBe(true)
      const row = await runRow(current.run.id)
      expect(row).toMatchObject({ status: 'importing', attempts: i + 1, error: 'The dataset read was unavailable.' })
      waits.push(Number(row.wait_seconds))
      await db.query('update public.ad_intelligence_runs set lease_until=now() where id=$1', [current.run.id])
      current = await claim([pageScope()], 'recurring')
      expect(current.run.dataset_offset).toBe(20)
    }
    expect(waits[0]).toBeGreaterThan(55); expect(waits[0]).toBeLessThanOrEqual(60)
    expect(waits[1]).toBeGreaterThan(115); expect(waits[1]).toBeLessThanOrEqual(120)
    expect(waits[2]).toBeGreaterThan(235); expect(waits[2]).toBeLessThanOrEqual(240)
    await transition(current.run, 'commit', { offset: 20, nextOffset: 21, ads: [ad('1', current.scope.source_url)], rejected: 0, finished: false })
    expect(await runRow(current.run.id)).toMatchObject({ status: 'importing', attempts: 0 })
  })
  it('quarantines an exhausted run, keeps its reservation and history, and lets another scope progress', async () => {
    let current = await importing([pageScope(), pageScope('10002')], 'recurring')
    await transition(current.run, 'commit', { offset: 0, nextOffset: 1, ads: [ad('1', current.scope.source_url)], rejected: 0, finished: false })
    const brokenId = current.run.id
    for (let i = 0; i < 6; i++) {
      await db.query('update public.ad_intelligence_runs set lease_until=now() where id=$1', [brokenId])
      current = await claim([pageScope(), pageScope('10002')], 'recurring')
      expect(current.run.id).toBe(brokenId)
      expect((await transition(current.run, 'retry', { error: 'The dataset read was unavailable.' })).owned).toBe(true)
    }
    const quarantined = await runRow(brokenId)
    expect(quarantined.status).toBe('failed')
    expect(quarantined.attempts).toBe(6)
    expect(quarantined.error).toMatch(/Retry ceiling reached/)
    expect(quarantined.lease_until).toBeNull()
    expect(await count('ad_intelligence_observations')).toBe(1)
    expect((await db.query<{ reserved_usd: string; provider_run_id: string }>('select reserved_usd, provider_run_id from public.ad_intelligence_runs where id=$1', [brokenId])).rows[0]).toMatchObject({ reserved_usd: '0.5000', provider_run_id: expect.stringMatching(/^run_/) })
    const scopes = await db.query<{ scope_id: string; deferred: boolean }>("select scope_id, next_due > now() + interval '5 hours' as deferred from public.ad_intelligence_scopes order by scope_id")
    expect(scopes.rows.find(row => row.scope_id === 'page:10001')?.deferred).toBe(true)
    const next = await claim([pageScope(), pageScope('10002')], 'recurring')
    expect(next.run.scope_id).toBe('page:10002')
    expect(next.run.status).toBe('reserved')
  })
  it('a quarantined run never accepts further transitions even with its old lease restored', async () => {
    const current = await importing([pageScope()], 'recurring')
    const release = () => db.query("update public.ad_intelligence_runs set lease_until=now()+interval '1 minute', lease_key=$2 where id=$1", [current.run.id, current.run.lease_key])
    for (let i = 0; i < 6; i++) {
      await release()
      expect((await transition(current.run, 'retry', { error: 'x' })).owned).toBe(true)
    }
    expect((await runRow(current.run.id)).status).toBe('failed')
    await release()
    expect((await transition(current.run, 'commit', { offset: 0, nextOffset: 0, ads: [], finished: true })).owned).toBe(false)
    expect((await transition(current.run, 'retry', { error: 'x' })).owned).toBe(false)
    expect((await runRow(current.run.id)).attempts).toBe(6)
  })
})

describe('immutable observations, checkpoints and completeness', () => {
  it('atomically deduplicates ads and advances the saved cursor', async () => {
    const current = await importing()
    const item = ad('1', current.scope.source_url)
    await commit(current, [item, item], { finished: false })
    const next = await claim()
    expect(next.run.dataset_offset).toBe(2)
    expect(await count('ad_intelligence_observations')).toBe(1)
    expect((await commit(current, [item])).owned).toBe(false)
    expect((await transition(next.run, 'commit', { offset: 0, nextOffset: 1, ads: [item] })).owned).toBe(false)
    await commit(next, [])
    expect((await dashboard()).total).toBe(1)
  })
  it('rolls back the entire batch when any row has no stable identity', async () => {
    const current = await importing()
    await expect(commit(current, [ad('1', current.scope.source_url), { ...ad('2', current.scope.source_url), ad_id: '' }])).rejects.toThrow(/identity/)
    expect(await count('ad_intelligence_observations')).toBe(0)
    expect((await db.query<{ dataset_offset: number }>('select dataset_offset from public.ad_intelligence_runs')).rows[0].dataset_offset).toBe(0)
  })
  it('creates a comparable snapshot only for an explicitly complete page', async () => {
    const current = await importing([pageScope()], 'recurring')
    await commit(current, [ad('1', current.scope.source_url, true), ad('2', current.scope.source_url, false)])
    expect((await db.query<{ active_count: number }>('select active_count from public.ad_intelligence_page_snapshots')).rows[0].active_count).toBe(1)
  })
  it.each(['unknown', 'incomplete', 'unconfirmed', 'rejected', 'wrong-page', 'capped'])('does not certify %s results as comparable', async reason => {
    const current = await importing([pageScope()], 'recurring', reason === 'capped' ? 1 : 50)
    const item = ad('1', current.scope.source_url, reason === 'unknown' ? null : true, reason === 'wrong-page' ? '10002' : '10001')
    await commit(current, [item], { explicitComplete: reason !== 'unconfirmed', explicitIncomplete: reason === 'incomplete', rejected: reason === 'rejected' ? 1 : 0 })
    expect(await count('ad_intelligence_page_snapshots')).toBe(0)
    expect((await db.query<{ status: string }>('select status from public.ad_intelligence_runs')).rows[0].status).toBe('partial')
  })
  it('rejects reassignment of a stable ad ID to a different page', async () => {
    const first = await importing([pageScope()], 'recurring')
    await commit(first, [ad('1', first.scope.source_url)])
    const second = await importing([pageScope('10002')], 'recurring')
    await commit(second, [ad('1', second.scope.source_url, true, '10002')])
    expect(await count('ad_intelligence_observations')).toBe(1)
    expect(await count('ad_intelligence_page_snapshots')).toBe(1)
  })
  it('never infers inactivity from absence, but records explicit inactive observations', async () => {
    const first = await importing([pageScope()], 'recurring')
    await commit(first, [ad('1', first.scope.source_url), ad('2', first.scope.source_url)])
    await db.exec('update public.ad_intelligence_scopes set next_due=now()')
    const second = await importing([pageScope()], 'recurring')
    await commit(second, [ad('1', second.scope.source_url, false)])
    const data = await dashboard()
    expect(data.ads.find(item => item.ad_id === '1')?.is_active).toBe(false)
    expect(data.ads.find(item => item.ad_id === '2')?.is_active).toBe(true)
    expect(data.overview.activity[0]).toMatchObject({ previous: 2, current: 0, change: -2 })
    const result = await db.query<{ result: ObservationHistoryPage }>('select public.ad_intelligence_history($1,1,1) as result', ['1'])
    expect(result.rows[0].result).toMatchObject({ total: 2, pageSize: 1 })
    expect(result.rows[0].result.observations).toHaveLength(1)
  })
  it('serves bounded filters, price decimals, unknown status and empty-creative exclusions', async () => {
    const current = await importing()
    const empty = (id: string) => normalizeAd({ adArchiveId: id, pageId: '10002' }, current.scope.source_url)!
    await commit(current, [ad('1', current.scope.source_url), ad('2', current.scope.source_url), empty('3'), empty('4')])
    expect((await dashboard({ page: 2, pageSize: 1 })).ads).toHaveLength(1)
    expect((await dashboard({ status: 'unknown' })).total).toBe(2)
    expect((await dashboard({ minPrice: 550.5, maxPrice: 550.5 })).total).toBe(2)
    expect((await dashboard({ keyword: 'hose', minAge: 1 })).total).toBe(2)
    const patterns = (await dashboard()).overview.patterns.filter(item => item.kind === 'creative')
    expect(patterns).toHaveLength(1)
    expect(patterns[0].ads).toBe(2)
    expect((await dashboard({ ecommerce: true })).total).toBe(2)
    expect((await dashboard({ pageSize: 200 })).pageSize).toBe(200)
    expect((await dashboard({ pageSize: 201 })).pageSize).toBe(200)
  })
  it('lists one dense row per advertiser with observed counts, signals and bounded paging', async () => {
    const current = await importing()
    const plain = (id: string, page: string) => normalizeAd({ adArchiveId: id, pageId: page, pageName: `Bank ${page}`, isActive: true, snapshot: { body: { text: 'Open a savings account today' }, title: 'Savings' } }, current.scope.source_url)!
    await commit(current, [ad('1', current.scope.source_url), ad('2', current.scope.source_url), ad('3', current.scope.source_url, false, '10002'), plain('4', '10003'), plain('5', '10003')])
    const directory = async (filters: Record<string, unknown> = {}) => (await db.query<{ result: AdvertiserDirectory }>('select public.ad_intelligence_advertisers($1::jsonb) as result', [JSON.stringify(filters)])).rows[0].result
    const ecommerce = await directory({ ecommerce: true, status: 'all' })
    expect(ecommerce.total).toBe(2)
    expect(ecommerce.summary).toMatchObject({ pages: 3, ecommercePages: 2, activePages: 2 })
    expect(ecommerce.advertisers[0]).toMatchObject({ page_id: '10001', total_ads: 2, active_ads: 2, ecommerce_ads: 2, min_price: 550.5, max_price: 550.5, domains: ['garden.mu'] })
    expect(ecommerce.advertisers[0].evidence).toEqual(expect.arrayContaining(['free delivery', 'shop now', 'product or shop destination']))
    expect(ecommerce.advertisers[1]).toMatchObject({ page_id: '10002', active_ads: 0 })
    // Default status hides pages with nothing active; the bank page is hidden by the ecommerce filter, not by absence.
    expect((await directory({ ecommerce: true })).advertisers.map(row => row.page_id)).toEqual(['10001'])
    expect((await directory({ ecommerce: false, status: 'all' })).total).toBe(3)
    expect((await directory({ status: 'all', sort: 'name' })).advertisers.map(row => row.page_name)).toEqual(['Advertiser 10001', 'Advertiser 10002', 'Bank 10003'])
    // Both garden pages share the garden.mu destination; the bank page does not, so a domain keyword excludes it.
    expect((await directory({ status: 'all', keyword: 'garden' })).advertisers.map(row => row.page_id)).toEqual(['10001', '10002'])
    expect((await directory({ status: 'all', keyword: '10003' })).advertisers.map(row => row.page_id)).toEqual(['10003'])
    expect(await directory({ status: 'all', page: 2, pageSize: 2 })).toMatchObject({ total: 3, page: 2, pageSize: 2 })
    expect((await directory({ status: 'all', page: 2, pageSize: 2 })).advertisers).toHaveLength(1)
    expect((await directory({ pageSize: 9999 })).pageSize).toBe(500)
    await db.exec('set role authenticated')
    await expect(db.query("select public.ad_intelligence_advertisers('{}'::jsonb)")).rejects.toThrow()
  })
})
