import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GET } from './route'

const { authorized, collect, send }=vi.hoisted(()=>({
  authorized:vi.fn<()=>boolean>(),
  collect:vi.fn<()=>Promise<{id:string,inbound:string}[]>>(),
  send:vi.fn<(id:string,request:{inbound:string})=>Promise<void>>(),
}))
vi.mock('@/lib/inbox-autopilot/http',()=>({cronAuthorized:authorized}))
const backgroundQueue=vi.hoisted(()=>vi.fn())
vi.mock('@/lib/recruitment/store',()=>({transaction:(fn:typeof collect)=>fn(),backgroundQueue}))
const topicOpenings=vi.hoisted(()=>vi.fn())
const checkTopics=vi.hoisted(()=>vi.fn())
vi.mock('@/lib/recruitment/ingest',()=>({ingest:collect,topicOpenings}))
vi.mock('@/lib/recruitment/topic-check',()=>({checkTopics}))
const preview=vi.hoisted(()=>vi.fn())
vi.mock('@/lib/recruitment/delivery',()=>({deliver:send,previewRecovery:preview}))

const defer=vi.hoisted(()=>vi.fn())
vi.mock('@/lib/recruitment/pending',()=>({waitForCapacity:defer}))
const run=()=>GET(new Request('https://example.test/api/cron/recruitment'))
const enquiries=(count:number)=>Array.from({length:count},(_,i)=>({id:String(i),inbound:'m'+i}))

beforeEach(()=>{
  vi.stubEnv('VERCEL_ENV','production')
  authorized.mockReturnValue(true)
  collect.mockResolvedValue([])
  backgroundQueue.mockResolvedValue([])
  topicOpenings.mockResolvedValue([])
  checkTopics.mockResolvedValue(new Set())
  send.mockResolvedValue(undefined)
  defer.mockResolvedValue(true)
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
  expect(topicOpenings).not.toHaveBeenCalled()
  expect(backgroundQueue).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

it('continues an eligible backlog with no active dashboard and no new messages',async()=>{
  backgroundQueue.mockResolvedValueOnce(enquiries(2))
  expect(await (await run()).json()).toMatchObject({background:2,review:0})
  expect(send).toHaveBeenCalledTimes(2)
  await run()
  expect(send).toHaveBeenCalledTimes(2)
})
it('keeps fresh conversations separate and first, even on a background failure',async()=>{
  collect.mockResolvedValue(enquiries(1))
  backgroundQueue.mockResolvedValueOnce([{id:'later',inbound:'m2'}])
  await run()
  expect(backgroundQueue).toHaveBeenCalledWith(undefined,['0'])
  expect(send.mock.calls.map(a=>a[0])).toEqual(['0','later'])
  backgroundQueue.mockRejectedValueOnce(new Error('offline'))
  const log=vi.spyOn(console,'error').mockImplementation(()=>{})
  try {
    expect((await run()).status).toBe(200)
    expect(send.mock.calls.map(a=>a[0])).toEqual(['0','later','0'])
    expect(log).toHaveBeenCalledOnce()
  } finally { log.mockRestore() }
})

it('continues the main scan when the optional topic reader is unavailable',async()=>{
  checkTopics.mockRejectedValueOnce(new Error('offline'))
  collect.mockResolvedValueOnce(enquiries(1))
  expect((await run()).status).toBe(200)
  expect(send).toHaveBeenCalledOnce()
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

it('defers only an exact verified reply if ordinary overflow deferral was blocked',async()=>{
  collect.mockResolvedValueOnce(enquiries(63))
  defer.mockResolvedValue(false)
  preview.mockResolvedValueOnce({text:'Verified job answer',appointment:null})
    .mockResolvedValueOnce(null).mockResolvedValueOnce({text:'Booking',appointment:'slot'})
  await run()
  expect(send).toHaveBeenCalledTimes(60)
  expect(preview).toHaveBeenCalledTimes(3)
  expect(defer.mock.calls.filter(c=>c[3])).toEqual([[undefined,'60','m60','Verified job answer']])
})

it('checks up to three independent topic batches and keeps other verdicts on one outage',async()=>{
  topicOpenings.mockResolvedValueOnce(enquiries(36))
  checkTopics.mockResolvedValueOnce(new Set(['10'])).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Set(['33']))
  expect((await run()).status).toBe(200)
  expect(checkTopics.mock.calls.map(args=>args[0].length)).toEqual([12,12,12])
  expect(collect).toHaveBeenCalledWith(undefined,new Set(['10','33']))
})
