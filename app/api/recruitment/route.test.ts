import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {GET,POST} from './route'
const {queue,deliver,actorFor,change,phoneContext,auth}=vi.hoisted(()=>({
  queue:vi.fn(),deliver:vi.fn(),actorFor:vi.fn(),change:vi.fn(),phoneContext:vi.fn(),auth:vi.fn()
}))
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>({auth:{getUser:auth}})}))
vi.mock('@/lib/admin-account-panel/server',()=>({phoneContext}))
vi.mock('@/lib/recruitment/store',()=>({
  actorFor,continueAI:queue,change,transaction:async(fn:(db:object)=>Promise<unknown>)=>fn({}),
  readDesk:async()=>({role:'admin',revision:8,settings:{adIds:[]},applicants:[]})
}))
vi.mock('@/lib/recruitment/delivery',()=>({deliver}))
vi.mock('@/lib/facebook/comment-cache',()=>({listCachedComments:async()=>[]}))
const origin='https://example.test'
const url=origin+'/api/recruitment'
const id='12345678-1234-4000-8000-123456789000'
const cmd={type:'continueAI',revision:7,ids:[id]}
const post=(body:unknown=cmd,site=origin)=>POST(new Request(url,{
  method:'POST',headers:{origin:site,'content-type':'application/json'},body:JSON.stringify(body)
}))
beforeEach(()=>{
  vi.stubEnv('VERCEL_ENV','production')
  actorFor.mockResolvedValue({role:'admin'})
  auth.mockResolvedValue({data:{user:{id:'admin'}}})
  queue.mockResolvedValue({queued:1,skipped:0})
})
afterEach(()=>{vi.unstubAllEnvs();vi.resetAllMocks()})
it('does not enqueue on page load, refresh, preview, impersonation or a different site',async()=>{
  expect((await GET(new Request(url))).status).toBe(200)
  expect((await post(cmd,'https://other.test')).status).toBe(403)
  phoneContext.mockResolvedValueOnce(true)
  expect((await post()).status).toBe(403)
  auth.mockResolvedValueOnce({data:{user:{id:'admin',app_metadata:{support_view:true}}}})
  expect((await post()).status).toBe(401)
  vi.stubEnv('VERCEL_ENV','preview')
  expect((await post()).status).toBe(403)
  expect(queue).not.toHaveBeenCalled()
  expect(deliver).not.toHaveBeenCalled()
})
it('checks the dashboard actor and accepts only applicant ids',async()=>{
  for(const body of [{...cmd,ids:[]},{...cmd,ids:[id,id]},{...cmd,ids:['no']},{...cmd,text:'Send'},{...cmd,book:true}])
    expect((await post(body)).status).toBe(400)
  expect(queue).not.toHaveBeenCalled()
  expect(await (await post()).json()).toMatchObject({continued:{queued:1,skipped:0}})
  expect(actorFor).toHaveBeenCalledWith({},'admin',true)
  expect(queue).toHaveBeenCalledExactlyOnceWith({},{role:'admin'},cmd)
  expect(change).not.toHaveBeenCalled()
  expect(deliver).not.toHaveBeenCalled()
})
