import { cronAuthorized } from '@/lib/inbox-autopilot/http'
import { deliver, previewRecovery } from '@/lib/recruitment/delivery'
import { ingest, topicOpenings } from '@/lib/recruitment/ingest'
import { checkTopics } from '@/lib/recruitment/topic-check'
import { waitForCapacity } from '@/lib/recruitment/pending'
import { backgroundQueue, transaction } from '@/lib/recruitment/store'

export const runtime='nodejs'
export const dynamic='force-dynamic'
export const maxDuration=120

// Leave time for in-flight sends to settle. The next scan runs every minute.
const START_BUDGET_MS=50_000
const WORKERS=3
const MAX_APPLICANTS=60

export async function GET(request:Request) {
  if (!cronAuthorized(request) || process.env.VERCEL_ENV!=='production') return Response.json({error:'Unauthorized'},{status:401})
  const deadline=Date.now()+START_BUDGET_MS
  try {
    // Only the latest incoming message per applicant can be considered.
    // Only an explicitly deferred, unclaimed turn can return on a later scan.
    // An optional classifier outage cannot stall the existing sales or job paths.
    let topics:Set<string>|undefined
    try {
      // Preserve the classifier's 12-item privacy and response validation
      // boundary. A rejected batch must not discard other verified results.
      const items=await transaction(topicOpenings,true)
      const batches=items.slice(0,36).filter((_,i)=>i%12===0).map((_,i)=>checkTopics(items.slice(i*12,i*12+12)))
      const results=await Promise.allSettled(batches)
      topics=new Set(results.flatMap(r=>r.status==='fulfilled'?[...r.value]:[]))
    } catch { /* normal routing below */ }
    const fresh=await transaction(db=>ingest(db,topics))
    const pending=[...new Map(fresh.map(entry=>[entry.id,entry])).values()]
    // Prioritise live replies and work explicitly deferred by the sender.
    // Newly queued rechecks remain durable if this invocation runs out of time.
    const primaryCount=pending.length
    let background=0
    if (primaryCount<MAX_APPLICANTS && Date.now()<deadline) {
      try {
        const active=pending.map(entry=>entry.id)
        const extra=await transaction(db=>backgroundQueue(db,active))
        pending.push(...extra)
        background=extra.length
      } catch {
        console.error('[recruitment] Background review scan failed')
      }
    }
    const limit=Math.min(pending.length,MAX_APPLICANTS)
    let next=0, errors=0
    async function worker() {
      while (next<limit && Date.now()<deadline) {
        const entry=pending[next++]
        // Deliver rechecks the conversation, controls and hourly/personal
        // limits under lock. Never retry a failed or uncertain transmission.
        try { await deliver(entry.id,{inbound:entry.inbound}) }
        catch { errors++ }
      }
    }
    await Promise.all(Array.from({length:Math.min(WORKERS,limit)},worker))
    const unattempted=pending.length-next
    if (unattempted) await transaction(async db=>{
      for (const turn of pending.slice(next,primaryCount)) {
        if (await waitForCapacity(db,turn.id,turn.inbound,null)) continue
        // An attachment hold requires original channel proof and an exact
        // non-booking draft even when a burst exhausts this scan's budget.
        const draft=await previewRecovery(db,turn.id,turn.inbound)
        if (draft && !draft.appointment) await waitForCapacity(db,turn.id,turn.inbound,draft.text)
      }
    })
    return Response.json({ok:true,review:errors+unattempted,unattempted,background})
  } catch {
    console.error('[recruitment] Unable to collect new enquiries')
    return Response.json({error:'Recruitment unavailable'},{status:503})
  }
}
