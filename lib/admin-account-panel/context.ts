import { createHmac, timingSafeEqual } from 'node:crypto'
import type { PanelCapability } from './capability'
import type { UserRole } from '@/lib/types'

export type PhoneContext = PanelCapability & {
  role: UserRole
  email: string
  canWrite: boolean
}

export function panelSecret() {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.DB_SUPABASE_SERVICE_ROLE_KEY || ''
}

function sign(value: string, secret: string) {
  if (!secret) throw new Error('Missing account panel configuration')
  return createHmac('sha256', secret).update('verified-phone-request:v1:').update(value).digest()
}

// This envelope is sent only from middleware to the current server request.
// The cookie alone is never accepted as a verified identity by the data layer.
export function sealContext(context: PhoneContext, secret: string) {
  const value = Buffer.from(JSON.stringify(context)).toString('base64url')
  return value + '.' + sign(value, secret).toString('base64url')
}
export function openContext(header: string, secret: string): PhoneContext {
  const [value, mac, ...rest] = header.split('.')
  if (!value || !mac || rest.length || !timingSafeEqual(sign(value, secret), Buffer.from(mac, 'base64url'))) {
    throw new Error('Invalid phone context')
  }
  const context: PhoneContext = JSON.parse(Buffer.from(value, 'base64url').toString())
  if (context.expiresAt <= Date.now() || (context.canWrite && context.mode !== 'actions')) {
    throw new Error('Phone authorization expired')
  }
  return context
}
