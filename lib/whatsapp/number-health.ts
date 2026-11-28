import 'server-only'

const GRAPH = 'https://graph.facebook.com/v21.0'

type HealthEntity = {
  entity_type?: string
  id?: string
  can_send_message?: string
  errors?: { error_code?: number; error_description?: string; possible_solution?: string }[]
  additional_info?: string[]
}

type HealthResponse = {
  display_phone_number?: string
  health_status?: { can_send_message?: string; entities?: HealthEntity[] }
}

export type NumberHealth = {
  displayPhone: string
  /** Meta's overall verdict: AVAILABLE | LIMITED | BLOCKED */
  canSend: string
  /** What blocks or limits sending, in Meta's words, with the entity it sits on. */
  blockers: { entity: string; code?: number; description: string; solution?: string }[]
  /** Softer notes, e.g. "display name not approved yet". */
  notes: string[]
}

/**
 * Calling-related codes are about voice (SIP), not messaging. They are listed
 * on every number and would drown the one line the agent must read.
 */
const CALLING_CODES = new Set([138024, 138025])

const cache = new Map<string, { at: number; value: NumberHealth | null }>()
const TTL_MS = 60_000

/**
 * Meta's health report for a business number. MEASURED 15 Oct 2026 on the
 * Made By Moris line: every send - and even a mark-as-read - answered
 * "(#131000) Something went wrong" while this endpoint said the WABA was
 * BLOCKED for "an error with the payment method" (141006) and "a timezone must
 * be set" (141007). 131000 carries none of that; this does.
 */
export async function fetchNumberHealth(phoneNumberId: string, token: string): Promise<NumberHealth | null> {
  const hit = cache.get(phoneNumberId)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value
  let value: NumberHealth | null = null
  try {
    const res = await fetch(`${GRAPH}/${phoneNumberId}?fields=display_phone_number,health_status`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    const json = (await res.json().catch(() => ({}))) as HealthResponse
    if (res.ok && json.health_status) {
      const blockers: NumberHealth['blockers'] = []
      const notes: string[] = []
      for (const e of json.health_status.entities ?? []) {
        for (const err of e.errors ?? []) {
          if (err.error_code && CALLING_CODES.has(err.error_code)) continue
          if (!err.error_description) continue
          blockers.push({ entity: e.entity_type ?? 'ACCOUNT', code: err.error_code, description: err.error_description, solution: err.possible_solution })
        }
        for (const n of e.additional_info ?? []) notes.push(n)
      }
      value = { displayPhone: json.display_phone_number ?? '', canSend: json.health_status.can_send_message ?? 'UNKNOWN', blockers, notes }
    }
  } catch {
    value = null
  }
  cache.set(phoneNumberId, { at: Date.now(), value })
  return value
}

/** One agent-facing paragraph when Meta itself says the number cannot send. Null when it is healthy. */
export function describeNumberBlock(health: NumberHealth | null): string | null {
  if (!health || health.canSend === 'AVAILABLE' || health.blockers.length === 0) return null
  const where = health.blockers.some((b) => b.entity === 'WABA') ? 'the WhatsApp Business account' : 'this number'
  const reasons = health.blockers.map((b) => `${b.description.replace(/\.$/, '')}${b.code ? ` (${b.code})` : ''}`).join('; ')
  const fixes = [...new Set(health.blockers.map((b) => b.solution).filter((s): s is string => Boolean(s)))].join(' ')
  return `Meta has ${health.canSend === 'BLOCKED' ? 'blocked' : 'limited'} sending from ${where} ${health.displayPhone}: ${reasons}. This is fixed in Meta Business Settings / WhatsApp Manager, not in the inbox. ${fixes}`.trim()
}
