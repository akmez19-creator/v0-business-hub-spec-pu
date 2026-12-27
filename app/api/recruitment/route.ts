import { listCachedComments } from '@/lib/facebook/comment-cache'
import { jobCommentOverview } from '@/lib/recruitment/job-comments'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { createClient } from '@/lib/supabase/server'
import { actorFor, change, continueAI, readDesk, transaction } from '@/lib/recruitment/store'
import { deliver } from '@/lib/recruitment/delivery'
import { parseCommand, RecruitmentError } from '@/lib/recruitment/validation'

export const dynamic='force-dynamic'
export const runtime='nodejs'
const headers={'Cache-Control':'private, no-store'}
async function handle(request:Request) {
  try {
    const write=request.method==='POST'
    if (write && request.headers.get('origin')!==new URL(request.url).origin) throw new RecruitmentError('Use the original dashboard to save.',403)
    if (await phoneContext()) throw new RecruitmentError('Open recruitment in your own account.',403)
    const auth=await createClient()
    const {data:{user},error}=await auth.auth.getUser()
    if (error || !user || user.app_metadata?.support_view) throw new RecruitmentError('Sign in with your own account.',401)
    let continued
    if (write) {
      if (!request.headers.get('content-type')?.startsWith('application/json')) throw new RecruitmentError('Expected JSON.',415)
      const raw=await request.text()
      if (raw.length>24000) throw new RecruitmentError('Request too large.',413)
      const cmd=parseCommand(JSON.parse(raw))
      if (cmd.type==='reply') await deliver(cmd.id,{user:user.id,revision:cmd.revision,text:cmd.text})
      else if (cmd.type==='continueAI') {
        if (process.env.VERCEL_ENV!=='production') throw new RecruitmentError('Sending is disabled on this deployment.',403)
        continued=await transaction(async db=>continueAI(db,await actorFor(db,user.id,true),cmd))
      } else await transaction(async db=>change(db,await actorFor(db,user.id,true),cmd))
    }
    const desk=await transaction(async db=>readDesk(db,await actorFor(db,user.id)),true)
    // Reuse the same local list as Lead Desk. No Meta sync or public send
    // occurs when opening the overview. Keep this optional source isolated.
    try {
      desk.jobComments=jobCommentOverview(await listCachedComments(),desk.settings.adIds,desk.role)
    } catch { /* Show unavailable instead of reporting zero when the cache is down. */ }
    return Response.json({...desk,continued},{headers})
  } catch (e) {
    if (e instanceof RecruitmentError) return Response.json({error:e.message},{status:e.status,headers})
    if (e instanceof SyntaxError) return Response.json({error:'Invalid request.'},{status:400,headers})
    const code=(e as {code?:string})?.code
    console.error('[recruitment] Request failed',typeof code==='string' && /^[0-9A-Z]{5}$/.test(code)?code:'unknown')
    return Response.json({error:'Recruitment is unavailable. Refresh to check the latest status.'},{status:503,headers})
  }
}
export {handle as GET,handle as POST}
