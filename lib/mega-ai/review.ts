import 'server-only'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { panelSecret } from '@/lib/admin-account-panel/context'
import { actorFor, transaction } from '@/lib/recruitment/store'
import { ruleState } from './rule-store'
import { readHistory } from './history'
import { replay, type Replay, type Proposal } from './replay'
import { assessFixes, MEGA_MODEL } from './openai-review'

export async function runReplay(userId:string, until=new Date()) {
  const {sample,active}=await transaction(async db=>{
    if ((await actorFor(db,userId)).role!=='admin') throw Error('Admin required')
    return {sample:await readHistory(db,until),active:(await ruleState(db)).active}
  },true)
  return replay(sample,until,active)
}

function sign(purpose:'recommend'|'approve', payload:unknown) {
  const secret=panelSecret()
  if (!secret) throw Error('Approval unavailable')
  return createHmac('sha256',secret).update('mega-ai:'+purpose+':v1:').update(JSON.stringify(payload)).digest('hex')
}

function scope(userId:string, report:Replay, p:Proposal) {
  return {userId, build:process.env.VERCEL_GIT_COMMIT_SHA || process.env.BUILD_AT || 'development',
    model:MEGA_MODEL, until:report.until, version:report.version, id:p.id, patchId:p.patchId}
}

// Never ask the model to adjudicate missing evidence or overrule a failed check.
export async function reviewChanges(userId:string, report:Replay) {
  const eligible=report.candidates.filter(p=>p.supported)
  if (!eligible.length) return []
  if (!panelSecret()) throw Error('Approval unavailable')
  const results=await assessFixes(eligible.map(({id,area,phrases,occurrences,threads,regressions,scenarios})=>
    ({id,area,selected:[...phrases],occurrences,threads,regressions,scenarios})))
  return results.map(r=>{
    const p=eligible.find(p=>p.id===r.id)
    const proof=p && r.verdict==='recommend' && r.reason==='consistent'
      ? sign('recommend',scope(userId,report,p)) : null
    return {...r,proof}
  })
}

export type Reviews=Awaited<ReturnType<typeof reviewChanges>>

export function verifiedRecommendation(userId:string,report:Replay,id:string,proof:string) {
  const p=report.candidates.find(p=>p.id===id && p.supported)
  if (!p || !/^[a-f0-9]{64}$/.test(proof)) return null
  const context=scope(userId,report,p)
  if (!timingSafeEqual(Buffer.from(proof), Buffer.from(sign('recommend',context)))) return null
  return {p,context}
}

// A signed download records a decision about a specific patch only. No
// source or account updates, no queue writes, and no deployment authority.
export function approveChange(userId:string,report:Replay,id:string,proof:string) {
  const verified=verifiedRecommendation(userId,report,id,proof)
  if (!verified) return null
  const {p,context}=verified
  const decision={...context,approvedAt:new Date().toISOString(),decision:'approved for separate release review',
    threads:p.threads,occurrences:p.occurrences,scenarios:p.scenarios,regressions:p.regressions}
  return {decision,signature:sign('approve',decision),patch:p.patch}
}
export type Approval=NonNullable<ReturnType<typeof approveChange>>
