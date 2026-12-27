import { phoneContext } from '@/lib/admin-account-panel/server'
import { createClient } from '@/lib/supabase/server'
import { chatRequest, chatTopic, type ChatTopic } from '@/lib/mega-ai/chat-topic'

export const runtime='nodejs'
const result=(topic:ChatTopic='unknown',status=200)=>Response.json({topic},
  {status,headers:{'Cache-Control':'private, no-store'}})

export async function POST(request:Request) {
  try {
    const site=request.headers.get('sec-fetch-site')
    if (request.method!=='POST' || request.headers.get('origin')!==new URL(request.url).origin ||
        (site && site!=='same-origin') || await phoneContext()) return result('unknown',403)
    const client=await createClient()
    const {data:{user},error}=await client.auth.getUser()
    if (error || !user?.id || user.app_metadata?.support_view) return result('unknown',401)
    const profile=await client.from('profiles').select('role,approved').eq('id',user.id).single()
    if (profile.error || profile.data?.approved!==true || profile.data.role!=='admin') return result('unknown',403)

    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')
      return result('unknown',415)
    if (Number(request.headers.get('content-length'))>4096) return result('unknown',413)
    const raw=await request.text()
    if (raw.length>4096) return result('unknown',413)
    let body:unknown
    try {body=JSON.parse(raw)} catch {return result('unknown',400)}
    const parsed=chatRequest.safeParse(body)
    if (!parsed.success) return result('unknown',400)
    return result(await chatTopic(parsed.data.question,parsed.data.previous))
  } catch {return result('unknown',503)}
}
