export const PRIMARY_ORIGIN = 'https://www.madebymoris.co'

const previousHosts = new Set(['www.akmez.tech', 'akmez.tech', 'madebymoris.vercel.app'])

// Redirect page visits only. Old extensions, webhooks, form submissions and
// in-flight app navigations must keep their original authentication context.
export function primaryPageUrl(request: Request): URL | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  const url = new URL(request.url)
  if (!previousHosts.has(url.hostname)) return null
  const dest = request.headers.get('sec-fetch-dest')
  if ((dest && dest !== 'document') || request.headers.has('rsc') || request.headers.has('next-action')) return null
  const path = url.pathname
  const entry = path === '/' || path === '/auth/login' || path === '/auth/sign-up'
  const customer = /^\/(shop|reply)(\/|$)/.test(path)
  const staff = /^\/(dashboard|supplier)(\/|$)/.test(path)
  if (!entry && !customer && !staff) return null
  // Assign fields instead of resolving a user-controlled path against the host.
  const target = new URL(PRIMARY_ORIGIN)
  target.pathname = path
  target.search = url.search
  return target
}

// A previously installed service worker may deliver the old host's HTML.
// Run once on document load, never inside the admin account phone.
export const legacyDashboardBootstrap = `(() => {
  if (window.top !== window || !${JSON.stringify([...previousHosts])}.includes(location.hostname)) return
  const url = new URL(location.href)
  if (!['dashboard', 'supplier'].includes(url.pathname.split('/')[1])) return
  url.host = '${new URL(PRIMARY_ORIGIN).host}'
  url.protocol = 'https:'
  location.replace(url.href)
})()`
