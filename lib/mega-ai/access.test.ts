import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { checkModelAccess } from './access'
import { MEGA_MODEL } from './model'

vi.mock('server-only',()=>({}))
const request=vi.fn<typeof fetch>()
const model={id:MEGA_MODEL,object:'model'}
beforeEach(()=>{
  request.mockReset()
  vi.spyOn(globalThis,'fetch').mockImplementation(request)
  vi.stubEnv('OPENAI_API_KEY','test-only-token')
})
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();vi.restoreAllMocks()})

it('checks visibility with a single uncached read only and no input or generation',async()=>{
  request.mockResolvedValue(Response.json(model))
  expect(await checkModelAccess()).toBe('available')
  expect(request).toHaveBeenCalledOnce()
  expect(request).toHaveBeenCalledWith('https://api.openai.com/v1/models/gpt-6.3-astra',{
    method:'GET',redirect:'error',cache:'no-store',signal:expect.any(AbortSignal),
    headers:{Accept:'application/json',Authorization:'Bearer test-only-token'},
  })
})
it.each([401,403,404])('treats HTTP %i as denied',async status=>{
  request.mockResolvedValue(new Response('private response',{status}))
  expect(await checkModelAccess()).toBe('denied')
})
it.each([302,402,429,503])('does not infer access from HTTP %i or retry',async status=>{
  request.mockResolvedValue(Response.json(model,{status}))
  expect(await checkModelAccess()).toBe('unknown')
  expect(request).toHaveBeenCalledOnce()
})
it.each([{...model,id:'different'}, {...model,object:'list'}, {...model,error:{}}, null])(
  'rejects unverified model metadata %i',async data=>{
    request.mockResolvedValue(Response.json(data))
    expect(await checkModelAccess()).toBe('unknown')
  })
it('hides malformed data, upstream failures and redirects',async()=>{
  const redirected=Response.json(model)
  Object.defineProperty(redirected,'redirected',{value:true})
  request.mockResolvedValueOnce(redirected).mockResolvedValueOnce(new Response('private error'))
    .mockRejectedValueOnce(new Error('private network error'))
  for (let i=0;i<3;i++) expect(await checkModelAccess()).toBe('unknown')
  expect(request).toHaveBeenCalledTimes(3)
})
it('limits declared and streamed body sizes',async()=>{
  request.mockResolvedValueOnce(Response.json(model,{headers:{'content-length':'20000'}}))
    .mockResolvedValueOnce(new Response(new ReadableStream({start(c){
      c.enqueue(new TextEncoder().encode(JSON.stringify(model)))
      c.enqueue(new TextEncoder().encode(' '.repeat(16384)))
      c.close()
    }})))
  expect(await checkModelAccess()).toBe('unknown')
  expect(await checkModelAccess()).toBe('unknown')
})
it.each(['headers','body'])('aborts even when the %s stall',async phase=>{
  vi.useFakeTimers()
  if (phase==='headers') request.mockImplementation(()=>new Promise(()=>{}))
  else request.mockResolvedValue(new Response(new ReadableStream()))
  const result=checkModelAccess()
  await vi.advanceTimersByTimeAsync(3500)
  expect(await result).toBe('unknown')
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true)
  expect(request).toHaveBeenCalledOnce()
})
it('makes no requests without credentials',async()=>{
  vi.stubEnv('OPENAI_API_KEY',' ')
  expect(await checkModelAccess()).toBe('unknown')
  expect(request).not.toHaveBeenCalled()
})
