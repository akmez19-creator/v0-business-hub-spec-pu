import { cronAuthorized } from '@/lib/inbox-autopilot/http'
import { deliver } from '@/lib/recruitment/delivery'
import { ingest } from '@/lib/recruitment/ingest'
import { transaction } from '@/lib/recruitment/store'

export const runtime='nodejs'
export const dynamic='force-dynamic'
export const maxDuration=120

export async function GET(request:Request) {
  if (!cronAuthorized(request) || process.env.VERCEL_ENV!=='production') return Response.json({error:'Unauthorized'},{status:401})
  try {
    const pending=await transaction(ingest)
    let review=0
    for (const entry of pending.slice(0,10)) {
      try { await deliver(entry.id,{inbound:entry.inbound}) }
      catch { review++ }
    }
    return Response.json({ok:true,review})
  } catch {
    console.error('[recruitment] Unable to collect new enquiries')
    return Response.json({error:'Recruitment unavailable'},{status:503})
  }
}
