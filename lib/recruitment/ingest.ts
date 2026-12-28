import 'server-only'
import type { Client } from 'pg'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import { audit, control, slots, type RecordRow } from './store'
import { acceptedWindow } from './invitations'
import { verifiedAdTextSql } from './ad-text'
import { maxWait, pendingReplies, PRIVATE_REVIEW, WAITING } from './pending'
import { staffEnquiry } from './fresh-enquiry'
import { isStaffForm } from './staff-form'
import { isDirectRiderPayQuestion, isRiderPayPair } from './role-questions'
import { intakeFacts, isIntakePrompt, isPositiveLicenceAnswer } from './intake'
import type { Slot } from './contract'
import { classifyRecruitment, isRecruitmentAdName } from './routing'
import { correctionScope, salesCorrections, verifiedCorrection } from './work-correction'
import { verifiedOpening } from './verified-opening'
import { explicitRiderEnquiry, jobInterestClue, newRoutingTurn } from './rider-intent'
import { liveCandidate, stageOpening, queueHeldOpenings } from './live-opening'
import { topicCandidate } from './topic-candidate'

const businesses = Object.values(AUTOPILOT_BUSINESSES)
export const ownerOf = (a: Pick<RecordRow,'business'|'channel'>) => {
  const business = businesses.find(x=>x.code===a.business)!
  return a.channel==='messenger'?business.pageId:business.phoneNumberId
}

// Keep the normal webhook acknowledgement and inbox writes independent. Only inspect
// the two configured businesses, from installation forward. Never import CSVs or receipts.
const incoming = `
with incoming as (
  select 'messenger' as channel,m.page_id as owner,m.psid as contact,m.mid as id,m.body,m.created_at,
    c.customer_name as name,coalesce(m.raw#>>'{referral,ad_id}',m.raw#>>'{message,referral,ad_id}',r.ad_id) as ad,
    case when coalesce(m.raw#>>'{referral,ad_id}',m.raw#>>'{message,referral,ad_id}',r.ad_id)=r.ad_id
      then r.ad_name end as ad_name,coalesce(m.raw#>>'{message,mid}'=m.mid and m.raw#>>'{sender,id}'=m.psid
      and m.raw#>>'{message,text}'=m.body and m.raw#>'{message,attachments}' is null,false) as plain,
    prev.body as previous,prev.direction as prev_direction,prev.mid as previous_id,false as quoted,false as filename,
    coalesce(m.raw#>>'{referral,ad_id}',m.raw#>>'{message,referral,ad_id}') as direct_ad
  from public.messenger_conversations c join public.messenger_messages m using(page_id,psid)
  left join lateral (select k.ad_id,k.ad_name from public.inbox_ad_clicks k where k.channel='messenger'
    and k.page_id=m.page_id and k.customer_id=m.psid
    and k.clicked_at between m.created_at-interval '10 minutes' and m.created_at+interval '1 minute'
    order by k.clicked_at desc limit 1) r on true
  left join lateral (select body,direction,mid from public.messenger_messages p where p.page_id=m.page_id and p.psid=m.psid
    and p.created_at between m.created_at-interval '7 days' and m.created_at and (p.created_at,p.mid)<(m.created_at,m.mid)
    order by p.created_at desc,p.mid desc limit 1) prev on true
  where c.last_message_at >= $1 and m.page_id=any($3::text[]) and m.direction='in'
    and m.created_at between $1 and $2 and coalesce(m.raw->>'imported','false')<>'true'
  union all
  select 'whatsapp',m.phone_number_id,m.wa_id,m.id,m.body,m.created_at,c.profile_name,m.ad_id,m.ad_headline,
    coalesce((m.type='text' or (${verifiedAdTextSql})) and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id and m.raw#>>'{text,body}'=m.body
      and m.raw->'context' is null and coalesce(m.raw#>>'{_inbox,contentSource}','')='webhook',false),
    prev.body,prev.direction,prev.id,m.raw->'context' is not null,
    m.type='document' and m.raw#>>'{document,filename}'=m.body and m.raw#>'{document,caption}' is null,m.ad_id
  from public.whatsapp_conversations c join public.whatsapp_messages m using(phone_number_id,wa_id)
  left join lateral (select body,direction,id from public.whatsapp_messages p where p.phone_number_id=m.phone_number_id
    and p.wa_id=m.wa_id and p.created_at between m.created_at-interval '7 days' and m.created_at
    and (p.created_at,p.id)<(m.created_at,m.id) and p.type<>'external' order by p.created_at desc,p.id desc limit 1) prev on true
  where c.last_message_at >= $1 and m.phone_number_id=any($4::text[]) and m.direction='in' and m.type<>'external'
    and m.created_at between $1 and $2 and coalesce(m.raw->>'imported','false')<>'true'
)
select i.*,exists(select from recruitment.turns t where t.channel=i.channel
  and (t.inbound_id=i.previous_id or t.outbound_id=i.previous_id)) as previous_job
from incoming i where not exists(select from recruitment.turns t where t.channel=i.channel and t.inbound_id=i.id)
order by i.created_at,i.id`

