import 'server-only'
import type { Client } from 'pg'
import { randomUUID } from 'node:crypto'
import { candidatePhrase, installed, type LiveRule, type RuleView } from './live-wording'
import type { Area } from './wording'

// This schema is created in the same transaction as the first confirmed
// activation. Opening the page, comparing examples and preparing a change
// never create tables. All commands are fixed server-side.
const schema = `
  create schema mbm_mega_wording;
  revoke all on schema mbm_mega_wording from public,anon,authenticated;
  create table mbm_mega_wording.approvals (
    id uuid primary key,
    area text not null check (area in ('sales','rider')),
    phrase text not null check(length(phrase) between 1 and 100),
    rule_version int not null check(rule_version=1),
    approved_by uuid not null,
    include_held boolean not null default false,
    activated_at timestamptz not null default clock_timestamp(),
    evidence jsonb not null check(jsonb_typeof(evidence)='object'),
    ticket_hash text not null unique,
    revoked_at timestamptz, revoked_by uuid,
    check ((revoked_at is null)=(revoked_by is null))
  );
  create unique index wording_one_active on mbm_mega_wording.approvals(phrase) where revoked_at is null;
  create table mbm_mega_wording.turn_rules (
    channel text not null check (channel in ('messenger','whatsapp')),
    inbound_id text not null, applicant_id uuid not null,
    approval_id uuid not null references mbm_mega_wording.approvals(id),
    primary key(channel,inbound_id)
  );
  revoke all on all tables in schema mbm_mega_wording from public,anon,authenticated;
  alter table mbm_mega_wording.approvals enable row level security;
  alter table mbm_mega_wording.turn_rules enable row level security;
`

// Writes are infrequent and serialized across admins even on first use.
// Ordinary reads and customer traffic do not acquire this advisory lock.
export async function lockRules(db:Client) {
  await db.query("select pg_advisory_xact_lock(hashtext('mbm_mega_wording'),hashtext('approval:v1'))")
}

export async function ruleState(db:Client):Promise<RuleView> {
  if (!await installed(db)) return {revision:'0',active:[],recent:[]}
  const {rows}=await db.query(`
    with events as (select id,area,phrase,activated_at,revoked_at,include_held,
      sum(case when revoked_at is null then 1 else 2 end) over()::text as revision,
      row_number() over(order by coalesce(revoked_at,activated_at) desc,id) as position
      from mbm_mega_wording.approvals)
    select * from events where revoked_at is null or position<=20 order by position`)
  const list:LiveRule[]=rows.map(r=>({
    id:r.id,area:r.area,phrase:r.phrase,activatedAt:r.activated_at.toISOString(),
    revokedAt:r.revoked_at?.toISOString()??null,includeHeld:r.include_held,
  }))
  return {revision:rows[0]?.revision??'0',active:list.filter(r=>!r.revokedAt),recent:list.slice(0,20)}
}

export type RuleApproval = {
  area:Area,phrase:string,ticketHash:string,includeHeld:boolean,
  evidence:{proposal:string,model:string,version:string,build:string,until:string,patchId:string,
    threads:number,occurrences:number,scenarios:number,regressions:number}
}

export async function activateRule(db:Client,actor:string,change:RuleApproval) {
  if (process.env.VERCEL_ENV!=='production' || candidatePhrase(change.area,change.phrase)!==change.phrase ||
    !change.phrase || change.evidence.regressions || change.evidence.threads<2) throw Error('Invalid wording')
  if (!await installed(db)) await db.query(schema)
  await db.query(`insert into mbm_mega_wording.approvals(id,area,phrase,rule_version,approved_by,evidence,ticket_hash,include_held)
    values($1,$2,$3,1,$4,$5::jsonb,$6,$7)`,
    [randomUUID(),change.area,change.phrase,actor,JSON.stringify(change.evidence),change.ticketHash,change.includeHeld])
}
export async function undoRule(db:Client,actor:string,ruleId:string) {
  if (process.env.VERCEL_ENV!=='production') throw Error('Production only')
  const r=await db.query(`update mbm_mega_wording.approvals set revoked_at=clock_timestamp(),revoked_by=$1
    where id=$2 and revoked_at is null returning id`,[actor,ruleId])
  return r.rows.length===1
}
