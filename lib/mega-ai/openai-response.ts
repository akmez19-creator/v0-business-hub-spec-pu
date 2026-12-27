import 'server-only'
import { z } from 'zod'
import { MEGA_MODEL } from './model'

export type ReviewFailure = 'access' | 'credits' | 'unavailable' | 'invalid'
export class ReviewError extends Error {
  constructor(readonly code: ReviewFailure) {
    super('Proposal review failed.')
    this.name='ReviewError'
  }
}

type RequestSpec = {
  kind:'topic'|'proposal_review'
  instructions:string
  input:string
  schema:Record<string,unknown>
}

// Accept exactly one completed structured answer. Never read a partial text,
// model explanation, tool result or refusal as a usable decision.
function parseResponse(value:unknown):unknown {
  const envelope=z.object({
    status:z.literal('completed'),error:z.null().optional(),incomplete_details:z.null().optional(),refusal:z.null().optional(),
    model:z.string(),output:z.array(z.discriminatedUnion('type',[
      z.object({type:z.literal('reasoning')}),
      z.object({type:z.literal('message'),role:z.literal('assistant'),status:z.literal('completed'),refusal:z.null().optional(),
        content:z.tuple([z.object({type:z.literal('output_text'),text:z.string().max(8192),refusal:z.null().optional()})])}),
    ])),
  }).parse(value)
  const messages=envelope.output.filter(item=>item.type==='message')
  const version=envelope.model.slice(MEGA_MODEL.length)
  if (!envelope.model.startsWith(MEGA_MODEL) || (version && !/^-\d{4}-\d{2}-\d{2}$/.test(version)) ||
      messages.length!==1 || envelope.output.at(-1)!==messages[0]) throw new ReviewError('invalid')
  return JSON.parse(messages[0].content[0].text)
}

async function call(spec:RequestSpec,key:string,signal:AbortSignal) {
  const response=await fetch('https://api.openai.com/v1/responses',{
    method:'POST',signal,cache:'no-store',redirect:'error',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},
    body:JSON.stringify({model:MEGA_MODEL,store:false,tools:[],tool_choice:'none',max_output_tokens:spec.kind==='topic'?256:1600,
      instructions:spec.instructions,input:spec.input,
      text:{format:{type:'json_schema',strict:true,name:spec.kind,schema:spec.schema}}}),
  })
  if (!response.ok) {
    if ([401,403,404].includes(response.status)) throw new ReviewError('access')
    if (response.status===402) throw new ReviewError('credits')
    if (response.status===429) {
      const error=(await response.json().catch(()=>null))?.error
      if ([error?.code,error?.type].some(v=>v==='insufficient_quota'||v==='billing_hard_limit_reached'))
        throw new ReviewError('credits')
    }
    throw new ReviewError(response.status===400 || response.status===422 ? 'invalid' : 'unavailable')
  }
  try { return parseResponse(await response.json()) }
  catch { throw new ReviewError('invalid') }
}

// Callers supply only prefiltered topic labels or approved wording and counts.
// This transport never retries or substitutes the configured model.
export async function structuredResponse(spec:RequestSpec):Promise<unknown> {
  if (Buffer.byteLength(spec.input)>(spec.kind==='topic'?1000:10_000)) throw new ReviewError('invalid')
  const key=process.env.OPENAI_API_KEY?.trim()
  if (!key) throw new ReviewError('access')
  const controller=new AbortController()
  let timer:ReturnType<typeof setTimeout>|undefined
  const timeout=new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>{reject(new ReviewError('unavailable'));controller.abort()},spec.kind==='topic'?5000:12_000)
  })
  try {
    return await Promise.race([call(spec,key,controller.signal),timeout])
  } catch (error) {
    if (error instanceof ReviewError) throw error
    throw new ReviewError('unavailable')
  } finally { clearTimeout(timer) }
}
