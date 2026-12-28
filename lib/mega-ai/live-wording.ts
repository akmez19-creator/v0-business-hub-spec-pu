import 'server-only'
import type { Client } from 'pg'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { approved, normalizeWording, type Area } from './wording'
import { allowedPhrase } from './suggestions'

export type LiveRule={id:string,area:Area,phrase:string,activatedAt:string,revokedAt?:string|null,includeHeld?:boolean}
export type RuleView={revision:string,active:LiveRule[],recent:LiveRule[]}
export function candidatePhrase(area:Area,text:string):string|null {
  if (area!=='sales' && area!=='rider') return null
  const phrase=normalizeWording(text)
  return phrase && !approved.sales.includes(phrase) && !approved.rider.includes(phrase) &&
    allowedPhrase(area,phrase) && !allowedPhrase(area==='sales'?'rider':'sales',phrase) ? phrase : null
}

export async function installed(db:Client):Promise<boolean> {
  const {rows}=await db.query("select to_regclass('mbm_mega_wording.approvals') is not null as ready")
  return rows[0]?.ready===true
}

// A lookup can never enable a new rule. Old messages cannot be adopted on
// reactivation. A caller reserving a send uses the same row lock as Undo.
export async function activeFor(db:Client,area:Area,text:string,received:Date,lock=false):Promise<LiveRule|null> {
  if (process.env.VERCEL_ENV!=='production' || !Number.isFinite(+received)) return null
  const phrase=candidatePhrase(area,text)
  if (!phrase || !await installed(db)) return null
  const {rows}=await db.query(`select id,area,phrase,activated_at from mbm_mega_wording.approvals
    where area=$1 and phrase=$2 and revoked_at is null and activated_at < $3::timestamptz
      and $3::timestamptz<=clock_timestamp() and rule_version=1
      ${lock?'for share':''}`,[area,phrase,received])
  const row=rows[0]
  if (rows.length!==1 || !row || row.area!==area || row.phrase!==phrase) return null
  return {id:row.id,area,phrase,activatedAt:row.activated_at.toISOString()}
}

// Optional recovery is a distinct permission, never implied by activation.
// Do not let reactivation cover turns that existed before an earlier undo.
export async function activeForHold(db:Client,area:Area,text:string,received:Date,lock=false):Promise<LiveRule|null> {
  if (process.env.VERCEL_ENV!=='production' || !(received instanceof Date) || !Number.isFinite(+received)) return null
  const phrase=candidatePhrase(area,text)
  if (!phrase || !await installed(db)) return null
  const {rows}=await db.query(`select a.id,a.area,a.phrase,a.activated_at from mbm_mega_wording.approvals a
    where a.area=$1 and a.phrase=$2 and a.revoked_at is null and a.include_held is true and a.rule_version=1
      and a.activated_at>$3::timestamptz and a.activated_at<=clock_timestamp()
      and $3::timestamptz>clock_timestamp()-interval '23 hours 50 minutes'
      and not exists(select from mbm_mega_wording.approvals old where old.phrase=a.phrase and old.revoked_at>=$3::timestamptz)
      ${lock?'for share of a':''}`,[area,phrase,received])
  const row=rows[0]
  if (rows.length!==1 || !row || row.area!==area || row.phrase!==phrase || +received>=+row.activated_at) return null
  return {id:row.id,area,phrase,includeHeld:true,activatedAt:row.activated_at.toISOString()}
}

export async function hasRecovery(db:Client,area:Area) {
  if (process.env.VERCEL_ENV!=='production' || !await installed(db)) return false
  const {rows}=await db.query(`select 1 from mbm_mega_wording.approvals where area=$1 and include_held is true
    and revoked_at is null and rule_version=1 and activated_at>now()-interval '23 hours 50 minutes' limit 1`,[area])
  return rows.length===1
}

export async function findActive(area:Area,text:string,received:Date):Promise<LiveRule|null> {
  if (process.env.VERCEL_ENV!=='production' || !candidatePhrase(area,text) || !Number.isFinite(+received)) return null
  const db=await connectInboxDatabase()
  try {return await activeFor(db,area,text,received)}
  finally {await db.end().catch(()=>{})}
}

// Private applications keep the approval ID they entered under, including
// after an undo. Do not use a newly activated copy to release an old turn.
export async function bindTurn(db:Client,rule:LiveRule,channel:string,inboundId:string,applicantId:string):Promise<void> {
  if (process.env.VERCEL_ENV!=='production' || rule.area!=='rider' ||
      candidatePhrase(rule.area,rule.phrase)!==rule.phrase || !inboundId) throw Error('Invalid binding')
  const result=await db.query(`insert into mbm_mega_wording.turn_rules (approval_id,channel,inbound_id,applicant_id)
    select id,$2,$3,$4 from mbm_mega_wording.approvals where id=$1 and area='rider'
      and phrase=$5 and revoked_at is null and rule_version=1 for share returning approval_id`,
    [rule.id,channel,inboundId,applicantId,rule.phrase])
  if (result.rows.length!==1) throw Error('Inactive wording')
}

export async function boundRule(db:Client,channel:string,inboundId:string,applicantId:string):Promise<string|null> {
  if (process.env.VERCEL_ENV!=='production' || !await installed(db)) return null
  const {rows}=await db.query(`select approval_id from mbm_mega_wording.turn_rules
    where channel=$1 and inbound_id=$2 and applicant_id=$3`,[channel,inboundId,applicantId])
  return rows[0]?.approval_id??null
}
