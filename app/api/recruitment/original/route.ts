import { createClient } from '@/lib/supabase/server'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { canReviewMessenger } from '@/lib/messenger/review-access'
import { listCachedMessages } from '@/lib/messenger/cache'
import { listMessages } from '@/lib/whatsapp/store'
import { actorFor, byId, transaction } from '@/lib/recruitment/store'
import { RecruitmentError } from '@/lib/recruitment/validation'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'

export const dynamic='force-dynamic'
export const runtime='nodejs'
const headers={'Cache-Control':'private, no-store'}
const fail=(status:number)=>Response.json({error:'Original messages unavailable.'},{status,headers})

// Show only native file links from the two channel stores. No applicant URL,
// attachment payload, access token or raw webhook is a viewing instruction.
function messengerFile(file:{url:string|null,type:string}) {
  if (typeof file.url!=='string' || typeof file.type!=='string') return []
  try {
    const url=new URL(file.url)
    if ([...url.searchParams.keys()].some(key=>/^access_token$/i.test(key)) || url.protocol!=='https:' || url.port || url.username || url.password ||
        !/(?:^|\.)(?:fbcdn\.net|fbsbx\.com)$/i.test(url.hostname)) return []
    return [{type:file.type,url:url.href}]
  } catch { return [] }
}

export async function GET(request:Request) {
  try {
    if (await phoneContext()) return fail(403)
    const auth=await createClient()
    const {data:{user},error}=await auth.auth.getUser()
    if (error || !user || user.app_metadata?.support_view) return fail(401)
    const params=new URL(request.url).searchParams, id=params.get('id')
    if (!id || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id) || [...params].length!==1) return fail(400)

    // Resolve the owner and recipient from the application, never from the URL.
    const source=await transaction(async db=>{
      const actor=await actorFor(db,user.id)
      if (actor.role!=='admin' || !canReviewMessenger({role:actor.role,approved:true},user.email)) return null
      const a=await byId(db,id)
      const business=Object.values(AUTOPILOT_BUSINESSES).find(b=>b.code===a.business)
      if (!business || !a.contact || !/^\d{5,30}$/.test(a.contact) ||
          (a.channel!=='whatsapp' && a.channel!=='messenger')) return null
      const turns=await db.query<{inbound_id:string,received:Date}>([
        'select inbound_id,received from recruitment.turns where applicant_id=$1 and channel=$2',
        'and not restricted order by received desc limit 100',
      ].join(' '),[id,a.channel])
      return {channel:a.channel,contact:a.contact,business,turns:new Map(turns.rows.map(t=>[t.inbound_id,+t.received]))}
    },true)
    if (!source) return fail(403)
    const {channel,contact,business,turns}=source
    // Both readers use saved history only. No inbox mark-read, synchronisation,
    // AI extraction, or download is performed by this request.
    const native=channel==='whatsapp'
      ? (await listMessages(contact,business.phoneNumberId,100)).messages
        .filter(m=>m.waId===contact && m.phoneNumberId===business.phoneNumberId)
        .map(m=>{
          const media=m.direction==='in' && ['image','audio','video','document','sticker'].includes(m.type) &&
            m.mediaId && /^\d+$/.test(m.mediaId)
          const kind=m.type==='edit'?'Edited message':m.type==='reaction'?'Reaction':
            m.type==='revoke'?'Removed message':m.type==='external'?'Delivery status':m.type
          const text=m.type==='edit'?m.editedBody:m.type==='reaction'?m.reactionEmoji||'Reaction removed':
            m.type==='revoke'?'':m.body
          return {id:m.id,direction:m.direction,at:m.createdAt,text:text??'',kind,status:m.status??null,
            attachments:media?[{type:m.mediaMime||m.type,url:'/api/inbox/whatsapp/media/'+m.mediaId}]:[]}
        })
      : (await listCachedMessages(business.pageId,contact)).slice(-100).map(m=>({
          id:m.id,direction:m.fromPage?'out':'in',at:m.createdTime,text:m.text,
          kind:m.attachments.length?'Attachment':
            m.fromPage && m.text==='Lead information detected and captured'?'System notice':'text',status:null,
          attachments:m.fromPage?[]:m.attachments.flatMap(messengerFile),
        }))
    // An unrelated inbound ends this portion of the transcript. Don't show
    // older customer chats or a staff answer to a different enquiry.
    let linked=false
    const messages=native.flatMap(({id:mid,...m})=>{
      if (m.direction==='in') linked=turns.get(mid)===Date.parse(m.at)
      return linked && (m.direction==='in' || m.direction==='out') ? [m] : []
    })
    return Response.json({messages},{headers})
  } catch(e) {
    return fail(e instanceof RecruitmentError?e.status:503)
  }
}
