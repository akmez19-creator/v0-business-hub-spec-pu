import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { GET, POST } from '../../app/api/campaign-links/route'
import { readCampaignLinks } from './campaign-links'
import { readCampaignLinks as loadDashboard, saveCampaignLink } from './campaign-links-client'

vi.mock('@/lib/supabase/server', () => ({ createClient: () => client }))
vi.mock('@/lib/ads/campaign-links', () => import('./campaign-links'))

// Exercise the real PostgREST query builder over an in-memory HTTP transport.
const transport = vi.fn<typeof fetch>()
const client = createClient('https://offline.invalid', 'unused-test-key', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: transport },
})
const campaignId = (n: number) => '12000000000000' + String(n).padStart(5, '0')
const product = { id: 'product-a', name: 'Demo', price: 100, quantity: 1, is_active: true, image_url: null }
const linked = { campaign_id: campaignId(1), product_id: product.id, products: product }
const request = (fields: Record<string, unknown>) => new Request('https://offline.invalid/api/campaign-links', {
  method: 'POST', body: JSON.stringify({ campaign_id: linked.campaign_id, ...fields }),
})
const page = (rows: unknown[], total = rows.length) => Response.json(rows, {
  headers: { 'content-range': rows.length ? '0-' + (rows.length - 1) + '/' + total : '*/' + total },
})
const params = (index: number) => new URL(String(transport.mock.calls[index][0])).searchParams
const failure = () => Response.json({ message: 'Read or write refused' }, { status: 403 })
beforeEach(() => { transport.mockReset() })
afterEach(() => { vi.unstubAllGlobals() })

describe('dashboard and campaign link API together', () => {
  it.each([1006, 10_006])('restores the last six product links out of %i records and leaves an unrelated campaign alone', async total => {
    const rows = Array.from({ length: total }, (_, i) => {
      const campaign_id = campaignId(i)
      if (i < 97) return { campaign_id, product_id: null, products: null }
      return { ...linked, campaign_id }
    })
    // Simulate the production API cap at the HTTP boundary, below the real query builder.
    transport.mockImplementation(async input => {
      const search = new URL(String(input)).searchParams
      const after = search.get('campaign_id')?.slice(3)
      const rest = after ? rows.filter(row => row.campaign_id > after) : rows
      return page(rest.slice(0, 1000), rest.length)
    })
    vi.stubGlobal('fetch', GET)
    const links = await loadDashboard()
    expect(Object.keys(links)).toHaveLength(total)
    for (const row of rows.slice(-6)) expect(links[row.campaign_id].products?.id).toBe(product.id)
    expect(links[campaignId(0)].product_id).toBeNull()
    expect(links[campaignId(total)]).toBeUndefined()
    expect(transport).toHaveBeenCalledTimes(Math.ceil(total / 1000))
  })

  it('never turns a failed read into an empty set of links', async () => {
    vi.stubGlobal('fetch', GET)
    transport.mockResolvedValueOnce(failure())
    await expect(loadDashboard()).rejects.toThrow()
  })

  it('persists the selected campaign ID and accepts only the confirmed association', async () => {
    const target = { id: linked.campaign_id, name: 'Test campaign', accountId: 'account' }
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => POST(new Request('https://offline.invalid/api/campaign-links', init)))
    transport.mockResolvedValueOnce(page([linked]))
    expect(await saveCampaignLink(target, product.id)).toEqual(linked)
    expect(JSON.parse(String(transport.mock.calls[0][1]?.body))).toMatchObject({
      campaign_id: target.id, campaign_name: target.name, account_id: target.accountId, product_id: product.id,
    })
    transport.mockResolvedValueOnce(failure())
    await expect(saveCampaignLink(target, null)).rejects.toThrow()
    transport.mockResolvedValueOnce(page([{ ...linked, product_id: null, products: null }]))
    expect((await saveCampaignLink(target, null)).product_id).toBeNull()
  })

  it('rejects a success response that refers to a different campaign', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ data: [linked] }))
    await expect(saveCampaignLink({ id: campaignId(2), name: 'Another ad' }, product.id)).rejects.toThrow()
  })
})

