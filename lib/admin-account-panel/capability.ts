import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'

export const PANEL_COOKIE = 'admin-account-panel'
export const PANEL_TTL_SECONDS = 10 * 60
export type PanelCapability = {
  version: 1
  actorId: string
  targetId: string
  viewId: string
  mode: 'read' | 'actions'
  expiresAt: number
}

export function issueCapability(actorId: string, targetId: string, mode: PanelCapability['mode'], now = Date.now()): PanelCapability {
  return { version: 1, actorId, targetId, viewId: randomUUID(), mode, expiresAt: now + PANEL_TTL_SECONDS * 1000 }
}

function signature(payload: string, secret: string) {
  if (!secret) throw new Error('Account panel signing is unavailable')
  return createHmac('sha256', secret).update('admin-account-panel:v1:').update(payload).digest('base64url')
}

export function sealCapability(capability: PanelCapability, secret: string): string {
  const payload = Buffer.from(JSON.stringify(capability)).toString('base64url')
  return `${payload}.${signature(payload, secret)}`
}

export function readCapability(value: string | undefined, secret: string, actorId: string, now = Date.now()): PanelCapability | null {
  if (!value || value.length > 2048 || !secret) return null
  try {
    const [payload, mac, extra] = value.split('.')
    if (!payload || !mac || extra) return null
    const expected = Buffer.from(signature(payload, secret))
    const received = Buffer.from(mac)
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString())
    if (parsed.version !== 1 || parsed.actorId !== actorId || !isId(parsed.targetId) || !isId(parsed.viewId) ||
        !['read', 'actions'].includes(parsed.mode) || !Number.isSafeInteger(parsed.expiresAt) ||
        parsed.expiresAt <= now || parsed.expiresAt > now + PANEL_TTL_SECONDS * 1000) return null
    return parsed as PanelCapability
  } catch { return null }
}

export function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}
