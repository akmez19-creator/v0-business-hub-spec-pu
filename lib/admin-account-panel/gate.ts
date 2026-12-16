import { NextRequest, NextResponse } from 'next/server'
import { PANEL_COOKIE, readCapability, isId } from './capability'
import { panelSecret, sealContext } from './context'
import { allowedRequest, FRAME_HEADER, FRAME_PARAM, INTERNAL_HEADER, LOOKUP_ROUTE, isRead } from './policy'

export function frameId(request: NextRequest) {
  const direct = request.headers.get(FRAME_HEADER) ?? request.nextUrl.searchParams.get(FRAME_PARAM)
  if (direct !== null) return direct
  const ref = request.headers.get('referer')
  if (ref) {
    try {
      const url = new URL(ref)
      if (url.origin === request.nextUrl.origin && url.searchParams.has(FRAME_PARAM)) return url.searchParams.get(FRAME_PARAM)
    } catch { /* malformed referrer has no authority */ }
  }
  // An unmarked frame must never fall through to the surrounding admin login.
  return request.headers.get('sec-fetch-dest') === 'iframe' &&
    /^\/(dashboard|supplier)(\/|$)/.test(request.nextUrl.pathname) ? '' : null
}

function reject(message: string, status = 403) {
  return new NextResponse(message, { status, headers: { 'Cache-Control': 'private, no-store', 'Content-Type': 'text/plain; charset=utf-8', 'x-phone-denied': '1' } })
}

export async function phoneGate(request: NextRequest, id: string, actor: string | undefined) {
  const secret = panelSecret()
  const view = actor && isId(id) && readCapability(request.cookies.get(PANEL_COOKIE)?.value, secret, actor)
  if (!view || view.viewId !== id) return reject('This view has ended. Open the account again.', 409)
  const dest = request.headers.get('sec-fetch-dest')
  const site = request.headers.get('sec-fetch-site')
  if ((site && site !== 'same-origin') || dest === 'document' ||
      (!isRead(request.method) && request.headers.get('origin') !== request.nextUrl.origin)) return reject('Invalid phone request.')
  const path = request.nextUrl.pathname
  if (!allowedRequest(path, request.method, view.mode === 'actions')) {
    return reject(view.mode === 'read' ? 'Read-only. Enable actions in the account panel first.' : 'This operation is unavailable inside the phone.')
  }
  // For hard navigations started by native pages, restore the marker before
  // booting the app. No fallback to another person's currently active view.
  if (dest === 'iframe' && isRead(request.method) && !request.nextUrl.searchParams.has(FRAME_PARAM)) {
    const next = request.nextUrl.clone()
    next.searchParams.set(FRAME_PARAM, id)
    return NextResponse.redirect(next)
  }
  const url = new URL('/rest/v1/profiles', process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.NEXT_PUBLIC_DB_SUPABASE_URL)
  url.searchParams.set('select', 'id,role,approved,email')
  url.searchParams.set('id', 'in.(' + view.actorId + ',' + view.targetId + ')')
  const result = await fetch(url, {
    headers: { apikey: secret, Authorization: 'Bearer ' + secret }, cache: 'no-store', redirect: 'error',
  }).catch(() => null)
  if (!result?.ok) return reject('Could not verify account access. Please retry.', 503)
  const profiles = await result.json()
  const admin = profiles.find((row: { id: string }) => row.id === view.actorId)
  const target = profiles.find((row: { id: string }) => row.id === view.targetId)
  if (admin?.role !== 'admin' || !target || (!target.approved && target.role !== 'admin')) return reject('Account access is unavailable.')
  const canWrite = path !== LOOKUP_ROUTE && view.mode === 'actions' && !isRead(request.method)
  const headers = new Headers(request.headers)
  headers.set(INTERNAL_HEADER, sealContext({ ...view, role: target.role, email: target.email, canWrite }, secret))
  // A native code path cannot accidentally open the parent login from cookies.
  headers.delete('cookie')
  headers.delete('authorization')
  headers.delete(FRAME_HEADER)
  if (canWrite) console.info('[admin-account-panel] action request', {
    actorId: view.actorId, targetId: view.targetId, viewId: view.viewId, method: request.method, path,
  })
  const response = NextResponse.next({ request: { headers } })
  response.headers.set('Cache-Control', 'private, no-store, max-age=0')
  response.headers.set('Referrer-Policy', 'same-origin')
  response.headers.set('Content-Security-Policy', "frame-ancestors 'self'")
  return response
}