describe('campaign links across the Supabase row limit', () => {
  it('reads the full dashboard in unique ID order, including unlinks and hidden products', async () => {
    const first = Array.from({ length: 1000 }, (_, i) => ({ ...linked, campaign_id: campaignId(i) }))
    const last = [
      { campaign_id: campaignId(1000), product_id: null, products: null },
      { campaign_id: campaignId(1001), product_id: 'hidden', products: null },
    ]
    transport.mockResolvedValueOnce(page(first, 1002)).mockResolvedValueOnce(page(last))
    const response = await GET()
    expect(response.status).toBe(200)
    expect((await response.json()).data).toEqual([...first, ...last])
    expect(transport).toHaveBeenCalledTimes(2)
    expect(params(0).get('order')).toBe('campaign_id.asc')
    expect(params(1).get('order')).toBe('campaign_id.asc')
    expect(params(1).get('campaign_id')).toBe('gt.' + campaignId(999))
    expect(params(1).get('select')).toBe('*,products(id,name,price,quantity,image_url,is_active)')
  })

  it.each(['ids', 'picker'] as const)('respects smaller server caps with the %s projection', async view => {
    const second = { ...linked, campaign_id: campaignId(2) }
    transport.mockResolvedValueOnce(page([linked], 2)).mockResolvedValueOnce(page([second]))
    expect(await readCampaignLinks(client, view)).toEqual([linked, second])
    expect(params(0).get('select')).toBe(view === 'ids' ? 'campaign_id,product_id' : 'campaign_id,product_id,products(id,name)')
    expect(params(1).get('campaign_id')).toBe('gt.' + linked.campaign_id)
  })

  it.each([failure, () => page([]), () => page([linked])])('never returns partial data after a failed, empty or repeated later page', async next => {
    transport.mockResolvedValueOnce(page([linked], 2)).mockResolvedValueOnce(next())
    const response = await GET()
    expect(response.status).toBe(500)
    expect(await response.json()).not.toHaveProperty('data')
  })
})

describe('campaign link writes', () => {
  it.each([undefined, '', '  ', false, 0])('rejects %s without touching the stored product', async value => {
    expect((await POST(request({ product_id: value }))).status).toBe(400)
    expect(transport).not.toHaveBeenCalled()
  })

  it('returns the joined saved product and preserves large string campaign IDs', async () => {
    transport.mockResolvedValueOnce(page([{ ...linked, products: [product] }]))
    const response = await POST(request({ product_id: product.id }))
    expect(await response.json()).toEqual({ data: [linked] })
    expect(JSON.parse(String(transport.mock.calls[0][1]?.body))).toMatchObject({ campaign_id: linked.campaign_id, product_id: product.id })
    expect(params(0).get('on_conflict')).toBe('campaign_id')
    expect(params(0).get('select')).toBe('*,products(id,name,price,quantity,image_url,is_active)')
  })

  it('only unlinks on explicit null and confirms that the saved product is null', async () => {
    const saved = { ...linked, product_id: null, products: null }
    transport.mockResolvedValueOnce(page([saved]))
    expect(await (await POST(request({ product_id: null }))).json()).toEqual({ data: [saved] })
    expect(JSON.parse(String(transport.mock.calls[0][1]?.body)).product_id).toBeNull()
  })

  it.each([
    failure, () => page([]), () => page([linked, linked]), () => page([{ ...linked, campaign_id: campaignId(2) }]),
    () => page([{ ...linked, product_id: null }]), () => page([{ ...linked, products: null }]),
  ])('refuses a failed, missing, ambiguous or mismatched save result', async reply => {
    transport.mockResolvedValueOnce(reply())
    const response = await POST(request({ product_id: product.id }))
    expect(response.status).toBe(500)
    expect(await response.json()).not.toHaveProperty('data')
  })
})
