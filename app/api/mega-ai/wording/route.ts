import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { panelSecret } from '@/lib/admin-account-panel/context'
import { requireAiAdmin } from '@/lib/mega-ai/management'
import { actorFor, transaction } from '@/lib/recruitment/store'
import { candidatePhrase } from '@/lib/mega-ai/live-wording'
import { readHistory } from '@/lib/mega-ai/history'
import { replay } from '@/lib/mega-ai/replay'
import { verifiedRecommendation } from '@/lib/mega-ai/review'
import { activateRule, lockRules, ruleState, undoRule } from '@/lib/mega-ai/rule-store'

export const runtime='nodejs'
export const maxDuration=45
export const dynamic='force-dynamic'
const hex=z.string().regex(/^[a-f0-9]{64}$/)
const revision=z.string().regex(/^(?:0|[1-9]\d{0,14})$/)
const review={version:hex,until:z.string().datetime(),id:z.string().regex(/^[a-z-]{1,64}$/),
  proof:hex,includeHeld:z.boolean().default(false),phrase:z.string().min(1).max(100),revision}
const form=z.discriminatedUnion('action',[
  z.object({...review,action:z.literal('prepare')}).strict(),
  z.object({...review,action:z.literal('activate'),ticket:hex,confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('undo'),ruleId:z.string().uuid(),revision,confirmed:z.literal(true)}).strict(),
])
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store'}})
const fail=(error:string,status:number)=>json({error},status)
const denied=()=>fail('denied',403)
const stale=()=>fail('stale',409)
const unavailable=()=>fail('unavailable',503)
const current=(until:Date)=>Number.isFinite(+until) && +until<=Date.now() && Date.now()-+until<=30*60_000

export async function GET() {
  try {
    const auth=await requireAiAdmin()
    if (!auth.user || process.env.VERCEL_ENV!=='production') return denied()
    const id=auth.user.id
    return await transaction(async db=>{
      if ((await actorFor(db,id)).role!=='admin') return denied()
      return json(await ruleState(db))
    },true)
  } catch {return unavailable()}
}

export async function POST(request:Request) {
  try {
    const site=request.headers.get('sec-fetch-site')
    if (process.env.VERCEL_ENV!=='production' || request.method!=='POST' ||
        request.headers.get('origin')!==new URL(request.url).origin || (site && site!=='same-origin')) return denied()
    const auth=await requireAiAdmin()
    if (!auth.user) return denied()
    const userId=auth.user.id
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') return fail('format',415)
    if (Number(request.headers.get('content-length'))>4096) return fail('format',413)
    const raw=await request.text()
    if (Buffer.byteLength(raw)>4096) return fail('format',413)
    let body:unknown
    try { body=JSON.parse(raw) } catch { return fail('format',400) }
    const checked=form.safeParse(body)
    if (!checked.success) return fail('format',400)
    const cmd=checked.data
    const write=cmd.action!=='prepare'
    return await transaction(async db=>{
      if ((await actorFor(db,userId,write)).role!=='admin') return denied()
      if (write) await lockRules(db)
      const state=await ruleState(db)
      if (state.revision!==cmd.revision) return stale()
      // Revocation must work even if the model, evidence or signing key is unavailable.
      if (cmd.action==='undo') {
        if (!state.active.some(item=>item.id===cmd.ruleId) || !await undoRule(db,userId,cmd.ruleId)) return stale()
        return json(await ruleState(db))
      }
      const until=new Date(cmd.until)
      if (!current(until) || state.active.some(item=>item.phrase===cmd.phrase) ||
          state.recent.some(item=>Date.parse(item.revokedAt??item.activatedAt)>=+until)) return stale()
      const report=replay(await readHistory(db,until),until,state.active)
      if (report.version!==cmd.version) return stale()
      const verified=verifiedRecommendation(userId,report,cmd.id,cmd.proof)
      if (!verified) return stale()
      const {p,context}=verified
      if (p.regressions!==0 || p.threads<2 || !p.phrases.includes(cmd.phrase) ||
          candidatePhrase(p.area,cmd.phrase)!==cmd.phrase) return stale()
      const secret=panelSecret()
      if (!secret) return unavailable()
      // The download signature cannot activate a rule. A separate confirmation
      // is valid for this admin, phrase, evidence snapshot, build and revision.
      const ticket=createHmac('sha256',secret).update('mega-ai:activate-one:v1:')
        .update(JSON.stringify([context,p.area,cmd.phrase,cmd.includeHeld,state.revision])).digest('hex')
      if (cmd.action==='prepare') return json({ticket})
      if (!current(until) || !timingSafeEqual(Buffer.from(ticket),Buffer.from(cmd.ticket))) return stale()
      await activateRule(db,userId,{area:p.area,phrase:cmd.phrase,includeHeld:cmd.includeHeld,
        ticketHash:createHash('sha256').update(ticket).digest('hex'),
        evidence:{proposal:p.id,version:context.version,build:context.build,model:context.model,
          until:report.until,patchId:p.patchId,threads:p.threads,occurrences:p.occurrences,
          scenarios:p.scenarios,regressions:p.regressions}})
      return json(await ruleState(db))
    },!write)
  } catch {return unavailable()}
}
