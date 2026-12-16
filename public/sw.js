// Makes the site installable ("Install app" in Chrome). Nothing is cached: rounds, stock and money must always be
// live, so every request goes to the network; only a page opened with no connection gets a short offline notice.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return
  // Let the browser follow cross-domain redirects directly on the former site.
  if (['akmez.tech', 'www.akmez.tech', 'madebymoris.vercel.app'].includes(self.location.hostname)) return
  event.respondWith(
    fetch(event.request).catch(
      () =>
        new Response(
          '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline</title>' +
            '<body style="margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#0b111a;color:#e6edf3;font-family:system-ui,sans-serif;text-align:center;padding:24px">' +
            '<div><h1 style="font-size:20px">No connection</h1><p style="opacity:.7">Check your internet, then pull down to reload.</p></div>',
          { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
        ),
    ),
  )
})
