import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import type { Client } from 'pg'
import { GET, POST } from './route'
import { replay } from '@/lib/mega-ai/replay'
import { reviewChanges } from '@/lib/mega-ai/review'
import { activeFor, activeForHold, hasRecovery, bindTurn, boundRule, candidatePhrase } from '@/lib/mega-ai/live-wording'
import { installed } from '@/lib/mega-ai/live-wording'

const m=vi.hoisted(()=>({admin:vi.fn(),db:vi.fn(),actor:vi.fn(),read:vi.fn(),model:vi.fn(),secret:vi.fn()}))
vi.mock('server-only',()=>({}))
vi.mock('@/lib/mega-ai/management',()=>({requireAiAdmin:m.admin}))
vi.mock('@/lib/admin-account-panel/context',()=>({panelSecret:m.secret}))
vi.mock('@/lib/recruitment/store',()=>({actorFor:m.actor,transaction:m.db}))
vi.mock('@/lib/mega-ai/history',()=>({readHistory:m.read}))
vi.mock('@/lib/mega-ai/openai-review',async original=>({
  ...await original<typeof import('@/lib/mega-ai/openai-review')>(),assessFixes:m.model,
}))
const pg=new PGlite()
const client={query:(sql:string,params?:unknown[])=>sql.includes('create schema mbm_mega_wording;')
  ? pg.exec(sql) : pg.query(sql,params)} as unknown as Client
const id='11111111-1111-4111-8111-111111111111'
const second='22222222-2222-4222-8222-222222222222'
const origin='https://example.test'
const post=(body:unknown,headers:Record<string,string>={})=>POST(new Request(origin+'/api/mega-ai/wording',{
  method:'POST',headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify(body),
}))
const sample={sales:['can i buy one','can i buy two'].flatMap((text,i)=>[0,1].map(n=>({
  source:'sales' as const,held:true,text,key:'customer-'+i+'-'+n}))),rider:[],salesLimited:false,riderLimited:false}
