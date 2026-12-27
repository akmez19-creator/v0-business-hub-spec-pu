import { type NextRequest } from 'next/server'
import { allowedDataPath, isRead } from '@/lib/admin-account-panel/policy'
import { phoneContext, phoneFetch } from '@/lib/admin-account-panel/server'

export const dynamic = 'force-dynamic'
// The browser may need the delivery calendar, never the AI prompts stored
// on the same row. Server-side actions keep their own scoped reads.
const calendar = new Set(['id', 'holidays', 'cutoff_time', 'delivery_day_scheme', 'pinned_delivery_date', 'page_mappings'])
function safeSettingsAccess(url: URL, method: string) {
  if (!url.pathname.startsWith('/rest/')) return true
  const select = url.searchParams.getAll('select')
  if (url.pathname !== '/rest/v1/extension_settings') {
    return !select.some(fields => /extension_settings/i.test(fields))
  }
  return isRead(method) && select.length === 1 && select[0].split(',').every(field => calendar.has(field.trim())) &&
    [...url.searchParams.keys()].every(key => ['select', 'id', 'offset', 'limit'].includes(key))
}
const denied = () => Response.json({ message: 'Account view unavailable or read-only.' }, { status: 403 })
async function handle(request: NextRequest) {
  const view = await phoneContext()
  if (!view || (!isRead(request.method) && (!view.canWrite || request.headers.get('origin') !== request.nextUrl.origin))) return denied()
  const path = request.nextUrl.searchParams.get('resource')
  if (path === 'me' && request.method === 'GET') {
    return Response.json({ data: { user: { id: view.targetId, email: view.email } }, error: null },
      { headers: { 'Cache-Control': 'private, no-store' } })
  }
  if (!path || !allowedDataPath(path, request.method)) return denied()
  const url = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!)
  url.pathname = path
  url.search = request.nextUrl.searchParams.get('query') || ''
  if (!safeSettingsAccess(url, request.method)) return denied()
  const headers = new Headers()
  for (const name of ['accept', 'content-type', 'prefer', 'range', 'range-unit', 'x-upsert', 'cache-control']) {
    const value = request.headers.get(name)
    if (value) headers.set(name, value)
  }
  // Reject alternative PostgREST response formats that bypass JSON redaction.
  if (path.startsWith('/rest/') && !/^(\*\/\*|application\/(json|vnd\.pgrst\.object\+json))$/.test(headers.get('accept') || '*/*')) return denied()
  const result = await phoneFetch(view, url, { method: request.method, headers,
    body: isRead(request.method) ? undefined : await request.arrayBuffer() })
  const outbound = new Headers({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
  for (const name of ['content-type', 'content-range', 'preference-applied', 'range-unit']) {
    const value = result.headers.get(name)
    if (value) outbound.set(name, value)
  }
  return new Response(result.body, { status: result.status, headers: outbound })
}
export { handle as GET, handle as HEAD, handle as POST, handle as PUT, handle as PATCH, handle as DELETE }
