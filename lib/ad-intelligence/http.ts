import { FilterError } from './filters'
import { IntelligenceAccessError } from './guards'

export const privateHeaders = { 'Cache-Control': 'private, no-store, max-age=0', 'X-Content-Type-Options': 'nosniff' }

export function intelligenceErrorResponse(error: unknown) {
  const status = error instanceof IntelligenceAccessError ? error.status : error instanceof FilterError ? 400 : 503
  const message = error instanceof IntelligenceAccessError || error instanceof FilterError
    ? error.message : 'Ad Intelligence is temporarily unavailable. Check the saved collection state before retrying.'
  return Response.json({ error: message }, { status, headers: { ...privateHeaders, ...(status === 503 ? { 'Retry-After': '15' } : {}) } })
}
