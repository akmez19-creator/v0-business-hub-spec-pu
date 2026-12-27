import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GET } from './route'

const { authorized, collect, send }=vi.hoisted(()=>({
  authorized:vi.fn<()=>boolean>(),
  collect:vi.fn<()=>Promise<{id:string,inbound:string}[]>>(),
  send:vi.fn<(id:string,request:{inbound:string})=>Promise<void>>(),
}))
vi.mock('@/lib/inbox-autopilot/http',()=>({cronAuthorized:authorized}))
vi.mock('@/lib/recruitment/store',()=>({transaction:(fn:typeof collect)=>fn()}))
vi.mock('@/lib/recruitment/ingest',()=>({ingest:collect}))
vi.mock('@/lib/recruitment/delivery',()=>({deliver:send}))

const defer=vi.hoisted(()=>vi.fn())
vi.mock('@/lib/recruitment/pending',()=>({waitForCapacity:defer}))
const run=()=>GET(new Request('https://example.test/api/cron/recruitment'))
const enquiries=(count:number)=>Array.from({length:count},(_,i)=>({id:String(i),inbound:'m'+i}))

beforeEach(()=>{
  vi.stubEnv('VERCEL_ENV','production')
  authorized.mockReturnValue(true)
  collect.mockResolvedValue([])
  send.mockResolvedValue(undefined)
})
afterEach(()=>{
  vi.resetAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it('keeps authorization and production checks ahead of intake',async()=>{
  authorized.mockReturnValueOnce(false)
  expect((await run()).status).toBe(401)
  vi.stubEnv('VERCEL_ENV','preview')
  expect((await run()).status).toBe(401)
  expect(collect).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

it('handles a burst beyond ten, once per applicant, without retrying uncertain sends on the next scan',async()=>{
  const fresh=enquiries(17)
  collect.mockResolvedValueOnce([...fresh,{id:'3',inbound:'newest'}])
  let active=0, peak=0
  send.mockImplementation(async id=>{
    peak=Math.max(peak,++active)
    await Promise.resolve()
    active--
    if (id==='1') throw new Error('Unconfirmed send')
  })
  expect(await (await run()).json()).toMatchObject({ok:true,review:1,unattempted:0})
  expect(peak).toBe(3)
  expect(send).toHaveBeenCalledWith('3',{inbound:'newest'})
  expect(send).toHaveBeenCalledWith('16',{inbound:'m16'})
  expect(new Set(send.mock.calls.map(([id])=>id))).toEqual(new Set(fresh.map(entry=>entry.id)))
  expect(await (await run()).json()).toMatchObject({review:0,unattempted:0})
  expect(send).toHaveBeenCalledTimes(17)
})

it('defers only applicants beyond capacity, without replaying attempted transmissions',async()=>{
  collect.mockResolvedValueOnce(enquiries(65))
  expect(await (await run()).json()).toMatchObject({review:5,unattempted:5})
  await run()
  expect(send).toHaveBeenCalledTimes(60)
  expect(defer).toHaveBeenCalledTimes(5)
  expect(defer.mock.calls.map(c=>c[1])).toEqual(['60','61','62','63','64'])
})

it('stops starting work at the deadline and awaits in-flight outcomes',async()=>{
  vi.useFakeTimers({toFake:['Date']})
  collect.mockResolvedValueOnce(enquiries(12))
  send.mockImplementation(async id=>{
    await Promise.resolve()
    vi.setSystemTime(Date.now()+51_000)
    if (id==='2') throw new Error('Check send')
  })
  expect(await (await run()).json()).toMatchObject({review:10,unattempted:9})
  expect(send).toHaveBeenCalledTimes(3)
})
