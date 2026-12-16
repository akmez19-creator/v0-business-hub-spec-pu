import { expect, test } from 'vitest'
import { primaryPageUrl, legacyDashboardBootstrap } from './primary-domain'
import { deliveryMessage } from './customer-brand'

const legacy = (path: string, init?: RequestInit) => new Request('https://www.akmez.tech' + path, init)

test('move new visits and preserve the full path and query', () => {
  for (const path of ['/', '/auth/login?next=%2Fdashboard', '/shop/search?q=blue%20bag', '/reply/Ab12Cd34']) {
    expect(primaryPageUrl(legacy(path))?.href).toBe('https://www.madebymoris.co' + path)
  }
  expect(primaryPageUrl(new Request('https://www.madebymoris.co/'))).toBeNull()
  expect(primaryPageUrl(new Request('https://preview.vercel.app/'))).toBeNull()
  expect(primaryPageUrl(new Request('https://madebymoris.vercel.app/reply/abc'))?.hostname).toBe('www.madebymoris.co')
  expect(deliveryMessage('Visit https://madebymoris.vercel.app/shop')).toContain('https://www.madebymoris.co/shop')
})

test('move dashboard visits with or without an existing session and keep account frames local', () => {
  expect(primaryPageUrl(legacy('/dashboard'))?.href).toBe('https://www.madebymoris.co/dashboard')
  expect(primaryPageUrl(legacy('/dashboard/inbox', { headers: { cookie: 'session=example', 'sec-fetch-dest': 'document' } }))?.href).toBe('https://www.madebymoris.co/dashboard/inbox')
  expect(primaryPageUrl(legacy('/dashboard/orders', { method: 'POST' }))).toBeNull()
  expect(primaryPageUrl(legacy('/dashboard', { headers: { rsc: '1' } }))).toBeNull()
  expect(primaryPageUrl(new Request('https://www.madebymoris.co/dashboard'))).toBeNull()
  expect(primaryPageUrl(legacy('/dashboard/orders?day=1'))?.href).toBe('https://www.madebymoris.co/dashboard/orders?day=1')
  expect(primaryPageUrl(legacy('/dashboard', { headers: { 'sec-fetch-dest': 'iframe' } }))).toBeNull()
})

test('leave API, callbacks, writes, and client-side requests on their original host', () => {
  for (const path of ['/api/extension', '/api/webhooks/whatsapp', '/api/cron/inbox-reconcile', '/auth/callback?code=example', '/manifest.webmanifest', '//example.org']) {
    expect(primaryPageUrl(legacy(path))).toBeNull()
  }
  expect(primaryPageUrl(legacy('/reply/example', { method: 'POST' }))).toBeNull()
  expect(primaryPageUrl(legacy('/shop', { headers: { rsc: '1' } }))).toBeNull()
})

test('forward legacy dashboard documents on startup without moving account frames', () => {
  const run = new Function('window', 'location', legacyDashboardBootstrap)
  const navigate = (href: string, framed = false) => {
    const win: { top?: unknown } = {}
    win.top = framed ? {} : win
    let target = ''
    run(win, { href, hostname: new URL(href).hostname, replace: (url: string) => { target = url } })
    return target
  }
  const old = 'https://www.akmez.tech/dashboard/inbox?day=1#today'
  expect(navigate(old)).toBe('https://www.madebymoris.co/dashboard/inbox?day=1#today')
  expect(navigate(old, true)).toBe('')
  expect(navigate('https://www.madebymoris.co/dashboard')).toBe('')
  expect(navigate('https://akmez.tech/auth/callback')).toBe('')
  expect(navigate('https://akmez.tech/dashboard-other')).toBe('')
})
