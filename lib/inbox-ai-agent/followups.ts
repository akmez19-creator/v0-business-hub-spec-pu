import 'server-only'
import { createAdminClient } from '@/lib/supabase/server'
import type { AuditedOrder } from '@/lib/inbox/reply-audit'
import { FOLLOWUP_WINDOW_MS, type ActionRow } from './contract'
import { actionsAwaitingFollowup, saveFollowup } from './store'
import { measure, type AuditLite } from './followup-measure'
import type { Candidate } from './candidates'

export { measure } from './followup-measure'

/**
 * What happened after each of the AI's decisions, measured from the same
 * records the AI vs Agents page reads: a human send on the thread
 * (inbox_reply_audits, any user but the AI) is "stepped in", compared word for
 * word with the AI's reply; a newer customer message is "customer replied".
 */
export async function updateFollowups(args: { aiUserId: string; queue: Candidate[]; now?: Date }): Promise<number> {
  const now = args.now ?? new Date()
  const since = new Date(now.getTime() - FOLLOWUP_WINDOW_MS).toISOString()
  const actions = await actionsAwaitingFollowup(since)
  if (!actions.length) return 0
  const audits = await humanSendsSince(actions, args.aiUserId)
  const laterInbound = new Map<string, string[]>()
  for (const a of actions) {
    if (!a.inboundAt) continue
    const list = laterInbound.get(a.threadKey) ?? []
    list.push(a.inboundAt)
    laterInbound.set(a.threadKey, list)
  }
  const queueByKey = new Map(args.queue.map((c) => [c.key, c.thread]))
  let changed = 0
  for (const action of actions) {
    const next = measure(action, audits.get(action.threadKey) ?? [], laterInbound.get(action.threadKey) ?? [], queueByKey.get(action.threadKey)?.updatedAt ?? null, now)
    if (!next) continue
    await saveFollowup(action.id, next)
    changed++
  }
  return changed
}

async function humanSendsSince(actions: ActionRow[], aiUserId: string): Promise<Map<string, (AuditLite & { agentName: string | null })[]>> {
  const db = createAdminClient()
  const keys = Array.from(new Set(actions.map((a) => a.threadKey)))
  const earliest = actions.reduce((min, a) => (a.createdAt < min ? a.createdAt : min), actions[0].createdAt)
  const out = new Map<string, (AuditLite & { agentName: string | null })[]>()
  const rows: Record<string, unknown>[] = []
  for (let i = 0; i < keys.length; i += 150) {
    const { data } = await db.from('inbox_reply_audits').select('id, thread_key, created_at, user_id, sent_text, order_action, sent_order')
      .in('thread_key', keys.slice(i, i + 150)).gte('created_at', earliest).neq('user_id', aiUserId).order('created_at', { ascending: true }).limit(2000)
    rows.push(...((data ?? []) as Record<string, unknown>[]))
  }
  const userIds = Array.from(new Set(rows.map((r) => String(r.user_id))))
  const names = new Map<string, string>()
  if (userIds.length) {
    const { data: profiles } = await db.from('profiles').select('id, name').in('id', userIds)
    for (const p of (profiles ?? []) as Record<string, unknown>[]) names.set(String(p.id), String(p.name ?? ''))
  }
  for (const r of rows) {
    const key = String(r.thread_key)
    const list = out.get(key) ?? []
    list.push({ id: Number(r.id), threadKey: key, createdAt: String(r.created_at), userId: String(r.user_id), sentText: String(r.sent_text ?? ''), orderAction: typeof r.order_action === 'string' ? r.order_action : null, sentOrder: (r.sent_order as AuditedOrder | null) ?? null, agentName: names.get(String(r.user_id)) ?? null })
    out.set(key, list)
  }
  return out
}
