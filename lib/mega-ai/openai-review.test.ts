import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assessFixes, MEGA_MODEL, ReviewError, type ReviewFailure } from './openai-review'

vi.mock('server-only',()=>({}))
vi.mock('./suggestions',()=>({discover:()=>[],suggestions:[
  {id:'ask',area:'sales',title:'Ask which product',phrases:['i want one','can i get two'],internalNote:'hidden field'},
  {id:'intent',area:'rider',title:'Recognise a rider enquiry',phrases:['can i apply as a rider']},
  {id:'unused',area:'rider',title:'Not selected',phrases:['do not include']},
]}))

const row={id:'ask',area:'sales' as const,occurrences:8,threads:5,scenarios:15,regressions:0}
const job={...row,id:'intent',area:'rider' as const,occurrences:1,threads:1}
const good={id:'ask',verdict:'recommend',reason:'consistent'}
const limited={id:'intent',verdict:'review',reason:'limited_history'}
const message=(data:unknown={reviews:[good]})=>({
  type:'message',status:'completed',role:'assistant',content:[{type:'output_text',text:JSON.stringify(data)}],
})
const complete=(output:unknown[]=[message()])=>({status:'completed',error:null,model:MEGA_MODEL,output})
const response=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}})
const request=vi.fn<typeof fetch>()
beforeEach(()=>{
  request.mockReset()
  vi.spyOn(globalThis,'fetch').mockImplementation(request)
  vi.stubEnv('OPENAI_API_KEY','test-only-token')
})
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();vi.restoreAllMocks()})

async function failure(result:ReturnType<typeof assessFixes>, code:ReviewFailure) {
  await expect(result).rejects.toBeInstanceOf(ReviewError)
  await expect(result).rejects.toMatchObject({code})
  await expect(result).rejects.toThrow(/^Proposal review failed\.$/)
}

