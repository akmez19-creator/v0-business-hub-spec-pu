import 'server-only'
import { createHash } from 'node:crypto'
import { createClient } from '@/lib/supabase/server'
import { phoneContext } from '@/lib/admin-account-panel/server'
import { canReviewMessenger } from '@/lib/messenger/review-access'
import { listCachedMessages, normaliseAttachments } from '@/lib/messenger/cache'
import { listMessages } from '@/lib/whatsapp/store'
import { actorFor, byId, transaction } from '@/lib/recruitment/store'
import { RecruitmentError } from '@/lib/recruitment/validation'
import { attachmentRef } from '@/lib/recruitment/attachment-ref'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'

export const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}

export function nativeUrl(value:unknown,whatsapp=false) {
  if (typeof value!=='string') return null
  try {
    const url=new URL(value)
    if (url.protocol!=='https:' || url.port || url.username || url.password || url.hash ||
        [...url.searchParams.keys()].some(k=>/^access_token$/i.test(k))) return null
    const allowed=whatsapp ? url.hostname==='lookaside.fbsbx.com' : /(?:^|\.)(?:fbcdn\.net|fbsbx\.com)$/i.test(url.hostname)
    return allowed ? url.href : null
  } catch { return null }
}

function fail(status:number):never {
  throw new RecruitmentError('Original messages unavailable.',status)
}

function fileType(type:string) {
  const mime=type.toLowerCase().split(';')[0].trim()
  return /^(?:image|audio|video|sticker|voice|document|file|(?:image|audio|video|application)\/[a-z0-9.+-]{1,80})$/.test(mime) ? mime : 'file'
}

// A file must belong to the same incoming provider message as the unrestricted
// recruitment turn. Missing proof leaves the transcript readable without a link.
type TurnSource={inbound_id:string,received:Date,media:unknown}
export function turnsSql(channel:'whatsapp'|'messenger') {
  const media=channel==='whatsapp' ? `select m.media_id from public.whatsapp_messages m
    where m.phone_number_id=$3 and m.wa_id=$4 and m.id=t.inbound_id and m.created_at=t.received
      and m.direction='in' and m.type in ('audio','video','image','document','sticker')
      and m.id not like 'local-%' and coalesce(m.raw#>>'{_inbox,receiptOnly}','false')='false'
      and coalesce(m.raw#>>'{_inbox,provisionalTimestamp}','false')='false'
      and to_jsonb(m)->>'error' is null and not (m.raw ?| array['errors','unsupported'])
      and m.raw->>'from'=m.wa_id and m.raw->>'id'=m.id and m.raw->>'type'=m.type
      and m.raw->(m.type::text)->>'id'=m.media_id and m.raw#>>'{_inbox,contentSource}'='webhook'
      and not (m.raw ?| array['edit','revoke','view_once']) and not (m.raw->(m.type::text) ? 'view_once')
      and coalesce(m.raw->>'imported','false')='false'
      and not exists(select from public.whatsapp_messages r where r.phone_number_id=m.phone_number_id
        and r.wa_id=m.wa_id and r.direction='in' and r.type='revoke' and r.created_at>=m.created_at
        and coalesce(r.raw#>>'{revoke,original_message_id}',r.raw#>>'{revoke,message_id}',m.id)=m.id)`
    : `select m.attachments from public.messenger_messages m
    where m.page_id=$3 and m.psid=$4 and m.mid=t.inbound_id and m.created_at=t.received and m.direction='in'
      and coalesce(m.raw->>'imported','false')='false' and coalesce(m.raw#>>'{message,is_deleted}','false')='false'
      and coalesce(m.raw#>>'{message,is_edited}','false')='false'
      and coalesce(m.raw#>>'{message,is_echo}','false')='false'
      and not m.is_echo and m.app_id is null and m.mid not like 'local-%'
      and (
        (m.raw#>>'{recipient,id}'=m.page_id and m.raw#>>'{sender,id}'=m.psid
          and m.raw#>>'{message,mid}'=m.mid and not (m.raw ?| array['message_edit','edit','revoke']))
        or (m.raw#>>'{_akmez_history,source}'='meta_graph' and m.raw#>>'{message,from,id}'=m.psid
          and m.raw#>>'{message,id}'=m.mid and m.raw->'sender' is null and m.raw->'recipient' is null)
        -- sync.ts stores a scoped Graph refresh as normalized attachments
        -- only. Never use that fallback if a conflicting webhook exists.
        or (m.raw is null and case when jsonb_typeof(m.attachments)='array' then
          not exists(select from jsonb_array_elements(m.attachments) f where
            case when jsonb_typeof(f)='object' then not (f ?& array['type','url']) or
              (f-array['type','url'])<>'{}'::jsonb else true end) else false end)
      )`
  return `select t.inbound_id,t.received,(${media}) as media from recruitment.turns t
    where t.applicant_id=$1 and t.channel=$2 and not t.restricted order by t.received desc limit 100`
}

