import 'server-only'
import { MEGA_MODEL } from './model'

export type ModelAccess = 'available' | 'denied' | 'unknown'
const maxBytes=16*1024

// Check catalogue visibility only. A successful lookup does not prove that a
// particular request can be generated or that there is available credit.
async function lookup(key:string,signal:AbortSignal):Promise<ModelAccess> {
  const res=await fetch('https://api.openai.com/v1/models/'+MEGA_MODEL,{
    method:'GET',headers:{Authorization:'Bearer '+key,Accept:'application/json'},
    redirect:'error',cache:'no-store',signal,
  })
  if (res.redirected || signal.aborted || res.status!==200 || !res.body ||
      Number(res.headers.get('content-length'))>maxBytes) {
    void res.body?.cancel().catch(()=>{})
    return !signal.aborted && !res.redirected && [401,403,404].includes(res.status) ? 'denied' : 'unknown'
  }
  const body=new Uint8Array(maxBytes)
  let size=0
  const reader=res.body.getReader()
  try {
    while (true) {
      const {value,done}=await reader.read()
      if (done) break
      if (signal.aborted || size+value.byteLength>maxBytes) {
        void reader.cancel().catch(()=>{})
        return 'unknown'
      }
      body.set(value,size)
      size+=value.byteLength
    }
  } finally { reader.releaseLock() }
  const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body.subarray(0,size)))
  return data?.object==='model' && data.id===MEGA_MODEL && !data.error ? 'available' : 'unknown'
}

export async function checkModelAccess():Promise<ModelAccess> {
  const key=process.env.OPENAI_API_KEY?.trim()
  if (!key) return 'unknown'
  const controller=new AbortController()
  let timer:ReturnType<typeof setTimeout>|undefined
  const timeout=new Promise<ModelAccess>(resolve=>{
    timer=setTimeout(()=>{resolve('unknown');controller.abort()},3500)
  })
  try { return await Promise.race([lookup(key,controller.signal),timeout]) }
  catch { return 'unknown' }
  finally { clearTimeout(timer) }
}
