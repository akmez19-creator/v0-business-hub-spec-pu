import 'server-only'
import type { Client } from 'pg'
import { actorFor, readDesk, transaction } from '@/lib/recruitment/store'
import { staffEvidence } from '@/lib/inbox-ai-agent/staff-question'
import { QUESTION } from '@/lib/inbox-ai-agent/product-question'
import { savedOrderReport } from './order-summary'
import { salesSummary } from './sales'
import { jobSummary, type Evidence, type Outcomes, type Snapshot } from './report'

export async function outcomes(db:Client) {
  const {rows:[metrics]}=await db.query<Outcomes>(`
    select count(*) filter(where a.reply_text=$1)::int as questions,
      count(*) filter(where a.reply_text=$1 and a.followup->>'customerRepliedAt' is not null)::int as returned,
      count(*) filter(where a.followup->>'agentSteppedInAt' is not null)::int as stepped_in,
      count(*) filter(where w.status in ('delivered','read'))::int as receipts,
      count(*) filter(where w.status='failed')::int as failed,
      count(*) filter(where a.channel='whatsapp')::int as wa_sent
    from public.inbox_ai_agent_actions a
    left join public.whatsapp_messages w on a.channel='whatsapp' and w.id=a.provider_message_id
      and w.direction='out' and a.thread_key='whatsapp:'||w.phone_number_id||':'||w.wa_id
    where a.channel in ('messenger','whatsapp') and a.decision='sent'
      and a.created_at between now()-interval '24 hours' and now()`,[QUESTION])
  const {rows:[health]}=await db.query<{last:Date|null,errors:number}>(`
    select max(finished_at) filter (where error is null) as last,
      count(*) filter(where error is not null and started_at>now()-interval '1 hour')::int as errors
    from public.inbox_ai_agent_runs where started_at between now()-interval '24 hours' and now()`)
  return {outcomes:metrics,salesScan:health.last?.toISOString()??null,scanErrors:health.errors}
}

// Admin permission, conversation status and raw channel evidence are read in
// a single consistent snapshot. The client receives counts and fixed labels.
export async function loadSnapshot(id:string):Promise<Snapshot|null> {
  return transaction(async db=>{
    const actor=await actorFor(db,id)
    if (actor.role!=='admin') return null
    const at=new Date()
    const sales=await salesSummary(db)
    const health=await outcomes(db)
    const jobs=jobSummary(await readDesk(db,actor),+at)
    // A delayed or unavailable order review must never hide inbox health.
    await db.query('savepoint order_check')
    const orders=await savedOrderReport(db,at).catch(async()=>{
      await db.query('rollback to savepoint order_check')
      return null
    })
    const evidence:Evidence[]=[]
    // A slow optional evidence query must not hide the main dashboard.
    await db.query('savepoint staff_check')
    try {
      for (const business of ['MBM','DBM'] as const) {
        for (const channel of ['messenger','whatsapp'] as const) {
          evidence.push({scope:business+' · '+(channel==='messenger'?'Messenger':'WhatsApp'),...await staffEvidence(db,business,channel)})
        }
      }
    } catch {
      await db.query('rollback to savepoint staff_check')
      evidence.length=0
    }
    return {at:at.toISOString(),sales,jobs,orders,evidence:evidence.length?evidence:null,...health}
  },true)
}