async function reviewed(){
  const report=replay(sample,new Date(Date.now()-1500))
  const [r]=await reviewChanges(id,report)
  return {action:'prepare',version:report.version,until:report.until,id:r.id,phrase:'can i buy one',revision:'0',proof:r.proof}
}
async function consent(){
  const request=await reviewed()
  const res=await post(request)
  expect(res.status).toBe(200)
  const {ticket}=await res.json()
  return {...request,action:'activate',ticket,confirmed:true}
}
const state=async()=>await (await GET()).json()
beforeAll(async()=>{await pg.exec('create role anon;create role authenticated')},30000)
beforeEach(async()=>{
  vi.stubEnv('VERCEL_ENV','production')
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA','test-build')
  m.admin.mockResolvedValue({user:{id}})
  m.secret.mockReturnValue('example-key')
  m.actor.mockResolvedValue({role:'admin'})
  m.read.mockResolvedValue(sample)
  m.model.mockResolvedValue([{id:'buy-one-or-two',verdict:'recommend',reason:'consistent'}])
  m.db.mockImplementation(async(fn,readOnly)=>{
    await pg.exec(readOnly?'begin isolation level repeatable read read only':'begin')
    try {const result=await fn(client);await pg.exec('commit');return result}
    catch (err){await pg.exec('rollback');throw err}
  })
})
afterEach(async()=>{
  await pg.exec('drop schema if exists mbm_mega_wording cascade')
  vi.resetAllMocks()
  vi.unstubAllEnvs()
})
afterAll(()=>pg.close())
it('has no write on read, preview, recommendations or preparation and enforces the exact phrase',async()=>{
  expect(await state()).toEqual({revision:'0',active:[],recent:[]})
  const a=await consent()
  expect(await installed(client)).toBe(false)
  expect((await post({...a,phrase:'can i buy two'})).status).toBe(409)
  expect((await post({...a,includeHeld:true})).status).toBe(409)
  expect((await post({...a,confirmed:false})).status).toBe(400)
  expect((await post({...a,phrase:'buy a fan'})).status).toBe(409)
  expect((await post({...a,ticket:a.proof})).status).toBe(409)
  expect(await installed(client)).toBe(false)
  const res=await post(a)
  expect(res.status).toBe(200)
  const view=await res.json()
  expect(view.revision).toBe('1')
  expect(view.active).toEqual([{id:expect.any(String),area:'sales',phrase:a.phrase,activatedAt:expect.any(String),revokedAt:null,includeHeld:false}])
  expect(JSON.stringify(view)).not.toMatch(/customer-|example-key|ticket_hash|approved_by|11111111/)
  expect((await post(a)).status).toBe(409)
  expect(await activeForHold(client,'sales',a.phrase,new Date(Date.now()-60000))).toBeNull()
  expect(await hasRecovery(client,'sales')).toBe(false)
  expect(m.model).toHaveBeenCalledOnce()
  expect((await pg.query('select approved_by,rule_version from mbm_mega_wording.approvals')).rows)
    .toEqual([{approved_by:id,rule_version:1}])
  expect((await pg.query("select has_schema_privilege('authenticated','mbm_mega_wording','usage') as can_read")).rows)
    .toEqual([{can_read:false}])
})
it('enforces role, origin, production, version and reviewed message evidence again before writing',async()=>{
  const a=await consent()
  expect((await post(a,{origin:'https://other.invalid'})).status).toBe(403)
  expect((await post(a,{'sec-fetch-site':'cross-site'})).status).toBe(403)
  expect((await post({...a,until:new Date(Date.now()-31*60000).toISOString()})).status).toBe(409)
  expect((await post({...a,order:true})).status).toBe(400)
  m.admin.mockResolvedValueOnce({error:'Denied'})
  expect((await GET()).status).toBe(403)
  m.actor.mockResolvedValueOnce({role:'storekeeper'})
  expect((await post(a)).status).toBe(403)
  m.admin.mockResolvedValueOnce({user:{id:second}})
  expect((await post(a)).status).toBe(409)
  m.read.mockResolvedValueOnce({...sample,sales:sample.sales.slice(1)})
  expect((await post(a)).status).toBe(409)
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA','changed')
  expect((await post(a)).status).toBe(409)
  vi.stubEnv('VERCEL_ENV','preview')
  expect((await post(a)).status).toBe(403)
  expect(await installed(client)).toBe(false)
})
it('undo works independently of the provider, retains accountability and prevents stale activation',async()=>{
  const activation=await consent()
  const v=await (await post(activation)).json()
  const [rule]=v.active
  const revoke={action:'undo',ruleId:rule.id,revision:v.revision,confirmed:true}
  expect(await activeFor(client,'sales',rule.phrase,new Date(rule.activatedAt))).toBeNull()
  expect(await activeFor(client,'sales',rule.phrase,new Date(Date.now()+60000))).toBeNull()
  await pg.exec("update mbm_mega_wording.approvals set activated_at=now()-interval '2 seconds'")
  const at=new Date(Date.now()-100)
  expect((await activeFor(client,'sales','Can I buy one?',at))?.id).toBe(rule.id)
  expect(await activeFor(client,'sales','Can I buy one fan?',at)).toBeNull()
  expect(await activeFor(client,'rider',rule.phrase,at)).toBeNull()
  expect((await post({...revoke,revision:'0'})).status).toBe(409)
  m.secret.mockReturnValue('')
  m.admin.mockResolvedValueOnce({user:{id:second}})
  const result=await post(revoke)
  expect(result.status).toBe(200)
  expect(await result.json()).toMatchObject({revision:'2',active:[],recent:[{id:rule.id,revokedAt:expect.any(String)}]})
  expect((await pg.query('select revoked_by from mbm_mega_wording.approvals')).rows).toEqual([{revoked_by:second}])
  expect(await activeFor(client,'sales',rule.phrase,at)).toBeNull()
  m.secret.mockReturnValue('example-key')
  expect((await post(revoke)).status).toBe(409)
  expect((await post({...activation,revision:'2'})).status).toBe(409)
  expect((await state()).active).toEqual([])
})
it('binds an application to one exact active grant and retains the original binding across undo',async()=>{
  const a=await consent()
  const v=await (await post(a)).json()
  const phrase='i want to be a courier'
  expect(candidatePhrase('rider',phrase)).toBe(phrase)
  await pg.query("update mbm_mega_wording.approvals set activated_at=now()-interval '1 minute', area='rider',phrase=$1",[phrase])
  const rule=await activeFor(client,'rider',phrase,new Date(Date.now()-500),true)
  expect(rule?.id).toBe(v.active[0].id)
  await bindTurn(client,rule!,'whatsapp','message',id)
  expect(await boundRule(client,'whatsapp','message',second)).toBeNull()
  expect(await boundRule(client,'messenger','message',id)).toBeNull()
  expect((await post({action:'undo',ruleId:rule!.id,revision:v.revision,confirmed:true})).status).toBe(200)
  expect(await boundRule(client,'whatsapp','message',id)).toBe(rule!.id)
  await expect(bindTurn(client,rule!,'whatsapp','new',id)).rejects.toThrow()
})
it('limits an explicit recheck to the exact held phrase within the open window and never revives it after undo',async()=>{
  const base={...await reviewed(),includeHeld:true}
  const {ticket}=await (await post(base)).json()
  const confirm={...base,action:'activate',ticket,confirmed:true}
  expect((await post({...confirm,includeHeld:false})).status).toBe(409)
  const result=await (await post(confirm)).json()
  const earlier=new Date(Date.now()-60000)
  const check=(when:Date)=>activeForHold(client,'sales',base.phrase,when,true)
  expect(await hasRecovery(client,'sales')).toBe(true)
  expect(await hasRecovery(client,'rider')).toBe(false)
  expect(await check(earlier)).toMatchObject({id:result.active[0].id,includeHeld:true})
  expect(await activeFor(client,'sales',base.phrase,earlier)).toBeNull()
  expect(await check(new Date(result.active[0].activatedAt))).toBeNull()
  expect(await check(new Date(Date.now()-24*3600000))).toBeNull()
  expect(await activeForHold(client,'sales','can i buy two',earlier)).toBeNull()
  expect(await activeForHold(client,'sales','can i buy one fan',earlier)).toBeNull()
  expect((await post({action:'undo',ruleId:result.active[0].id,revision:'1',confirmed:true})).status).toBe(200)
  expect(await check(earlier)).toBeNull()
  await pg.exec(`insert into mbm_mega_wording.approvals(id,area,phrase,rule_version,approved_by,evidence,ticket_hash,include_held)
    select gen_random_uuid(),area,phrase,rule_version,approved_by,evidence,'new',true from mbm_mega_wording.approvals`)
  expect(await check(earlier)).toBeNull()
})
