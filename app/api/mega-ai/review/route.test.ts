import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { POST } from './route'
import { replay } from '@/lib/mega-ai/replay'
import { ReviewError } from '@/lib/mega-ai/openai-review'

const m=vi.hoisted(()=>({user:vi.fn(),profile:vi.fn(),phone:vi.fn(),db:vi.fn(),actor:vi.fn(),
  read:vi.fn(),model:vi.fn(),secret:vi.fn()}))
vi.mock('server-only',()=>({}))
vi.mock('@/lib/admin-account-panel/server',()=>({phoneContext:m.phone}))
vi.mock('@/lib/admin-account-panel/context',()=>({panelSecret:m.secret}))
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>({
  auth:{getUser:m.user},from:()=>({select:()=>({eq:()=>({single:m.profile})})}),
})}))
vi.mock('@/lib/recruitment/store',()=>({actorFor:m.actor,transaction:m.db}))
vi.mock('@/lib/mega-ai/rule-store',()=>({ruleState:async()=>({active:[]})}))
vi.mock('@/lib/mega-ai/history',()=>({readHistory:m.read}))
vi.mock('@/lib/mega-ai/openai-review',async original=>({
  ...await original<typeof import('@/lib/mega-ai/openai-review')>(),assessFixes:m.model,
}))

const origin='https://example.test'
const post=(body:unknown,headers:Record<string,string>={})=>POST(new Request(origin+'/api/mega-ai/review',{
  method:'POST',headers:{origin,'content-type':'application/json',...headers},
  body:typeof body==='string'?body:JSON.stringify(body),
}))
const history={sales:['private-a','private-b'].map(key=>({key,text:'Can I buy one?',held:true,source:'sales' as const})),
  rider:[],salesLimited:false,riderLimited:false}
const report=replay(history,new Date())
const input={action:'review',until:report.until,version:report.version}
const candidate=report.candidates[0]
const {id}=candidate
const approve=(proof:string)=>({action:'approve',version:report.version,until:report.until,id,proof,confirmed:true})
const recommended={id,verdict:'recommend',reason:'consistent'}
async function getProof() {
  const result=await post(input)
  expect(result.status).toBe(200)
  const {reviews}=await result.json()
  return reviews[0].proof
}
beforeEach(()=>{
  m.phone.mockResolvedValue(null)
  m.user.mockResolvedValue({data:{user:{id:'first'}}})
  m.profile.mockResolvedValue({data:{approved:true,role:'admin'}})
  m.secret.mockReturnValue('unit-test-only')
  m.db.mockImplementation(fn=>fn({}))
  m.actor.mockResolvedValue({role:'admin'})
  m.read.mockResolvedValue(history)
  m.model.mockResolvedValue([recommended])
})
afterEach(()=>{vi.resetAllMocks();vi.unstubAllEnvs()})

it('checks only supported phrases, obtains proof and exports a signed patch without another model request',async()=>{
  const proof=await getProof()
  expect(proof).toMatch(/^[a-f0-9]{64}$/)
  expect(m.model).toHaveBeenCalledExactlyOnceWith([{id,area:'sales',selected:['can i buy one'],occurrences:2,threads:2,regressions:0,scenarios:candidate.scenarios}])
  const result=await post(approve(proof))
  expect(result.status).toBe(200)
  expect(result.headers.get('cache-control')).toContain('private, no-store')
  const body=await result.json()
  expect(body.approval).toMatchObject({patch:candidate.patch,decision:{id,version:report.version,userId:'first',patchId:candidate.patchId},signature:expect.stringMatching(/^[0-9a-f]{64}$/)})
  expect(body.approval.signature).not.toBe(proof)
  expect(JSON.stringify(body)).not.toMatch(/private-[ab]|unit-test-only/)
  expect(m.model).toHaveBeenCalledTimes(1)
  expect(m.db).toHaveBeenCalledTimes(2)
  for (const args of m.db.mock.calls) expect(args[1]).toBe(true)
})

it.each(['manager','marketing_agent','storekeeper','rider','contractor','pending','support','phone','anonymous','profile error'])('denies %s before database reads',async role=>{
  if (role==='phone') m.phone.mockResolvedValue({canWrite:true})
  else if (role==='support') m.user.mockResolvedValue({data:{user:{id:'first',app_metadata:{support_view:true}}}})
  else if (role==='anonymous') m.user.mockResolvedValue({data:{user:null}})
  else if (role==='profile error') m.profile.mockResolvedValue({data:{approved:true,role:'admin'},error:'unavailable'})
  else m.profile.mockResolvedValue({data:role==='pending'?{role:'admin',approved:false}:{role,approved:true}})
  for (const request of [input,approve('e'.repeat(64))]) expect([401,403]).toContain((await post(request)).status)
  expect(m.db).not.toHaveBeenCalled()
  expect(m.model).not.toHaveBeenCalled()
})

it('rejects wrong origins, malformed or oversized bodies, pasted code and absent consent',async()=>{
  expect((await post(input,{origin:'https://other.example.test'})).status).toBe(403)
  expect((await post(input,{'sec-fetch-site':'cross-site'})).status).toBe(403)
  expect((await post(input,{'content-type':'text/plain'})).status).toBe(415)
  expect((await post('x'.repeat(4097))).status).toBe(413)
  for (const value of ['{',{...input,patch:'proposed'}, {...input,selected:['other']},
    {...approve('e'.repeat(64)),confirmed:false}]) expect((await post(value)).status).toBe(400)
  expect(m.db).not.toHaveBeenCalled()
})

it('will not reuse a recommendation for a new identity, version, code build, expired snapshot or different proposal',async()=>{
  const proof=await getProof()
  const request=approve(proof)
  m.user.mockResolvedValueOnce({data:{user:{id:'second'}}})
  expect((await post(request)).status).toBe(409)
  for (const changed of [{proof:'0'.repeat(64)},{id:'three-items'},{version:'1'.repeat(64)},
    {until:new Date(Date.now()-1900000).toISOString()},{until:new Date(Date.now()+60000).toISOString()}]) {
    expect((await post({...request,...changed})).status).toBe(409)
  }
  m.read.mockResolvedValueOnce({...history,sales:[]})
  expect((await post(request)).status).toBe(409)
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA','replacement-build')
  expect((await post(request)).status).toBe(409)
  expect(m.model).toHaveBeenCalledTimes(1)
})

it('skips examples and singletons even if the total number of conversations is two',async()=>{
  const rows={...history,sales:[history.sales[0],{...history.sales[1],text:'Can I buy two?'}]}
  m.read.mockResolvedValue(rows)
  const version=replay(rows,new Date(report.until)).version
  expect(await (await post({...input,version})).json()).toEqual({reviews:[]})
  expect(m.model).not.toHaveBeenCalled()
})

it('fails closed on profile changes, missing server signing key, weak evidence and provider failures',async()=>{
  m.actor.mockResolvedValueOnce({role:'storekeeper'})
  expect((await post(input)).status).toBe(503)
  expect(m.read).not.toHaveBeenCalled()
  m.secret.mockReturnValueOnce('')
  expect((await post(input)).status).toBe(503)
  expect(m.model).not.toHaveBeenCalled()
  m.model.mockResolvedValueOnce([{id,verdict:'review',reason:'uncertain'}])
  expect(await getProof()).toBeNull()
  m.model.mockRejectedValueOnce(new ReviewError('credits'))
  expect(await (await post(input)).json()).toEqual({error:'credits'})
})
