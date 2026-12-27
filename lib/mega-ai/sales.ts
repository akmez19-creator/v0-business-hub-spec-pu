import 'server-only'
import type { Client } from 'pg'
import { AI_AGENT_EMAIL, HOLD_LABELS, HOLD_REASONS, type HoldReason } from '@/lib/inbox-ai-agent/contract'

type Matches = { matched: number, edited: number, replaced: number }
type Hold = Matches & { reason: string, label: string, held: number }
export type SalesSummary = Matches & {
  sent: number, held: number, routed: number, failed: number, pending: number, watched: number, reasons: Hold[]
}
type Group = Matches & {
  outcome: 'sent' | 'held' | 'routed' | 'failed' | 'pending' | 'watched'
  reason: HoldReason | 'other'
  total: number
}

// Count private actions created in the last 24 hours, not unique customers
// or the number still waiting. Audits have no inbound message ID. An exact
// match is a possible staff reply, never proof that the hold is resolved.
export async function salesSummary(db: Client): Promise<SalesSummary> {
  const { rows } = await db.query<Group>(`
    with actions as (
      select id, channel, thread_key, customer_text, coalesce(decided_at,created_at) as decision_time,
        case when decision='held' and reason='agent_has_it' and starts_with(reason_detail,'Recruitment enquiry.')
          then 'routed' else decision end as outcome,
        case when decision='held' and reason=any($1::text[]) then reason else 'other' end as reason
      from public.inbox_ai_agent_actions
      where created_at between now()-interval '24 hours' and now()
        and channel in ('whatsapp','messenger')
    ), candidates as (
      -- Attribute repeated text to the nearest earlier action only. A
      -- later sales send or recruitment route cannot clear an older hold.
      select distinct on (r.id) r.id,r.created_at,r.origin,a.id as action_id,a.outcome
      from public.inbox_reply_audits r
      join actions a on r.channel=a.channel and r.thread_key=a.thread_key
        and r.customer_text=a.customer_text and btrim(a.customer_text)<>''
        and r.created_at>a.decision_time and r.created_at<=a.decision_time+interval '30 minutes'
      join public.profiles p on p.id=r.user_id
      where r.created_at between now()-interval '24 hours' and now()
        and lower(btrim(p.email)) not in ('',$2)
        and r.origin in ('ai','ai_edited','ai_replaced','manual')
      order by r.id,a.decision_time desc,a.id desc
    ), first_reply as (
      select distinct on (action_id) action_id,origin
      from candidates where outcome='held' order by action_id,created_at,id
    )
    select a.outcome,a.reason,count(*)::int as total,count(f.action_id)::int as matched,
      count(*) filter (where f.origin='ai_edited')::int as edited,
      count(*) filter (where f.origin='ai_replaced')::int as replaced
    from actions a left join first_reply f on f.action_id=a.id
    group by a.outcome,a.reason order by total desc,a.reason
  `, [HOLD_REASONS, AI_AGENT_EMAIL])
  const summary: SalesSummary = { sent:0, held:0, routed:0, failed:0, pending:0, watched:0,
    matched:0, edited:0, replaced:0, reasons:[] }
  for (const { outcome,reason,total,matched,edited,replaced } of rows) {
    summary[outcome]+=total
    if (outcome!=='held') continue
    const label=reason==='other'?'Other reason':HOLD_LABELS[reason]
    summary.reasons.push({reason,label,held:total,matched,edited,replaced})
    summary.matched+=matched
    summary.edited+=edited
    summary.replaced+=replaced
  }
  return summary
}
