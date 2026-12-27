import { whatsappToken } from '@/lib/whatsapp/store'
import { RecruitmentError } from '@/lib/recruitment/validation'
import { headers, nativeUrl, readHistory, type ScopedFile } from '../original/history'

export const dynamic='force-dynamic'
export const runtime='nodejs'

const inline=new Set([
  'image/jpeg','image/png','image/webp','image/gif','image/avif',
  'audio/mpeg','audio/mp4','audio/ogg','audio/wav','audio/webm','audio/aac','audio/amr',
  'video/mp4','video/webm','video/quicktime','video/3gpp',
])
const download=new Map([
  ['application/pdf','pdf'],['application/octet-stream','bin'],['application/msword','bin'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document','docx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','xlsx'],
  ['text/plain','txt'],
])
function fail(status:number) {
  return Response.json({error:'Attachment unavailable.'},{status,headers})
}

// Preserve common audio codec parameters and provider aliases while
// preventing a replacement payload from changing a document into a preview.
function allowedType(source:string,type:string) {
  if (type==='application/octet-stream') return true
  if (source==='file' || source==='document') return download.has(type)
  if (source==='voice') return inline.has(type) && type.startsWith('audio/')
  if (source==='sticker') return inline.has(type) && type.startsWith('image/')
  if (source.includes('/')) return source===type && (inline.has(type) || download.has(type))
  return inline.has(type) && type.startsWith(source+'/')
}
async function stream(file:ScopedFile,range:string|null) {
  const init={cache:'no-store',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(30_000)} as const
  const outgoing=new Headers()
  let url:string|null
  if (file.channel==='whatsapp') {
    const token=whatsappToken()
    if (!token) return fail(503)
    outgoing.set('Authorization','Bearer '+token)
    const lookup=await fetch('https://graph.facebook.com/v21.0/'+file.source,{...init,headers:new Headers(outgoing)})
    if (!lookup.ok || lookup.redirected) return fail(404)
    const meta=await lookup.json()
    url=nativeUrl(meta?.url,true)
    if (!url || meta.id!==file.source) return fail(404)
    if (typeof meta.mime_type==='string' && !allowedType(file.type,meta.mime_type.split(';')[0].trim().toLowerCase())) return fail(415)
  } else {
    url=nativeUrl(file.source)
    if (!url) return fail(404)
  }
  // Only the WhatsApp lookup and its exact download host receive the token.
  if (range) outgoing.set('Range',range)
  const upstream=await fetch(url,{...init,headers:outgoing})
  if (!upstream.body || upstream.redirected || !(upstream.status===200 || (range && upstream.status===206)))
    return fail(upstream.status===416?416:404)
  const type=upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase()??''
  const extension=download.get(type)
  if (!allowedType(file.type,type)) {
    await upstream.body.cancel()
    return fail(415)
  }
  const response=new Headers(headers)
  response.set('Cross-Origin-Resource-Policy','same-origin')
  response.set('Content-Security-Policy',"default-src 'none'; sandbox")
  response.set('Content-Type',extension?'application/octet-stream':type)
  response.set('Content-Disposition',extension?'attachment; filename="recruitment-file.'+extension+'"':'inline')
  const bytes=upstream.headers.get('content-range')
  if (upstream.status===206) {
    if (!bytes || !/^bytes \d+-\d+\/(?:\d+|\*)$/.test(bytes)) return fail(502)
    response.set('Content-Range',bytes)
  }
  if (upstream.headers.get('accept-ranges')==='bytes' || upstream.status===206) response.set('Accept-Ranges','bytes')
  const length=upstream.headers.get('content-length')
  if (length && /^\d+$/.test(length) && !upstream.headers.has('content-encoding')) response.set('Content-Length',length)
  return new Response(upstream.body,{status:upstream.status,headers:response})
}

export async function GET(request:Request) {
  try {
    if (request.headers.get('sec-fetch-site')==='cross-site') return fail(403)
    const {selected}=await readHistory(request,true)
    if (!selected) return fail(404)
    const range=request.headers.get('range')
    if (range!==null && !/^bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})$/.test(range)) return fail(416)
    return await stream(selected,range)
  } catch (e) {
    return fail(e instanceof RecruitmentError?e.status:503)
  }
}