// The second cached read may be newer than the authorization snapshot.
// Only show links from an identical ordered file list on both reads.
function messengerFiles(media:unknown,files:{type:string,url:string|null}[]) {
  const approved=normaliseAttachments(media)
  if (approved.length!==files.length || files.some((f,i)=>f.type!==approved[i].type || f.url!==approved[i].url)) return []
  return files.flatMap(a=>{
    const source=nativeUrl(a.url)
    return source && typeof a.type==='string' ? [{type:fileType(a.type),source}] : []
  })
}

type FileSource={type:string,source:string}
export type ScopedFile=FileSource & {channel:'whatsapp'|'messenger',ref:string,index:number}

// Both routes repeat the same human-admin and application checks. Neither a
// digest nor a previous successful transcript request confers file access.
export async function readHistory(request:Request,file=false) {
  if (await phoneContext()) fail(403)
  const auth=await createClient()
  const {data:{user},error}=await auth.auth.getUser()
  if (error || !user || user.app_metadata?.support_view) fail(401)
  const params=new URL(request.url).searchParams, id=params.get('id')
  const ref=params.get('ref'), index=params.get('index')
  if (!id || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id) || [...params].length!==(file?3:1) ||
      (file && (!ref || !/^[a-f0-9]{64}$/.test(ref) || index===null || !/^(?:0|[1-9]\d{0,3})$/.test(index)))) fail(400)
  const {channel,contact,business,turns}=await transaction(async db=>{
    const actor=await actorFor(db,user.id)
    if (actor.role!=='admin' || !canReviewMessenger({role:actor.role,approved:true},user.email)) fail(403)
    const a=await byId(db,id)
    const business=Object.values(AUTOPILOT_BUSINESSES).find(b=>b.code===a.business)
    if (!business || !a.contact || !/^\d{5,30}$/.test(a.contact) ||
        (a.channel!=='whatsapp' && a.channel!=='messenger')) fail(403)
    const owner=a.channel==='whatsapp'?business.phoneNumberId:business.pageId
    const result=await db.query<TurnSource>(turnsSql(a.channel),[id,a.channel,owner,a.contact])
    return {channel:a.channel,contact:a.contact,business,turns:new Map(result.rows.map(t=>[t.inbound_id,t]))}
  },true)

  const native=channel==='whatsapp'
    ? (await listMessages(contact,business.phoneNumberId,100)).messages
      .filter(m=>m.waId===contact && m.phoneNumberId===business.phoneNumberId)
      .map(m=>{
        const media=m.direction==='in' && ['image','audio','video','document','sticker'].includes(m.type) &&
          m.mediaId && /^\d{1,30}$/.test(m.mediaId) && m.mediaId===turns.get(m.id)?.media
        const kind=m.type==='edit'?'Edited message':m.type==='reaction'?'Reaction':
          m.type==='revoke'?'Removed message':m.type==='external'?'Delivery status':m.type
        const text=m.type==='edit'?m.editedBody:m.type==='reaction'?m.reactionEmoji||'Reaction removed':
          m.type==='revoke'?'':m.body
        return {id:m.id,direction:m.direction,at:m.createdAt,text:text??'',kind,status:m.status??null,
          files:media?[{type:fileType(m.mediaMime||m.type),source:m.mediaId!}]:[]}
      })
    : (await listCachedMessages(business.pageId,contact)).slice(-100).map(m=>({
        id:m.id,direction:m.fromPage?'out':'in',at:m.createdTime,text:m.text,
        kind:m.attachments.length?'Attachment':
          m.fromPage && m.text==='Lead information detected and captured'?'System notice':'text',status:null,
        files:m.fromPage ? [] : messengerFiles(turns.get(m.id)?.media,m.attachments),
      }))

  let linked=false
  const files:ScopedFile[]=[]
  const owner=channel==='whatsapp'?business.phoneNumberId:business.pageId
  const messages=native.flatMap(({id:mid,files:media,...m})=>{
    const received=turns.get(mid)?.received
    if (m.direction==='in') linked=!!received && +received===Date.parse(m.at)
    if (!linked || (m.direction!=='in' && m.direction!=='out')) return []
    const key=media.length && received ? attachmentRef(id,channel,mid,received) : null
    const attachments=media.map(({type,source},i)=>{
      // Bind each link to both the underlying file and its position. An
      // updated Messenger attachment list invalidates displaced links.
      const digest=createHash('sha256').update(JSON.stringify([key,business.code,owner,contact,i,type,source])).digest('hex')
      files.push({channel,type,source,ref:digest,index:i})
      return {type,url:'/api/recruitment/attachment?id='+id+'&ref='+digest+'&index='+i}
    })
    return [{...m,attachments,...(key?{attachmentRef:key}:{})}]
  })
  return {messages,selected:file?files.find(f=>f.ref===ref && f.index===Number(index)):undefined}
}
