import assert from 'node:assert/strict'
import { createClient } from '@supabase/supabase-js'
import { createServerClient } from '@supabase/ssr'

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  const admin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const anon = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  const base = `http://localhost:${process.env.PORT || 3000}/api/facebook-ads/purchase-tests`
  assert.ok([401, 403].includes((await fetch(base)).status))
  const anonymousLedger = await anon.from('ads_purchase_tests').select('id')
  assert.ok(anonymousLedger.error || anonymousLedger.data?.length === 0)
  const anonymousRpc = await anon.rpc('ads_purchase_reconciliation', { p_since: '2026-10-02', p_until: '2026-10-15', p_campaign_ads: {} })
  assert.ok(anonymousRpc.error)
  const { data: link, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: 'v0-verify@example.com' })
  assert.ifError(error)
  const { data: verified, error: verifyError } = await anon.auth.verifyOtp({ token_hash: link!.properties.hashed_token, type: 'magiclink' })
  assert.ifError(verifyError)
  const signedLedger = await anon.from('ads_purchase_tests').select('id')
  assert.ok(signedLedger.error || signedLedger.data?.length === 0)
  const signedRpc = await anon.rpc('ads_purchase_reconciliation', { p_since: '2026-10-02', p_until: '2026-10-15', p_campaign_ads: {} })
  assert.ok(signedRpc.error)
  const jar = new Map<string, string>()
  const ssr = createServerClient(url, key, { cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: cs => { for (const c of cs) jar.set(c.name, c.value) } } })
  await ssr.auth.setSession(verified.session!)
  const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
  const headers = { Cookie: cookie, 'Content-Type': 'application/json' }
  const reportRes = await fetch(`${base}?since=2026-10-02&until=2026-10-15`, { headers })
  const report = await reportRes.json()
  assert.equal(reportRes.status, 200, JSON.stringify(report))
  const total = report.rows.find((r: { key: string }) => r.key === '__total')
  const buckets = report.rows.filter((r: { key: string }) => r.key !== '__total')
  assert.equal(buckets.reduce((sum: number, r: { booked_rows: number }) => sum + Number(r.booked_rows), 0), Number(total.booked_rows))
  assert.equal(Number(total.booked_rows) + Number(total.cancelled_rows), Number(total.total_rows))
  console.log('Live reconciliation:', { totalRows: total.total_rows, booked: total.booked_rows, cancelled: total.cancelled_rows, delivered: total.delivered_rows, candidates: report.candidates.length, structurallyBlocked: report.candidates.filter((c: { blocker: string | null }) => c.blocker).length })
  assert.equal((await fetch(`${base}?since=2026-02-30&until=2026-10-15`, { headers })).status, 400)
  assert.equal((await fetch(base, { method: 'POST', headers, body: JSON.stringify({ action: 'prepare', campaignId: report.candidates[0]?.id, budgetMinor: 700, days: 7 }) })).status, 400)
  assert.equal((await fetch(base, { method: 'POST', headers: { ...headers, 'sec-fetch-site': 'cross-site' }, body: '{}' })).status, 403)
  const candidate = report.candidates.find((c: { blocker: string | null }) => !c.blocker)
  if (candidate) {
    const check = await fetch(base, { method: 'POST', headers, body: JSON.stringify({ action: 'check', campaignId: candidate.id }) })
    console.log('Meta validate-only:', check.status, await check.json())
  }
  console.log('Live safety checks passed. No campaign, budget, ad, order or purchase event was created or changed.')
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
