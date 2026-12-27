import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { POST } from './route'

const mocks=vi.hoisted(()=>({
  model:vi.fn(),phone:vi.fn(),getUser:vi.fn(),from:vi.fn(),select:vi.fn(),eq:vi.fn(),single:vi.fn(),
}))
vi.mock('server-only',()=>({}))
vi.mock('ai',()=>({generateText:mocks.model,Output:{object:()=>({})}}))
vi.mock('@/lib/ai/standby',()=>({withStandbyModel:async(run:(model:string)=>Promise<unknown>)=>({value:await run('offline')}),isStandbyWorthy:()=>false}))
vi.mock('@/lib/admin-account-panel/server',()=>({phoneContext:mocks.phone}))
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>({auth:{getUser:mocks.getUser},from:mocks.from})}))

const origin='https://example.test'
const url=origin+'/api/mega-ai/topic'
const payload={question:'How many applicants?',previous:null}
function post(body:unknown=payload,headers:Record<string,string>={}) {
  return POST(new Request(url,{method:'POST',headers:{origin,'content-type':'application/json',...headers},
    body:typeof body==='string'?body:JSON.stringify(body)}))
}
beforeEach(()=>{
  mocks.phone.mockResolvedValue(null)
  mocks.getUser.mockResolvedValue({data:{user:{id:'example-admin'}}})
  mocks.from.mockReturnValue({select:mocks.select})
  mocks.select.mockReturnValue({eq:mocks.eq})
  mocks.eq.mockReturnValue({single:mocks.single})
  mocks.single.mockResolvedValue({data:{role:'admin',approved:true}})
  mocks.model.mockResolvedValue({output:{topic:'recruitment'}})
})
afterEach(()=>vi.resetAllMocks())

it('returns a private label after reading only the approved administrator profile',async()=>{
  const response=await post()
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(await response.json()).toEqual({topic:'recruitment'})
  expect(mocks.from).toHaveBeenCalledExactlyOnceWith('profiles')
  expect(mocks.select).toHaveBeenCalledExactlyOnceWith('role,approved')
  expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('id','example-admin')
})

it('denies cross-site, missing origin, phone view and support sessions before profile or model access',async()=>{
  expect((await post(payload,{origin:'https://other.example.test'})).status).toBe(403)
  expect((await post(payload,{'sec-fetch-site':'cross-site'})).status).toBe(403)
  expect((await POST(new Request(url,{method:'POST'}))).status).toBe(403)
  mocks.phone.mockResolvedValueOnce({canWrite:true})
  expect((await post()).status).toBe(403)
  for (const user of [null,{id:'admin',app_metadata:{support_view:'example'}}]) {
    mocks.getUser.mockResolvedValueOnce({data:{user}})
    expect((await post()).status).toBe(401)
  }
  expect(mocks.from).not.toHaveBeenCalled()
  expect(mocks.model).not.toHaveBeenCalled()
})

it('fails closed on role, approval, authentication or profile errors',async()=>{
  for(const data of [null,{role:'manager',approved:true},{role:'storekeeper',approved:true},
    {role:'admin',approved:false},{role:'admin',approved:'true'}]) {
    mocks.single.mockResolvedValueOnce({data})
    expect((await post()).status).toBe(403)
  }
  mocks.single.mockResolvedValueOnce({data:{role:'admin',approved:true},error:{}})
  expect((await post()).status).toBe(403)
  mocks.getUser.mockRejectedValueOnce(new Error('private account failure'))
  expect(await (await post()).json()).toEqual({topic:'unknown'})
  expect(mocks.model).not.toHaveBeenCalled()
})

it('rejects unrecognised fields, malformed bodies and commands with no model call',async()=>{
  for (const body of ['{',{},[],{question:'  '},{question:'x'.repeat(501)},{...payload,previous:'Private text'},
    {...payload,action:'send'},{...payload,transcript:['private']}]) expect((await post(body)).status).toBe(400)
  expect((await post(payload,{'content-type':'text/plain'})).status).toBe(415)
  expect((await post('x'.repeat(4097))).status).toBe(413)
  expect(await (await post({question:'Send messages to all applicants'})).json()).toEqual({topic:'unknown'})
  expect(mocks.model).not.toHaveBeenCalled()
})

it('never returns model text or provider errors',async()=>{
  mocks.model.mockResolvedValueOnce({output:{topic:'recruitment',reply:'private answer'}})
  expect(await (await post()).json()).toEqual({topic:'unknown'})
  mocks.model.mockRejectedValueOnce(new Error('private API key'))
  expect(await (await post()).json()).toEqual({topic:'unknown'})
})