// Only allow two complementary, short answers to the same paired intake
// prompt. An invitation, a correction or a new question cannot use this path.
function splitIntake(prompt:string, first:string, second:string) {
  if (!isIntakePrompt(prompt) || prompt.split('?').length!==3 ||
      [first,second].some(s=>!s || s.length>80 || !/^[\p{L} '-]+[.!]?$/u.test(s) ||
        classifyRecruitment({text:s,recentJob:true})!=='job')) return false
  const parts=[first,second].map(s=>s.toLowerCase().replace(/[.!]$/,'').trim())
  const facts=intakeFacts([{role:'team',text:prompt},{role:'applicant',text:first},{role:'applicant',text:second}])
  if (/driving licen[cs]e\?/i.test(prompt) && /full-time or part-time work\?/i.test(prompt)) {
    return facts.licence==='valid' && !!facts.availability &&
      parts.some(s=>isPositiveLicenceAnswer(s) || /^(?:yes )?(?:i (?:do )?have(?: a (?:valid )?(?:driving )?licen[cs]e)?|valid (?:driving )?licen[cs]e)$/.test(s)) &&
      parts.some(s=>/^(?:i am looking for )?(?:part|full)[ -]?time(?: work| job)?$/.test(s))
  }
  return /own vehicle\?/i.test(prompt) && /which town or village do you live in\?/i.test(prompt) &&
    facts.vehicle==='own' && !!facts.home &&
    parts.some(s=>/^(?:yes )?(?:i (?:have|own) (?:a |my )?)?(?:own )?(?:car|van|vehicle|bike|motorcycle|scooter)$/.test(s)) &&
    parts.some(s=>s.replace(/^(?:i live (?:at|in)|i am from) /,'')===facts.home!.toLowerCase())
}

// A WhatsApp swipe-reply can answer the last intake question or explicitly
// accept the invitation immediately preceding it on this exact thread.
// Compare the entire webhook content so forwarded, attachment and referral
// payloads cannot qualify. Reservation rechecks the exchange and diary.
const quotedRecruitmentReply = `
select 1 from public.whatsapp_messages m
join public.whatsapp_conversations c using(phone_number_id,wa_id)
join public.whatsapp_messages sent on sent.phone_number_id=m.phone_number_id and sent.wa_id=m.wa_id
join recruitment.turns t on t.channel='whatsapp' and t.outbound_id=sent.id and t.applicant_id=$6
left join public.whatsapp_messages n on n.phone_number_id=m.phone_number_id and n.wa_id=m.wa_id and n.id=$7
where m.phone_number_id=$1 and m.wa_id=$2 and m.id=$3 and m.direction='in' and m.type='text'
  and sent.id=$4 and sent.direction='out' and sent.type='text' and sent.status in ('sent','delivered','read')
  and sent.created_at<m.created_at and sent.body=$5 and t.reply=sent.body and t.status='sent'
  and not t.resolved and not t.restricted and t.reason is null
  and m.raw#>>'{_inbox,contentSource}'='webhook' and m.ad_id is null and m.media_id is null
  and regexp_replace(c.display_phone,'[^0-9]','','g') ~ '^[0-9]{5,15}$'
  and (not (m.raw ? 'from_user_id') or jsonb_typeof(m.raw->'from_user_id')='string')
  and (m.raw-'_inbox'-'from_user_id')=jsonb_build_object('type','text','id',m.id,'from',m.wa_id,
    'timestamp',extract(epoch from m.created_at)::bigint::text,'text',jsonb_build_object('body',m.body),
    'context',jsonb_build_object('from',regexp_replace(c.display_phone,'[^0-9]','','g'),'id',sent.id))
  and ($7::text is null or (m.body=$10 and m.created_at=$11::timestamptz and m.ad_headline is null
    and n.id is not null and n.direction='in' and n.created_at>m.created_at
    and n.created_at<=m.created_at+interval '60 seconds' and n.created_at=$9::timestamptz
    and n.type='text' and n.body=$8 and n.media_id is null and n.ad_id is null and n.ad_headline is null
    and n.raw#>>'{_inbox,contentSource}'='webhook'
    and (not (n.raw ? 'from_user_id') or jsonb_typeof(n.raw->'from_user_id')='string')
    and (n.raw-'_inbox'-'from_user_id')=jsonb_build_object('type','text','id',n.id,'from',n.wa_id,
      'timestamp',extract(epoch from n.created_at)::bigint::text,'text',jsonb_build_object('body',n.body))))
  and not exists(select from public.whatsapp_messages x where x.phone_number_id=m.phone_number_id
    and x.wa_id=m.wa_id and x.created_at>=sent.created_at and x.id not in (m.id,sent.id) and x.id is distinct from n.id)`

export type RiderPayTarget = {owner:string,contact:string,id:string,body:string,created_at:Date}

// "Colis" and "price" normally belong to Sales. Prove a single, intact
// recruitment exchange before claiming either exact exception. The same
// evidence must still exist at reservation and in the Lead Desk snapshot.
export async function verifiedRiderPayQuestions(db:Pick<Client,'query'>,targets:RiderPayTarget[],phase:'ingest'|'reserve'|'display') {
  const verified=new Set<string>()
  const candidates=targets.flatMap(({owner,contact,id,body,created_at})=>{
    const business=businesses.find(b=>b.phoneNumberId===owner)?.code
    return business && isDirectRiderPayQuestion(body) && classifyRecruitment({text:body,recentJob:true})==='other'
      ? [{owner,contact,id,body,created_at,business}] : []
  })
  if (!candidates.length) return verified
  const result=await db.query<{id:string,body:string,first_body:string,prompt:string,quoted:boolean,form:string|null}>(`
    select m.id,m.body,f.body as first_body,p.body as prompt,m.raw ? 'context' as quoted,q.body as form
    from jsonb_to_recordset($1::jsonb) r(owner text,contact text,id text,body text,created_at timestamptz,business text)
    join recruitment.control c on c.singleton
    join recruitment.applicants a on a.channel='whatsapp' and a.business=r.business and a.contact=r.contact
    join public.whatsapp_conversations w on w.phone_number_id=r.owner and w.wa_id=r.contact
    join public.whatsapp_messages m on m.phone_number_id=r.owner and m.wa_id=r.contact and m.id=r.id
      and m.created_at=r.created_at and m.body=r.body
    join lateral (select * from public.whatsapp_messages x where x.phone_number_id=r.owner and x.wa_id=r.contact
      and x.created_at<m.created_at order by x.created_at desc limit 1) f on true
    join lateral (select * from public.whatsapp_messages x where x.phone_number_id=r.owner and x.wa_id=r.contact
      and x.created_at<f.created_at order by x.created_at desc limit 1) p on true
    join recruitment.turns t on t.applicant_id=a.id and t.channel='whatsapp' and t.outbound_id=p.id and t.reply=p.body
    join recruitment.turns first_turn on first_turn.applicant_id=a.id and first_turn.channel='whatsapp'
      and first_turn.inbound_id=f.id and first_turn.received=f.created_at and first_turn.body=f.body
    left join recruitment.turns last_turn on last_turn.channel='whatsapp' and last_turn.inbound_id=m.id
    left join public.whatsapp_messages sent on sent.phone_number_id=r.owner and sent.wa_id=r.contact
      and sent.id=last_turn.outbound_id
    left join public.whatsapp_messages q on q.phone_number_id=r.owner and q.wa_id=r.contact
      and q.id=m.raw#>>'{context,id}' and q.direction='out' and q.type='text'
      and q.status in ('sent','delivered','read') and q.created_at<p.created_at
      and q.created_at>m.created_at-interval '7 days' and coalesce(q.raw->>'imported','false')<>'true'
    where a.stage='new' and a.owner_id is null and a.slot_id is null and a.details=''
      and c.settings->>'mode'='automatic' and c.settings->>'intake'='open' and c.settings->>'faq'='true'
      and f.created_at>greatest(c.mode_since,c.installed_at) and m.created_at<=now()
      and m.created_at-f.created_at<=interval '60 seconds' and m.created_at-p.created_at<interval '7 days'
      and (m.created_at>=now()-interval '10 minutes' or ($2='display' and sent.id is not null)
        or ($2='reserve' and last_turn.reason=$3 and m.created_at>=now()-$4::int*interval '1 millisecond'))
      and p.direction='out' and p.type='text' and p.status in ('sent','delivered','read')
      and coalesce(p.raw->>'imported','false')<>'true'
      and t.status='sent' and t.sent_at>t.received and t.sent_at<f.created_at and p.created_at>t.received
      and not t.resolved and not t.restricted and t.reason is null
      and first_turn.status is null and first_turn.claimed is null and first_turn.sent_at is null
      and first_turn.outbound_id is null and first_turn.reply is null and not first_turn.resolved
      and not first_turn.restricted and first_turn.reason is null
      and (($2='ingest' and last_turn.inbound_id is null) or ($2<>'ingest' and last_turn.applicant_id=a.id
        and last_turn.received=m.created_at and last_turn.body=m.body and not last_turn.resolved
        and not last_turn.restricted and
        ((last_turn.status is null and last_turn.claimed is null and last_turn.sent_at is null
          and last_turn.outbound_id is null and ((last_turn.reply is null and last_turn.reason is null) or
            ($2='reserve' and last_turn.reason=$3 and (last_turn.reply is null or length(trim(last_turn.reply))>0)))) or
         ($2='display' and last_turn.reason is null and last_turn.status='sent' and last_turn.sent_at>m.created_at
          and sent.direction='out' and sent.type='text' and sent.status in ('sent','delivered','read')
          and sent.created_at>m.created_at and sent.body=last_turn.reply and coalesce(sent.raw->>'imported','false')<>'true'))))
      and not exists(select from recruitment.turns x where x.applicant_id=a.id and
        (x.restricted or (not x.resolved and ((x.reason is not null and x.inbound_id<>m.id) or x.status in ('sending','unknown','failed')
          or (x.claimed is not null and x.status is null))) or (x.received>=f.created_at and x.inbound_id not in (f.id,m.id))))
      and not exists(select from public.whatsapp_messages x where x.phone_number_id=r.owner and x.wa_id=r.contact
        and x.created_at>=p.created_at and x.id not in (p.id,f.id,m.id) and x.id is distinct from sent.id)
      and not exists(select from public.whatsapp_messages x where x.phone_number_id=r.owner and x.wa_id=r.contact
        and x.id in (f.id,m.id) and (x.direction='in' and x.type='text' and x.ad_id is null and x.ad_headline is null
          and x.media_id is null and coalesce(to_jsonb(x)->>'error','')='' and coalesce(x.status,'')<>'failed' and x.raw#>>'{_inbox,contentSource}'='webhook'
          and coalesce(x.raw#>>'{_inbox,provisionalTimestamp}','false')='false'
          and coalesce(x.raw#>>'{_inbox,receiptOnly}','false')='false'
          and (not (x.raw ? 'from_user_id') or jsonb_typeof(x.raw->'from_user_id')='string')
          and (x.raw-'_inbox'-'from_user_id')=jsonb_build_object('type','text','id',x.id,'from',x.wa_id,
             'timestamp',extract(epoch from x.created_at)::bigint::text,'text',jsonb_build_object('body',x.body))
            || case when x.id=m.id and q.id is not null and regexp_replace(w.display_phone,'[^0-9]','','g')~'^[0-9]{5,15}$'
             then jsonb_build_object('context',jsonb_build_object('from',regexp_replace(w.display_phone,'[^0-9]','','g'),'id',q.id))
             else '{}'::jsonb end) is not true)
  `,[JSON.stringify(candidates),phase,WAITING,maxWait])
  for (const row of result.rows) {
    if (isRiderPayPair(row.first_body,row.body,row.prompt) &&
        (!row.quoted || (row.prompt.endsWith('Which days and hours would work for you?') && isStaffForm(row.form??''))))
      verified.add(row.id)
  }
  return verified
}

type DirectOpening = {channel:string,owner:string,contact:string,id:string,body:string,created_at:Date,
  plain:boolean,quoted:boolean,ad:string|null,ad_name:string|null,previous_id:string|null}

// A second opinion is only useful for a plausible application missed by
// the normal rules. Do not export arbitrary customer chats or run a model
// while holding the Recruitment lock. Bind its verdict to this exact turn.
async function directOpening(db:Client,m:DirectOpening,c:Awaited<ReturnType<typeof control>>) {
  if (c.settings.mode!=='automatic' || !c.settings.collect || c.settings.intake!=='open' ||
      !m.plain || m.quoted || m.previous_id || m.ad || m.ad_name || !topicCandidate(m.body) ||
      m.created_at<=c.mode_since || +m.created_at<=+c.last_scan || Date.now()-+m.created_at>600000) return null
  const matches=await db.query(m.channel==='messenger'
    ? `select m.mid=$3 and m.direction='in'
      and coalesce(m.raw->>'imported','false')<>'true' and m.raw->'referral' is null
      and m.raw->'message'=jsonb_build_object('mid',m.mid,'text',m.body)
      and (m.raw#>>'{recipient,id}' is null or m.raw#>>'{recipient,id}'=m.page_id) as ok
      from public.messenger_messages m where m.page_id=$1 and m.psid=$2 and m.created_at>=$4 limit 2`
    : `select id=$3 and direction='in' and type='text' and raw->>'type'='text' and ad_id is null
        and not (raw ?| array['referral','audio','image','video','document','contacts','location','sticker','revoke','edit','errors','unsupported']) as ok
      from public.whatsapp_messages where phone_number_id=$1 and wa_id=$2 and created_at>=$4 limit 2`,
    [m.owner,m.contact,m.id,m.created_at])
  if (matches.rows.length!==1 || !matches.rows[0].ok) return null
  return JSON.stringify([m.channel,m.owner,m.contact,m.id,m.body,m.created_at])
}

export async function topicOpenings(db:Client) {
  const c=await control(db)
  const topics:{id:string,pending:string[]}[]=[]
  if (c.settings.mode!=='automatic'||c.settings.intake!=='open'||!c.settings.collect) return topics
  const now=new Date(),from=new Date(Math.max(+c.last_scan,+c.mode_since,+c.installed_at,+now-600000))
  const rows=await db.query<DirectOpening>(incoming,[from,now,businesses.map(b=>b.pageId),businesses.map(b=>b.phoneNumberId)])
  for (const m of rows.rows) {
    const id=await directOpening(db,m,c)
    if (id) topics.push({id,pending:[m.body]})
    if (topics.length===36) break
  }
  return topics
}

export async function ingest(db:Client,topics?:ReadonlySet<string>) {
  const fresh=await collect(db,undefined,topics)
  // A burst of new enquiries must not consume the entire minute's work
  // before earlier deferred replies get a chance. Keep the newest turn per person.
  const updated=new Set(fresh.map(entry=>entry.id))
  const queued=(await pendingReplies(db)).filter(entry=>!updated.has(entry.id))
  const work:typeof fresh=[]
  for (let i=0;i<Math.max(queued.length,fresh.length);i++) {
    if (queued[i]) work.push(queued[i])
    if (fresh[i]) work.push(fresh[i])
  }
  return work
}

// Import only explicitly reviewed inbound IDs, never enqueue historical
// contacts or move the live scanner's cursor while repairing history.
export async function recordMissing(db: Client, since: Date, ids: ReadonlySet<string>) {
  await collect(db, {since,ids})
}

async function collect(db:Client,history?:{since:Date,ids:ReadonlySet<string>},topics?:ReadonlySet<string>):Promise<{id:string,inbound:string}[]> {
  const c=await control(db,true)
  const now = (await db.query('select now() as at')).rows[0].at as Date
  const from = history ? new Date(Math.max(c.installed_at.getTime(),history.since.getTime(),now.getTime()-2*86400000))
    : new Date(Math.max(c.installed_at.getTime(),c.last_scan.getTime()-600000,now.getTime()-86400000))
  const rows=(await db.query(incoming,[from,now,businesses.map(b=>b.pageId),businesses.map(b=>b.phoneNumberId)])).rows
  const corrections=history ? [] : await salesCorrections(db,c)
  const fromSales=new Set(corrections.map(m=>m.owner+':'+m.contact+':'+m.id))
  const seen=new Set<string>()
  const latest=new Map<string,string>()
  let diary:Slot[]|undefined
  for (const m of rows) {
    if (history && !history.ids.has(m.channel+':'+m.id)) continue
    if (m.channel==='whatsapp' && fromSales.has(m.owner+':'+m.contact+':'+m.id)) continue
    const business=businesses.find(b=>(m.channel==='messenger'?b.pageId:b.phoneNumberId)===m.owner)
    if (!business || !/^\d{5,30}$/.test(m.contact)) continue
    const jobAd= (!!m.ad && c.settings.adIds.includes(m.ad)) || isRecruitmentAdName(m.ad_name)
    const prev=classifyRecruitment({text:m.previous??'',recentJob:false})
    const form=m.prev_direction==='out' && isStaffForm(m.previous??'')
    const recentJob=(!m.direct_ad || jobAd) && (form || m.previous_job || seen.has(m.channel+':'+m.previous_id) || prev!=='other')
    const recentSales=!form && (prev==='mixed' || /\b(?:order|commande|delivery date|price|buy|product|refund|rs\.?\s*\d+)\b/i.test(m.previous??'') && prev!=='job' && !m.previous_job)
    // A filename is metadata, even if it contains words such as "order".
    // Keep the original row for verification. Typed captions retain the usual routing.
    const kind=classifyRecruitment({text:m.filename?'':m.body??'',jobAd,recentJob,recentSales})
    const payQuestion=!m.filename && !history && kind==='other' && m.channel==='whatsapp' && recentJob && !recentSales &&
      !m.ad && !m.ad_name && m.prev_direction==='in' && isDirectRiderPayQuestion(m.body??'') &&
      (await verifiedRiderPayQuestions(db,[m],'ingest')).has(m.id)
    const afterReceipt=kind==='other' && !history && !recentSales && m.channel==='whatsapp' &&
      !m.filename && m.plain && !m.quoted && !m.ad && !m.ad_name && m.prev_direction==='out' &&
      m.previous==='Will get back to you' && m.created_at>c.mode_since && await staffEnquiry(db,m)
    // A complete correction can override a stale product greeting. A short
    // vehicle or licence clue needs a genuinely context-free opening. Never
    // use it to convert a customer's conversation into an application.
    const fresh=!history && kind==='other' && m.plain && !m.filename && !m.quoted &&
      newRoutingTurn(m.created_at) && m.created_at>c.mode_since && now.getTime()-m.created_at.getTime()<=600000 &&
      c.settings.intake==='open' && c.settings.collect && c.settings.mode==='automatic'
    const isolated=fresh && !m.previous_id && !m.ad && !m.ad_name
    if (isolated && !recentJob && !recentSales && c.settings.faq && liveCandidate(m.body)) {
      const name=m.name?.trim().slice(0,100)||'Applicant · '+m.contact.slice(-4)
      const id=await correctionScope(db,null,()=>stageOpening(db,m,business.code,name))
      if (id) {
        latest.set(id,m.id)
        await audit(db,null,name+' · New recruitment enquiry for clarification',id)
      }
      continue
    }
    const opening=isolated && jobInterestClue(m.body)
    const correction=fresh && explicitRiderEnquiry(m.body) && (!m.previous_id || m.prev_direction==='out' &&
      !/\b(?:cancel\w*|refund\w*|order|commande|complaint|delivery date|confirm\w*|ak[ -]?\d{5,})\b/i.test(m.previous??''))
    if (kind==='other' && !payQuestion && !afterReceipt && !((opening || correction) && await verifiedOpening(db,m))) {
      if (m.filename || !topics?.size || history || recentSales || recentJob || !topics.has(await directOpening(db,m,c)??'')) continue
    }
    // A mixed request stays with staff even if the next bubble looks routine.
    const mixed=kind==='mixed'
    const name=m.name?.trim().slice(0,100)||'Applicant · '+m.contact.slice(-4)
    const a=(await db.query(`insert into recruitment.applicants(channel,business,contact,name,stage)
      values($1,$2,$3,$4,$5) on conflict(business,channel,contact) do update set updated_at=now()
      returning id,stage`,[m.channel,business.code,m.contact,name,c.settings.intake==='waitlist'?'waitlist':'new'])).rows[0]
    let verifiedQuote=payQuestion && m.quoted
    if (!mixed && m.channel==='whatsapp' && m.quoted && m.previous_job && m.prev_direction==='out' && a.stage==='new') {
      diary ??= await slots(db)
      if (acceptedWindow(m.body??'',m.previous,diary,c.settings.location) || isIntakePrompt(m.previous??'')) {
        // Never relax the invitation check or include a message outside this live scan.
        const next=!history && !m.ad && !m.ad_name && m.created_at>c.mode_since &&
          now.getTime()-m.created_at.getTime()<=600_000 && isIntakePrompt(m.previous)
          ? rows.find(n=>n.channel==='whatsapp' && n.owner===m.owner && n.contact===m.contact &&
            n.previous_id===m.id && n.plain && !n.ad && !n.ad_name && splitIntake(m.previous,m.body,n.body))
          : null
        const proof=await db.query(quotedRecruitmentReply,[m.owner,m.contact,m.id,m.previous_id,m.previous,a.id,
          next?.id??null,next?.body??null,next?.created_at??null,m.body,m.created_at])
        verifiedQuote=proof.rows.length===1
      }
    }
    const reason=mixed?'Mixed enquiry. Coordinate with Lead Desk before replying.':!m.plain && !verifiedQuote?'Check the original message and any attachments.':null
    await db.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,restricted,reason)
      values($1,$2,$3,$4,$5,$6,$7)`,[m.channel,m.id,a.id,m.created_at,mixed?'[Recruitment and customer enquiry]':m.body?.slice(0,4000)||'[Attachment]',mixed,reason])
    seen.add(m.channel+':'+m.id)
    latest.set(a.id,m.id)
    await audit(db,null,name+' · '+(mixed?'Mixed enquiry for review':'New '+m.channel+' enquiry'),a.id)
  }
  if (history) return []
  // The held Sales action is evidence, never a draft to release. Stage a
  // single private check without changing an existing application or order.
  if (corrections.length) await correctionScope(db,undefined,async()=>{
    for (const m of corrections) {
      const original=await verifiedCorrection(db,m)
      if (!original) continue
      const name=original.name?.trim().slice(0,100)||'Applicant · '+m.contact.slice(-4)
      const row=(await db.query(`insert into recruitment.applicants(channel,business,contact,name)
        values('whatsapp',$1,$2,$3) on conflict do nothing returning id`,[m.business,m.contact,name])).rows[0]
      if (!row) continue
      await db.query(`insert into recruitment.turns(channel,inbound_id,applicant_id,received,body,reason)
        values('whatsapp',$1,$2,$3,$4,$5)`,[m.id,row.id,m.created_at,m.body,PRIVATE_REVIEW])
      await audit(db,null,name+' · Work enquiry from Sales queued for verification',row.id)
    }
  })
  // A separate admin opt-in only rechecks held rows. It cannot import old
  // contacts, change the scan cursor or bypass the normal sending queue.
  if (c.settings.mode==='automatic' && c.settings.intake==='open' && c.settings.collect && c.settings.faq) {
    const queued=await correctionScope(db,0,()=>queueHeldOpenings(db))
    if (queued) await audit(db,null,`Approved wording · ${queued} existing enquiries queued for verification`)
  }
  const failures=await db.query(`update recruitment.turns t set status='failed',resolved=false,
    reason='WhatsApp reported a failed send. Check the original conversation before following up.'
    from recruitment.applicants a,public.whatsapp_messages w where t.applicant_id=a.id and t.channel='whatsapp'
    and t.status='sent' and t.outbound_id=w.id and w.wa_id=a.contact and w.direction='out' and w.status='failed'
    and w.phone_number_id=case when a.business='MBM' then $1 else $2 end returning t.applicant_id`,
    [AUTOPILOT_BUSINESSES.made_by_moris.phoneNumberId,AUTOPILOT_BUSINESSES.destockage.phoneNumberId])
  for (const failure of failures.rows) await audit(db,null,'WhatsApp delivery failed',failure.applicant_id)
  await db.query('update recruitment.control set last_scan=$1 where singleton',[now])
  return c.settings.mode==='automatic'?[...latest].map(([id,inbound])=>({id,inbound})):[]
}
