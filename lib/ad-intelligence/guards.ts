import { timingSafeEqual } from 'node:crypto'

export class IntelligenceAccessError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message)
    this.name = 'IntelligenceAccessError'
  }
}

export function canReadIntelligence(profile: { role?: string; approved?: boolean | null } | null | undefined) {
  return Boolean(profile && (profile.role === 'admin' || profile.role === 'manager' && profile.approved === true))
}

export function validCronAuthorization(header: string | null, secret: string | undefined) {
  if (!secret || secret.length < 32 || !header) return false
  const expected = Buffer.from(`Bearer ${secret}`)
  const received = Buffer.from(header)
  return received.length === expected.length && timingSafeEqual(received, expected)
}

export function requireSameOrigin(request: Request) {
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  if (!origin || origin !== new URL(request.url).origin || site && site !== 'same-origin') {
    throw new IntelligenceAccessError(403, 'Collection must be requested from this application.')
  }
}
