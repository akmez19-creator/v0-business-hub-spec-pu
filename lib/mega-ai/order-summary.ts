import 'server-only'
import type { Client } from 'pg'
import { z } from 'zod'
import { signals, type OrderReport } from './order-contract'

export const reviewKey = 'mega-ai:order-review:v1'
const count = z.number().int().min(0).max(2500)
const alert = z.object({
  id: z.string().regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i),
  code: z.string().regex(/^AK-\d{1,14}$/).nullable(),
  day: z.string().regex(/^\d{4}-\d\d-\d\d$/).nullable(),
  issued: z.boolean(), multi: z.boolean(), confirmed: z.boolean(), afterConfirmation: z.boolean(),
  link: z.enum(['linked','unlinked','ambiguous']), incomplete: z.boolean(),
  signals: z.array(z.enum(signals)).max(signals.length), latest: z.string().datetime().nullable(),
}).strict()

// Never store a transcript, contact, address, reply token or free-form note.
// Reject malformed saved data instead of rendering it as a successful check.
export const summarySchema = z.object({
  at:z.string().datetime(),open:count,confirmed:count,linked:count,unlinked:count,ambiguous:count,
  incomplete:count,flagged:count,afterConfirmation:count,issuedFlags:count,overflow:z.boolean(),
  alerts:z.array(alert).max(2500),
}).strict().refine(s => {
  const flags = s.alerts.filter(a => a.signals.length)
  return s.linked+s.unlinked+s.ambiguous === s.open && s.confirmed<=s.open &&
    s.alerts.length<=s.open && new Set(s.alerts.map(a=>a.id)).size===s.alerts.length &&
    s.alerts.filter(a=>a.link==='unlinked').length===s.unlinked &&
    s.alerts.filter(a=>a.link==='ambiguous').length===s.ambiguous &&
    s.alerts.filter(a=>a.incomplete).length===s.incomplete &&
    flags.length===s.flagged && flags.filter(a=>a.issued).length===s.issuedFlags &&
    flags.filter(a=>a.afterConfirmation).length===s.afterConfirmation &&
    s.alerts.every(a=>(!a.afterConfirmation || (a.confirmed && a.signals.length>0)) &&
      new Set(a.signals).size===a.signals.length)
})

// Runs only after the approved admin check in the dashboard transaction.
export async function savedOrderReport(db: Client, now: Date): Promise<OrderReport|null> {
  const result = await db.query<{cursor:string}>(
    'select cursor from public.inbox_sync_state where key=$1 and last_ok_at is not null', [reviewKey])
  const raw = result.rows[0]?.cursor
  if (!raw || raw.length>1_500_000) return null
  try {
    const report=summarySchema.parse(JSON.parse(raw))
    return Date.parse(report.at)<=+now ? report : null
  } catch { return null }
}
