import { z } from 'zod'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { createClient } from '@/lib/supabase/server'
import { approveChange, reviewChanges, runReplay } from '@/lib/mega-ai/review'
import { ReviewError } from '@/lib/mega-ai/openai-review'

export const runtime='nodejs'
export const maxDuration=45
const hex=z.string().regex(/^[0-9a-f]{64}$/)
const snapshot={version:hex,until:z.string().datetime()}
const form=z.discriminatedUnion('action',[
  z.object({...snapshot,action:z.literal('review')}).strict(),
  z.object({...snapshot,action:z.literal('approve'),id:z.string().regex(/^[a-z-]{1,64}$/),
    proof:hex,confirmed:z.literal(true)}).strict(),
])
const result=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}})
const fail=(error:string,status:number)=>result({error},status)

export async function POST(request:Request) {
  try {
    const site=request.headers.get('sec-fetch-site')
    if (request.method!=='POST' || request.headers.get('origin')!==new URL(request.url).origin ||
        (site && site!=='same-origin') || await phoneContext()) return fail('denied',403)
    const client=await createClient()
    const {data:{user},error}=await client.auth.getUser()
    if (error || !user?.id || user.app_metadata?.support_view) return fail('denied',401)
    const profile=await client.from('profiles').select('role,approved').eq('id',user.id).single()
    if (profile.error || profile.data?.approved!==true || profile.data.role!=='admin') return fail('denied',403)
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')
      return fail('format',415)
    if (Number(request.headers.get('content-length'))>4096) return fail('format',413)
    const raw=await request.text()
    if (Buffer.byteLength(raw)>4096) return fail('format',413)
    let body:unknown
    try {body=JSON.parse(raw)} catch {return fail('format',400)}
    const parsed=form.safeParse(body)
    if (!parsed.success) return fail('format',400)
    const payload=parsed.data
    const until=new Date(payload.until)
    const age=Date.now()-until.getTime()
    if (!Number.isFinite(age) || age<0 || age>30*60000) return fail('stale',409)
    const report=await runReplay(user.id,until)
    if (report.version!==payload.version) return fail('stale',409)
    if (payload.action==='review') return result({reviews:await reviewChanges(user.id,report)})
    const approval=approveChange(user.id,report,payload.id,payload.proof)
    return approval ? result({approval}) : fail('stale',409)
  } catch (error) {
    return fail(error instanceof ReviewError ? error.code : 'unavailable',503)
  }
}