describe('Admin proposal review',()=>{
  it('sends one bounded non-stored request with a strict ID allowlist, no tools and only curated inputs',async()=>{
    request.mockResolvedValue(response(complete([{type:'reasoning',summary:[]},message({reviews:[limited,good]})])))
    expect(await assessFixes([row,job])).toEqual([good,limited])
    expect(request).toHaveBeenCalledTimes(1)
    const [url,options]=request.mock.calls[0]
    expect(url).toBe('https://api.openai.com/v1/responses')
    expect(options).toMatchObject({method:'POST',redirect:'error',cache:'no-store',
      headers:{Authorization:'Bearer test-only-token','Content-Type':'application/json'}})
    const payload=JSON.parse(String(options?.body))
    expect(MEGA_MODEL).toBe('gpt-6.3-astra')
    expect(payload).toMatchObject({model:MEGA_MODEL,store:false,tools:[],tool_choice:'none',max_output_tokens:1600})
    expect(JSON.parse(payload.input)).toEqual({proposals:[
      {...row,title:'Ask which product',examples:['i want one','can i get two']},
      {...job,title:'Recognise a rider enquiry',examples:['can i apply as a rider']},
    ]})
    expect(options?.body).not.toMatch(/test-only-token|hidden field|Not selected|do not include/)
    expect(payload.text.format).toMatchObject({type:'json_schema',strict:true,schema:{additionalProperties:false,
      required:['reviews'],properties:{reviews:{items:{additionalProperties:false,required:['id','verdict','reason'],
        properties:{id:{enum:['ask','intent']}}}}}}})
  })
  it('sends exactly the selected approved wording from this rule',async()=>{
    request.mockResolvedValue(response(complete()))
    expect(await assessFixes([{...row,selected:['can i get two']}])).toEqual([good])
    const payload=JSON.parse(String(request.mock.calls[0][1]?.body))
    expect(JSON.parse(payload.input)).toEqual({proposals:[
      {...row,title:'Ask which product',examples:['can i get two']},
    ]})
    expect(payload.input).not.toContain('i want one')
  })
  it('does not invoke a model with empty selections or a missing key',async()=>{
    vi.stubEnv('OPENAI_API_KEY',' ')
    expect(await assessFixes([])).toEqual([])
    await failure(assessFixes([row]),'access')
    expect(request).not.toHaveBeenCalled()
  })
  it.each([
    [{...row,id:'private utterance'}],[{...row,area:'rider'}],[row,row],Array(13).fill(row),
    [{...row,threads:10}],[{...row,threads:-1}],[{...row,occurrences:51111111}],
    [{...row,regressions:NaN}],[{...row,scenarios:Infinity}],[{...row,occurrences:3.4}],
    [{...row,selected:[]}],[{...row,selected:['can i apply as a rider']}],
    [{...row,selected:['i want one','i want one']}],[{...row,selected:['I want one']}],
    [{...row,selected:['i want one','private phrase']}],[{...row,selected:['can i get two ']}],
    [{...row,text:'Customer message'}],[{...row,phrases:['customer question']}],
  ].map(input=>({input})))('rejects invalid input before accessing the provider · %#',async({input})=>{
    await failure(assessFixes(input as Parameters<typeof assessFixes>[0]),'invalid')
    expect(request).not.toHaveBeenCalled()
  })
  it.each([
    {...complete(),status:'incomplete'}, {...complete(),incomplete_details:{reason:'max_output_tokens'}},
    {...complete(),error:{message:'private details'}}, {...complete(),model:'other-provider'},
    complete([]),complete([message(),message()]),complete([{type:'function_call'},message()]),
    complete([{...message(),content:[{type:'refusal',refusal:'private reason'}]}]),
    {...complete(),refusal:'private reason'},complete([{...message(),refusal:'private reason'}]),
    complete([{...message(),content:[{...message().content[0],refusal:'private reason'}]}]),
    complete([{...message(),content:[...message().content,{type:'refusal',refusal:'private reason'}]}]),
    complete([{...message(),status:'incomplete'}]),complete([{...message(),role:'user'}]),
    complete([{...message(),content:[{type:'output_text',text:'not JSON'}]}]),
    complete([message({reviews:[]})]),complete([message({reviews:[good],advice:'private suggestion'})]),
    complete([message({reviews:[{...good,explanation:'private reason'}]})]),
    complete([message({reviews:[{...good,id:'unused'}]})]),complete([message({reviews:[limited]})]),
    complete([message({reviews:[{...good,verdict:'publish'}]})]),
    complete([message({reviews:[{...good,verdict:'review'}]})]),
    complete([message({reviews:[{...good,verdict:'reject'}]})]),
    complete([message({reviews:[{...good,reason:'conflict'}]})]),
    complete([message({reviews:[{...good,reason:'unrecognized'}]})]),
  ])('rejects incomplete, refused or untrusted output without retry · %#',async data=>{
    request.mockResolvedValue(response(data))
    await failure(assessFixes([row]),'invalid')
    expect(request).toHaveBeenCalledTimes(1)
  })
  it.each([[good,good],[good],[good,limited,limited],[good,{...limited,id:'unused'}]])(
    'never accepts partial, duplicate or out-of-scope votes · %#',async(...reviews)=>{
      request.mockResolvedValue(response(complete([message({reviews})])))
      await failure(assessFixes([row,job]),'invalid')
    })
  it.each([{...row,scenarios:0},{...row,regressions:1},{...row,threads:1}])(
    'rejects unsafe recommendations even with valid structured output · %#',async input=>{
      request.mockResolvedValue(response(complete()))
      await failure(assessFixes([input]),'invalid')
    })
  it('allows explicit rejection for a conflicting simulation',async()=>{
    const conflict={id:row.id,verdict:'reject',reason:'conflict'}
    request.mockResolvedValue(response(complete([message({reviews:[conflict]})])))
    expect(await assessFixes([{...row,regressions:2}])).toEqual([conflict])
  })
  it.each([
    [400,'','invalid'],[401,'','access'],[403,'','access'],[404,'','access'],[402,'','credits'],
    [429,'insufficient_quota','credits'],[429,'billing_hard_limit_reached','credits'],
    [429,'rate_limit_exceeded','unavailable'],[503,'','unavailable'],
  ] as const)('returns a safe error for HTTP %i / %s',async(status,code,category)=>{
    request.mockResolvedValue(response({error:{code,message:'private upstream error'}},status))
    await failure(assessFixes([row]),category)
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('does not leak network errors or retry on another model',async()=>{
    request.mockRejectedValue(new Error('test-only-token: private upstream response'))
    await failure(assessFixes([row]),'unavailable')
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('aborts after the deadline even if the transport never settles',async()=>{
    vi.useFakeTimers()
    request.mockImplementation(()=>new Promise(()=>{}))
    const result=failure(assessFixes([row]),'unavailable')
    await vi.advanceTimersByTimeAsync(12_000)
    await result
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(request).toHaveBeenCalledTimes(1)
  })
})
