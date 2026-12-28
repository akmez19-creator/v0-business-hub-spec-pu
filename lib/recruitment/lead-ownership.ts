import 'server-only'
import { possiblePurchase } from './customer-request'
import type { Client } from 'pg'
import { isAfterSalesMessage } from '@/lib/inbox/after-sales'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import { hasCancellationClaim, isCancellationRequest } from '@/lib/inbox/cancellation-review'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { classifyRecruitment, isDirectRiderApplication, isRecruitmentApplyPrompt, recruitmentGreetingLanguage } from './routing'
import { verifiedAdTextSql } from './ad-text'
import { jobReceiptOpeningSql } from './job-source-check'
import { INTAKE_RECEIPTS } from './application'
import { intakeRegionAnswer, workRegionLanguage } from './work-regions'
import { isStaffForm, staffFormFacts } from './staff-form'
import { endsRecruitmentExchange, isRecruitmentThanks } from './closing'
import { reviewAfterReply } from './follow-up-replies'
import { channelHistory, isFollowUpTurn, type ReplyEvidence } from './channel-history'
import { explicitRiderEnquiry, jobInterestClue } from './rider-intent'
import { verifiedClosing } from './verified-closings'
import type { Turn } from './store'
import { verifiedRiderPayQuestions } from './ingest'
import { isDirectRiderPayQuestion, isRiderPayPair } from './role-questions'
import { isIntakePrompt } from './intake'
import { protectedInput } from './protected-input'
import { zoneForLocality } from '../ads-region-zones'

type Channel = 'messenger' | 'whatsapp'
type Summary = { lastFromCustomer?: boolean; productId?:string|null; product?:string|null;
  orderOnFileAt?:string|null; latestAdAt?:string|null; latestAdId?:string|null; lastOutboundText?:string|null } & (
  { pageId: string; customer: { id: string } | null; updatedTime: string; snippet: string; snapshotMid?: string } |
  { phoneNumberId: string; waId: string; lastMessageAt: string | null; lastSnippet: string | null }
)
type Event = {
  display_app?: string; receipt_opening?:boolean; taken_over?:boolean; application_file?:boolean
  receipt_ok?: boolean; pending_delivery?: boolean; masked_pay_candidate?: boolean
  source?: string; reviewable?: boolean; review_target?: string; edit_text?: string; blocked?: boolean
  kind: string; application_event: boolean
  idx: number; app: string | null; id: string; direction: 'in' | 'out'; body: string | null; created_at: Date
  provider_confirmed: boolean; plain: boolean; fresh: boolean; original: boolean; registered_ad: boolean; other_ad: boolean
  claimed: boolean | null; outbound_id: string | null; sent_reply: string | null
  closing_candidate: boolean; resolved: boolean | null; sent_at: Date | null; reason: string | null
}

const businesses = Object.values(AUTOPILOT_BUSINESSES)
const depth = 20

// Only examine applicants, possible job openings and very recent messages
// already in the authorized list. One bounded history per matching thread.
const scanWindow = `greatest(c.installed_at, now()-interval '2 minutes')`
// The message sources follow the same rules as the channel summary writers.
function ownershipQuery(channel: Channel) {
  const messages = channel === 'whatsapp' ? `
    select id, direction, body, created_at, ad_id, m.type as kind,
      (${jobReceiptOpeningSql}) as receipt_opening,
      (m.type='document' and m.raw->>'type'='document' and m.raw->>'id'=m.id and m.raw->>'from'=m.wa_id
        and m.raw#>>'{_inbox,contentSource}'='webhook' and m.raw#>>'{document,filename}'=m.body
        and m.body ~* '^delivery driver applicant profile [^/]{1,160}[.]pdf$'
        and m.raw#>'{document,caption}' is null and m.raw->'context' is null
        and coalesce(m.raw->>'imported','false')='false') as application_file,
      (status in ('delivered','read') and raw#>'{_inbox,receipts,failed}' is null) as receipt_ok,
      (raw->>'id'=id and raw->>'from'=wa_id and raw#>>'{_inbox,contentSource}'='webhook'
        and coalesce(raw#>>'{_inbox,receiptOnly}','false')='false'
        and coalesce(raw#>>'{_inbox,provisionalTimestamp}','false')='false'
        and coalesce(raw->>'imported','false')='false' and to_jsonb(m)->>'media_id' is null
        and not (raw ?| array['audio','image','video','document','contacts','location','sticker','interactive','button','forwarded','is_edited'])
        and raw#>'{context,forwarded}' is null and raw#>'{context,frequently_forwarded}' is null
        and (ad_id is not null or not (raw ? 'referral'))
        and case when m.type='text' then raw->>'type'='text' and raw#>>'{text,body}'=body
          and not (raw ?| array['reaction','edit','revoke','errors','unsupported'])
          and (not (raw ? 'context') or raw#>>'{context,id}' is not null)
        when m.type='unsupported' then raw->>'type'='text'
        else m.type in ('reaction','edit','revoke') and raw->>'type'=m.type and raw->'context' is null
          and ad_id is null and nullif(m.body,'') is null and raw->'text' is null end) as reviewable,
      case m.type when 'reaction' then raw#>>'{reaction,message_id}'
        when 'edit' then raw#>>'{edit,original_message_id}'
        when 'revoke' then coalesce(raw#>>'{revoke,original_message_id}',raw#>>'{revoke,message_id}')
        else raw#>>'{context,id}' end as review_target,
      case when m.type='edit' and raw#>>'{edit,message,type}'='text' then raw#>>'{edit,message,text,body}' end as edit_text,
      (status in ('sent','delivered','read') and coalesce(raw->>'imported','false') <> 'true') as provider_confirmed,
      m.type = 'text' as plain_close,
      (m.type = 'text' or (${verifiedAdTextSql})) as plain,
      (raw->>'type' = 'text' and raw->>'id' = m.id and raw->>'from' = wa_id
        and raw#>>'{text,body}' = body and raw#>>'{_inbox,contentSource}' = 'webhook'
        and raw->'context' is null and coalesce(raw->>'imported','false') <> 'true'
        and coalesce(raw#>>'{_inbox,receiptOnly}','false') = 'false'
        and coalesce(raw#>>'{_inbox,provisionalTimestamp}','false') = 'false'
        and not (raw ?| array['audio','image','video','document','contacts','location','sticker','revoke','reaction','edit','interactive','button'])
        and ((ad_id is null and raw->'referral' is null)
          or (ad_id = raw#>>'{referral,source_id}' and raw#>>'{referral,source_type}' in ('ad','post')))) as original
    from public.whatsapp_messages m where phone_number_id = p.owner_id and wa_id = p.contact
      and type <> 'external' and not (direction = 'out' and coalesce(status,'') = 'failed')
    order by created_at desc, (direction = 'in') desc, id desc` : `
    select mid as id, direction, body, created_at, 'messenger' as kind,
      (raw#>>'{message,mid}'=mid and raw#>>'{sender,id}'=psid and raw#>>'{recipient,id}'=page_id
        and raw#>>'{message,text}'=body and coalesce(raw->>'imported','false')='false'
        and not (raw ?| array['postback','reaction','message_edit','message_reaction'])
        and not ((raw->'message') ?| array['is_deleted','is_echo','edit','is_edited','quick_reply','reaction'])
        and (raw#>'{message,reply_to}' is null or raw#>>'{message,reply_to,mid}' is not null)
        and (raw->'referral' is null or raw#>>'{referral,ad_id}' is not null)
        and (raw#>'{message,referral}' is null or raw#>>'{message,referral,ad_id}' is not null)
        and (raw#>>'{message,referral,ad_id}' is null or raw#>>'{referral,ad_id}' is null or
          raw#>>'{message,referral,ad_id}'=raw#>>'{referral,ad_id}')) as reviewable,
      raw#>>'{message,reply_to,mid}' as review_target,
      (raw#>>'{message,is_echo}' = 'true' and raw#>>'{message,mid}' = mid and raw#>>'{message,text}' = body
        and raw#>>'{sender,id}' = page_id and raw#>>'{recipient,id}' = psid
        and coalesce(raw->>'imported','false') <> 'true') as provider_confirmed,
      coalesce(raw#>>'{referral,ad_id}',raw#>>'{message,referral,ad_id}') as ad_id,
      (raw->'referral' is null and not ((raw->'message') ?| array['referral','is_deleted'])) as plain_close,
      ((attachments is null or attachments in ('null'::jsonb, '[]'::jsonb, '{"data":[]}'::jsonb))
        and coalesce(raw#>'{message,attachments}', 'null'::jsonb) in ('null'::jsonb, '[]'::jsonb, '{"data":[]}'::jsonb)
        and raw#>'{message,is_deleted}' is null) as plain,
      (raw#>>'{message,mid}' = mid and raw#>>'{sender,id}' = psid and raw#>>'{message,text}' = body
        and raw#>'{message,reply_to}' is null
        and (raw#>>'{recipient,id}' is null or raw#>>'{recipient,id}' = page_id)
        and coalesce(raw->>'imported','false') <> 'true'
        and (raw#>>'{message,referral,ad_id}' is null or raw#>>'{referral,ad_id}' is null or
             raw#>>'{message,referral,ad_id}' = raw#>>'{referral,ad_id}')) as original
    from public.messenger_messages where page_id = p.owner_id and psid = p.contact
    order by created_at desc, mid desc`
  return `
    select p.idx, m.id, m.direction, m.body, m.created_at, m.kind, m.plain, m.original, m.provider_confirmed,
      m.ad_id as source, t.status in ('sending','unknown','failed') as pending_delivery, m.reviewable, m.review_target,
      ${channel==='whatsapp' ? 'm.receipt_ok, m.edit_text, m.receipt_opening, m.application_file,' : ''}
      (a.owner_id is not null or a.owner_name is not null) as taken_over,
      (t.restricted and not t.resolved and t.body='[Recruitment and customer enquiry]' and
        t.applicant_id=a.id and t.received=date_trunc('milliseconds',m.created_at)) as masked_pay_candidate,
      (t.inbound_id is not null and (t.restricted or t.resolved or t.applicant_id is distinct from a.id
          or t.received<>date_trunc('milliseconds',m.created_at)
          or t.body<>coalesce(nullif(left(m.body,4000),''),'[Attachment]'))) as blocked,
      case when a.owner_id is null and a.owner_name is null and a.details='' and t.applicant_id=a.id
        and not t.restricted and not t.resolved and t.status is null then a.id end as display_app,
      (t.applicant_id=a.id and not t.restricted and not t.resolved and
        t.received=date_trunc('milliseconds',m.created_at) and
        t.body=coalesce(nullif(left(m.body,4000),''),'[Attachment]')) as application_event,
      case when a.owner_id is null and t.applicant_id = a.id and t.status = 'sent' then a.id end as app,
      (m.original and t.inbound_id is null and m.created_at between ${scanWindow} and now()
        and c.last_scan >= now()-interval '2 minutes') as fresh,
      (m.ad_id is not null and c.settings->'adIds' ? m.ad_id) as registered_ad,
      (m.ad_id is not null and not coalesce(c.settings->'adIds' ? m.ad_id, false)) as other_ad,
      (t.applicant_id = a.id and not t.restricted and t.body = m.body and t.received = date_trunc('milliseconds',m.created_at)) as claimed,
      (m.original and m.plain_close and m.ad_id is null and a.owner_id is null and not t.resolved
        and t.status is null and t.claimed is null
        and t.outbound_id is null and t.sent_at is null and t.reason is null) as closing_candidate,
      t.resolved, t.sent_at, t.reason,
      t.outbound_id, case when t.status = 'sent' then t.reply end as sent_reply
    from jsonb_to_recordset($1::jsonb) p(idx int, business text, owner_id text, contact text, incoming_at timestamptz, inspect_opening boolean)
    left join recruitment.applicants a on a.channel = $2 and a.business = p.business and a.contact = p.contact
    left join recruitment.control c on c.singleton
    cross join lateral (${messages} limit $3) m
    left join recruitment.turns t on t.channel = $2 and m.direction = 'in' and t.inbound_id = m.id
    where a.id is not null or p.inspect_opening or p.incoming_at between ${scanWindow} and now()
    order by p.idx, m.created_at desc, (m.direction = 'in') desc, m.id desc`
}

// Before the minute scan, require the original webhook, an exact direct ad
// greeting or a complete application request. The scanner also has to classify
// it as a job. An old campaign, a job keyword, or a contact alone cannot qualify.
function clearApplication(text: string) {
  if (isDirectRiderApplication(text)) return true
  const request = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\d]+/gu, ' ').trim()
    .replace(/^(?:hello|hi|bonjour|bonsoir|bonzour|bonzur|please) /, '')
    .replace(/ (?:pls|please|thanks|svp|merci|how to apply)$/, '')
  return /^(?:i am |i m )?interested (?:for|in|in becoming|in being) (?:a |your |the )?(?:delivery )?(?:contractor|rider|driver|job)$/.test(request) ||
    /^(?:(?:i )?(?:need to|want to|wanted to|would like to) |can i |how (?:do i|can i|to) )?(?:apply (?:as|for)|be|become|join as|work as|work with you as) (?:an? |your |the )?(?:delivery )?(?:contractor|rider|driver|job)(?: for deliver(?:y|ies))?$/.test(request) ||
    /^(?:part|full) ?time (?:delivery )?(?:driver|rider|livreur)$/.test(request) ||
    /^mo (?:anvi|oule|le|ti anvi|ti pou kontan) (?:vinn?|travay kouma) (?:enn? |zot )?(?:delivery )?(?:contractor|kontrakter|kontrakteur|livreur|driver|rider)$/.test(request) ||
    /^(?:je (?:voudrais|veux|souhaite) devenir|je suis interessee? par le poste de) (?:votre |un )?(?:livreur|contracteur|sous traitant)$/.test(request)
}

// Only a complete courtesy close. An extra question, a phone number or even
// "yes" needs a fresh decision about what the person meant.
function courtesy(text: string) {
  return /^(?:(?:ok(?:ay)?|(?:well )?noted)(?:[, ]+(?:thank you|thanks|merci|mersi))?|thank you|thanks|merci(?: beaucoup)?|mersi|👍)[.!]*$/iu.test(text.trim())
}

function followsForm(m: Event, previous?: Event) {
  return previous?.direction === 'out' && previous.plain && !!previous.body && isStaffForm(previous.body) &&
    m.created_at.getTime() > previous.created_at.getTime() &&
    m.created_at.getTime() - previous.created_at.getTime() < 7 * 86400_000
}

function beforeScan(m: Event, previous?: Event) {
  if (!m.fresh || !m.body || m.other_ad) return false
  if (!m.registered_ad && courtesy(m.body) && followsForm(m, previous)) return true
  if (classifyRecruitment({ text: m.body, recentJob: false }) === 'job' && clearApplication(m.body)) return true
  // The scanner puts recent sales followed by a generic greeting into mixed
  // review. Do not pre-empt it when a prior exchange could change the topic.
  return !!m.registered_ad && !!recruitmentGreetingLanguage(m.body) &&
    (!previous || m.created_at.getTime()-previous.created_at.getTime() > 7 * 86400_000)
}

function clearStaffReply(text: string) {
  return classifyRecruitment({ text, recentJob: false }) === 'job' &&
    /\b(?:interviews?|recruit\w*|recrut\w*|hiring|entretien|candidature)\b/i.test(text) &&
    !/\b(?:order|product|parcel|price|refund|commande|rs\.?\s*\d+)/i.test(text) &&
    !hasCancellationClaim(text) && !isAfterSalesMessage(text)
}

const notice = /^(?:lead information detected and captured|your ai agent transferred this chat to you)\.*$/i

// Called only after verifying the complete current exchange and its owner.
// A draft, queue entry, generic acknowledgement or older reply cannot clear
// a new application. WhatsApp can report failure after an initial acceptance.
function answered(channel: Channel, [last, incoming]: Event[]) {
  if (last.direction !== 'out' || !last.body?.trim() || courtesy(last.body) || notice.test(last.body.trim())) return false
  const tracked = incoming?.direction === 'in' && incoming.outbound_id === last.id && incoming.sent_reply === last.body
  if (!tracked && !isStaffForm(last.body) && !clearStaffReply(last.body)) return false
  return last.provider_confirmed === true || (channel === 'messenger' && tracked)
}

function matchesSnapshot(row: Summary, events: Event[]) {
  const [last] = events
  const whatsapp = 'waId' in row
  const at = whatsapp ? row.lastMessageAt : row.updatedTime
  const snippet = whatsapp ? row.lastSnippet : row.snippet
  if (!last?.plain || !last.body || !at || new Date(at).getTime() !== last.created_at.getTime() ||
      row.lastFromCustomer !== (last.direction === 'in') ||
      (!whatsapp && row.snapshotMid !== undefined && row.snapshotMid !== last.id) ||
      // WhatsApp cuts previews in UTF-16. A final half-emoji round-trips
      // through Postgres as a replacement character, including the staff form.
      snippet !== (whatsapp ? last.body.slice(0, 200).replace(/[\ud800-\udbff]$/, '\ufffd') : last.body.trim())) return false

  return true
}

// A reaction, edit or attachment isn't necessarily a job enquiry. Keep the
// message visible and unchanged in customer review, with a context hint only
// if the precise event belongs to an uninterrupted recruitment exchange.
function applicationContext(row: Summary, events: Event[]) {
  const last = events[0]
  if (!('waId' in row) || !row.lastFromCustomer || !row.lastMessageAt ||
      !last?.application_event || last.direction !== 'in' || last.other_ad ||
      !['reaction','revoke','edit','image','document','audio','video','location'].includes(last.kind) ||
      +last.created_at !== Date.parse(row.lastMessageAt) ||
      row.lastSnippet !== (last.body?.slice(0,200).replace(/[\ud800-\udbff]$/, '\ufffd') || '['+last.kind+']')) return false
  for (let i=1; i<events.length; i++) {
    const m=events[i]
    if (+m.created_at >= +events[i-1].created_at || +last.created_at - +m.created_at >= 86_400_000) return false
    if (m.direction==='out') {
      const incoming=events[i+1]
      return !!(m.body && m.provider_confirmed && incoming?.direction==='in' && incoming.application_event &&
        incoming.outbound_id===m.id && incoming.sent_reply===m.body && +incoming.created_at<+m.created_at)
    }
    if (!m.application_event || m.other_ad || m.plain) return false
  }
  return false
}

function clearJobFollowup(text:string) {
  const s=text.toLowerCase().trim().replace(/[.!?]+$/,'').replace(/\s+/g,' ').trim()
  return clearApplication(text) || isRecruitmentApplyPrompt(text) || isDirectRiderPayQuestion(text) ||
    /^(?:full information on the delivery driver|(?:part|full)[ -]?time work[.,]? my driving licen[cs]e is valid)$/.test(s) ||
    /^(?:yes[,.]? )?(?:i (?:do )?have (?:a )?(?:valid )?driving licen[cs]e|(?:can i (?:have|get) |please send (?:me )?)?(?:more )?(?:info(?:rmation)?|details) (?:on|about|for) (?:the )?(?:delivery (?:driver|rider)(?: job| position)?|rider application)|(?:i am )?replying to (?:the |your )?(?:delivery )?(?:rider|driver) application|when is the interview|how (?:can|do) i apply (?:as|for) (?:a )?(?:delivery )?(?:rider|driver))(?: please| pls| plz)?$/.test(s)
}

// A job ad is context for review, never permission to answer. An open-ended
// keyword check here would also move customers asking about a product or COD.
function reviewText(text: string) {
  if (!text || text.length>240 || possiblePurchase(text) || isCancellationRequest(text) || isAfterSalesMessage(text)) return false
  if (isDirectRiderPayQuestion(text)) return true
  if (recruitmentGreetingLanguage(text) || clearJobFollowup(text) || courtesy(text)) return true
  if (/^\?{1,3}$/.test(text.trim())) return true
  if (protectedInput(text)) return false
  const s=text.toLowerCase().trim().replace(/[.!?]+$/,'').replace(/\s+/g,' ').trim()
  return /^(?:(?:yes[,. ]+)?(?:i )?(?:have |hv |got )?(?:my )?(?:own )?(?:transport|car|motorcycle|moto|vehicle|van|scooter)|car driver|no vehicle|yes (?:i )?(?:have )?(?:a )?(?:valid )?driving licen[cs]e(?: ok)?|(?:yes )?(?:part|full)[ -]?time(?: is better)?|is it a (?:part|full)[ -]?time job|from what time to what time is it|(?:and )?how many working days per week|from \d{1,2}h to \d{1,2}h monday to friday|i think it will be easier via a phone call)$/.test(s)
    || /^(?:yes|no|ok|hello|hi|interested|details?(?: please| pls| plz)?|full[ -]?time|part[ -]?time|weekends?|i have a (?:car|van|bike|motorcycle|driving licen[cs]e))$/.test(s)
    || /^(?:what(?: is| are) (?:the |your )?(?:pay|salary|wages|working hours|shifts|job requirements)|how much (?:do you pay|(?:do i get |am i )?paid per delivery|per delivery)|(?:is it )?full[ -]?time or part[ -]?time|do you have (?:a )?company vehicle|how (?:do|can) i apply|when is the interview|salary|pay|working hours)(?: please| pls| plz)?$/.test(s)
    || (!/^(fuel|modern)$/i.test(s) && !!zoneForLocality(s.replace(/^i live (?:in|at) /,'')))
}

// Separate from ownership. Verify every bubble back to the original ad in
// this number/contact pair. Unknown files and unlinked quotes stay in Leads.
function jobAdReview(row:Summary, events:Event[]) {
  const last=events[0]
  if (!('waId' in row) || !row.lastFromCustomer || !row.lastMessageAt || last?.direction!=='in' ||
      +last.created_at!==Date.parse(row.lastMessageAt) ||
      row.lastSnippet!==(last.body?.slice(0,200).replace(/[\ud800-\udbff]$/, '\ufffd') || '['+last.kind+']')) return false
  const start=events.findIndex(e=>e.source)
  const ad=events[start]
  if (!ad?.registered_ad || !ad.original || !ad.plain || ad.direction!=='in' ||
      +last.created_at-+ad.created_at>86400000 || events[start+1]?.direction==='in' ||
      (start===events.length-1 && events.length===depth)) return false
  // Older typed answers may include several details in one message.
  // Only accept those already recorded by Recruitment and followed by
  // its exact sent reply. This never substitutes for a check on a new turn.
  const settled=(e:Event,next?:Event)=>{
    if (!e.application_event || !e.body || !e.plain || !e.outbound_id || !e.sent_reply ||
        next?.direction!=='out' || next.id!==e.outbound_id || next.body!==e.sent_reply || !next.provider_confirmed ||
        possiblePurchase(e.body) || isCancellationRequest(e.body) || isAfterSalesMessage(e.body) ||
        classifyRecruitment({text:e.body,recentJob:true})!=='job' || protectedInput(e.body)) return false
    const text=e.body.toLowerCase()
    return /\b(?:driv(?:er|ing)|licen[cs]e|full[ -]?time|part[ -]?time|job|hiring|interview|moto|own car|motorcycle|vehicle|work(?:ing)? hours|livreur|emploi)\b/.test(text) &&
      !/\b(?:money|paid|payment|rs|price|warranty|delivery date|package|tracking|article|discount|shipment|return|exchange|sale|faulty|broken|deliver my|livraison)\b/.test(text)
  }
  const verified=new Map<string,Event>()
  for (let i=start;i>=0;i--) {
    const e=events[i]
    if (!e.id || verified.has(e.id) || e.blocked || e.other_ad ||
        (i<start && e.created_at<=events[i+1].created_at)) return false
    if (e.direction==='out') {
      const prior=events[i+1]
      if (!e.provider_confirmed || !e.plain || !e.body || !prior?.application_event ||
          !(prior.outbound_id===e.id && prior.sent_reply===e.body || isStaffForm(e.body))) return false
    } else {
      if (!e.reviewable) return false
      const target=e.review_target && verified.get(e.review_target)
      if (e.kind==='edit' || e.kind==='revoke') {
        if (!target || target.direction!=='in' || !target.plain ||
            (e.kind==='edit' && !reviewText(e.edit_text??''))) return false
      } else {
        if ((e.review_target!=null || e.kind==='reaction') && (!target || target.direction!=='out')) return false
        if (e.kind!=='reaction' && (!e.plain || (!reviewText(e.body??'') && !(i>0 && settled(e,events[i-1]))))) return false
      }
    }
    verified.set(e.id,e)
  }
  return true
}

// A recent Recruitment question is evidence even when the original click
// has scrolled out of the history. This only changes the waiting list in
// Lead Desk. It never claims a message or treats a question as answered.
function latestJobExchange(row: Summary, events: Event[]) {
  const last = events[0]
  if (!('waId' in row) || !row.lastFromCustomer || !row.lastMessageAt ||
      last?.direction !== 'in' || +last.created_at !== new Date(row.lastMessageAt).getTime() ||
      row.lastSnippet !== (last.body?.slice(0,200).replace(/[\ud800-\udbff]$/, '\ufffd') || '['+last.kind+']')) return null
  const split = events.findIndex(m => m.direction === 'out')
  if (split < 1) return null
  const prompt = events[split], request = events[split+1]
  if (!prompt.plain || !prompt.body || !prompt.provider_confirmed || !prompt.receipt_ok ||
      !prompt.id || prompt.id.startsWith('local-') || !request?.application_event || request.direction !== 'in' ||
      request.outbound_id !== prompt.id || request.sent_reply !== prompt.body || request.other_ad ||
      +request.created_at >= +prompt.created_at || +last.created_at - +prompt.created_at >= 86400000 ||
      ('lastOutboundText' in row && row.lastOutboundText !== prompt.body)) return null

  // A complete, tracked answer must separate the current burst from
  // the old conversation. Never skip over a newer request or a product ad.
  const burst = events.slice(0, split)
  const ids = new Set([request.id, prompt.id])
  const payPair = split === 2 && burst.every(m => m.kind === 'text' && m.application_event) &&
    // A line break between the two alternatives is harmless for display.
    // The stricter sender and its single-line requirement stay unchanged.
    isRiderPayPair(burst[1].body ?? '', (last.body ?? '').replace(/[\r\n]+/g, ' '), prompt.body)
  let review = false
  for (let i = split - 1; i >= 0; --i) {
    const m = burst[i]
    if (!m.id || ids.has(m.id) || m.blocked || m.source || m.other_ad ||
        +m.created_at <= +events[i+1].created_at || !m.reviewable) return null
    ids.add(m.id)
    if (!m.application_event || m.pending_delivery) review = true

    if (m.kind === 'reaction') {
      if (!m.application_event || !m.review_target) return null
      const target = events.findIndex(e => e.id === m.review_target)
      const reply = events[target], source = events[target+1]
      if (target < split || !reply.provider_confirmed || !reply.receipt_ok || reply.direction !== 'out' ||
          !reply.body || !source?.application_event || source.outbound_id !== reply.id ||
          source.sent_reply !== reply.body || +source.created_at >= +reply.created_at ||
          +m.created_at - +reply.created_at >= 86400000) return null
      continue
    }
    if (m.kind === 'edit' || m.kind === 'revoke') {
      const original = burst.find(e => e.id === m.review_target)
      if (!original?.application_event || !original.plain || !m.application_event ||
          original.created_at >= m.created_at || (m.kind === 'edit' && !jobAnswer(m.edit_text ?? ''))) return null
      review = true
      continue
    }
    if (!m.plain || !m.body || (m.review_target ? m.review_target !== prompt.id : !m.original)) return null
    if (!payPair && !jobAnswer(m.body)) return null
    if (!m.application_event && !(m.original && (clearJobFollowup(m.body) ||
        (isIntakePrompt(prompt.body) && /^(?:yes|no|i do|yes i do|no vehicle)[.!]*$/i.test(m.body.trim()))))) return null
  }
  return !review && last.kind === 'text' && last.original && clearJobFollowup(last.body ?? '') ? 'followup' : 'review'
}

function jobAnswer(text: string) {
  if (isDirectRiderPayQuestion(text)) return false
  if (reviewText(text)) return true
  const value = text.toLowerCase().trim().replace(/[.!?…\s🖤❤\uFE0F]+$/gu,'').replace(/\s+/g,' ')
  if (!value || protectedInput(value)) return false
  return /^(?:yes(?: i have)? \d{1,2} years?(?: plus)?|if possible|(?:ok )?i will let you know|let me know if i can start as soon as possible|thank you|(?:north|south|east|west|cent(?:er|re))(?: in preference)?|yes i have my driving licen[cs]e)$/.test(value)
}

// Display only. Reconstruct the current uninterrupted burst, including when
// the registered referral was on a preceding message, or the applicant
// quoted the last delivered staff questionnaire instead of the ad.
function capturedJobHint(row:Summary, events:Event[]) {
  const last=events[0]
  if (!row.lastFromCustomer || !matchesSnapshot(row,events) || !last.application_event ||
      !last.body || !last.reviewable || last.blocked || last.direction!=='in') return
  const boundary=events.findIndex(e=>e.direction==='out')
  const burst=boundary<0 ? events : events.slice(0,boundary)
  if (burst.length===depth || +last.created_at-+burst[burst.length-1].created_at>=86400000) return
  const prompt=events[boundary], request=boundary>=0 ? events[boundary+1] : undefined
  const wa='waId' in row
  const tracked=prompt && prompt.body && prompt.plain && prompt.id && !prompt.id.startsWith('local-') &&
    request?.direction==='in' && request.application_event && request.body && request.plain && !request.other_ad &&
    !protectedInput(request.body) && !request.pending_delivery && (jobAnswer(request.body) ||
      explicitRiderEnquiry(request.body) || staffFormFacts(request.body) ||
      classifyRecruitment({text:request.body,recentJob:false})==='job') &&
    request.created_at<prompt.created_at && prompt.created_at<burst[burst.length-1].created_at &&
    +last.created_at-+prompt.created_at<86400000 &&
    (!('lastOutboundText' in row) || row.lastOutboundText===prompt.body) &&
    (!wa || (prompt.provider_confirmed && prompt.receipt_ok)) &&
    ((request.outbound_id===prompt.id && request.sent_reply===prompt.body && request.sent_at &&
      request.sent_at>request.created_at && request.sent_at<burst[burst.length-1].created_at &&
      (isIntakePrompt(prompt.body) || clearStaffReply(prompt.body) || endsRecruitmentExchange(prompt.body))) ||
      (!request.outbound_id && prompt.provider_confirmed && isStaffForm(prompt.body)))
  if (prompt && (prompt.created_at>=burst[burst.length-1].created_at || notice.test(prompt.body?.trim()??''))) return
  let ad=false
  const ids=new Set([prompt?.id,request?.id])
  for (const e of burst) {
    if (!e.id || ids.has(e.id) || e.blocked || !e.body || !e.plain || !e.reviewable ||
        (!e.original && (!tracked || !e.review_target || e.review_target!==prompt.id || e.source)) ||
        !e.application_event && !(e.registered_ad && e.original && recruitmentGreetingLanguage(e.body))) return
    ids.add(e.id)
    if (e.other_ad) return
    if (e.registered_ad) ad=true
    if (!jobAnswer(e.body) && !(tracked && isStaffForm(prompt.body!) && staffFormFacts(e.body)) &&
        !(jobInterestClue(e.body) && !protectedInput(e.body))) return
  }
  if (!ad && !tracked) return
  return { jobAdReview:true as const }
}

// A first-time contact can ask about delivery work without an ad. Reuse
// the full-message checks, but exclude isolated vehicle and licence details.
function independentHiringClue(text:string) {
  return jobInterestClue(text) &&
    /\b(?:interested|looking for delivery|(?:full|part)[ -]?time delivery service)\b/i.test(text)
}

// A preview can warrant looking up its original event after the two-minute
// intake window. It cannot prove ownership, consent or that anyone replied.
// A vehicle or schedule by itself requires a registered ad in the same burst.
function openingCue(text:string): 'direct' | 'context' | null {
  if (!text || text.length > 200) return null
  if (explicitRiderEnquiry(text)) return 'direct'
  if (clearApplication(text) && classifyRecruitment({text,recentJob:false})==='job' && !protectedInput(text)) return 'direct'
  if (recruitmentGreetingLanguage(text) || independentHiringClue(text)) return 'context'
  if (!/^[a-z .,!?\r\n-]+$/i.test(text)) return null
  const words=text.toLowerCase().replace(/[ .,!?\r\n-]+/g,' ').trim()
    .replace(/^(?:hi|hello|hey|good morning|good afternoon|good evening) /,'')
    .replace(/^(?:please|pls|plz) /,'').replace(/^inbox(?: me)? /,'')
    .replace(/ (?:please|pls|plz|thanks|thank you)$/,'')
  return /^(?:(?:yes )?(?:part|full) ?time(?: work)?|(?:i )?(?:have|got) (?:my |a )?(?:own )?(?:car|van|bike|vehicle|motorcycle|motorbike|moto|scooter|transport))$/.test(words)
    ? 'context' : null
}

// Both channels can have a genuine opening that was never claimed. Require
// every unanswered message in this exchange, not just the latest snippet.
// Ambiguous answers stay in job checks and never become owned applications.
function privateOpeningHint(row:Summary, events:Event[]) {
  if (!row.lastFromCustomer || !matchesSnapshot(row,events) || events[0].direction!=='in' ||
      ('orderOnFileAt' in row && row.orderOnFileAt)) return
  const boundary=events.findIndex(m=>m.direction==='out')
  const burst=boundary<0 ? events : events.slice(0,boundary)
  const previous=events[boundary]
  if (burst.length===depth || +burst[0].created_at-+burst[burst.length-1].created_at>=86400000 ||
      (previous && (!previous.provider_confirmed || !previous.plain || !previous.body ||
        notice.test(previous.body.trim()) || previous.created_at>=burst[burst.length-1].created_at))) return
  let direct=false, registered=false
  for (const [i,m] of burst.entries()) {
    if (!m.id || !m.plain || !m.body || !m.reviewable || !m.original || m.other_ad || m.blocked ||
        m.pending_delivery || m.review_target || (i>0 && m.created_at>=burst[i-1].created_at)) return
    const cue=openingCue(m.body)
    if (!cue) return
    if (cue==='direct') direct=true
    if (m.registered_ad) registered=true
  }
  if (direct) return {jobAdFollowup:true as const}
  if (registered) return {jobAdReview:true as const}
  if (boundary<0 && !row.lastOutboundText && !row.latestAdId && !row.productId && !row.product?.trim() &&
      !events[0].taken_over && burst.some(m=>independentHiringClue(m.body!)) &&
      burst.every(m=>!m.source && (recruitmentGreetingLanguage(m.body!) || independentHiringClue(m.body!)))) {
    return {jobAdReview:true as const}
  }
}

// The original referral and the messages after the most recent reply are
// separate evidence. A click on an old ad or the contact's name cannot move
// a customer. This fallback is only for the visible Job ad checks list.
function applySource(row:Summary) {
  if (!('waId' in row) || !row.lastFromCustomer || row.productId || row.orderOnFileAt ||
      !row.latestAdId || !row.latestAdAt || !row.lastMessageAt || !/^apply now$/i.test(row.product?.trim()??'')) return false
  const age=Date.parse(row.lastMessageAt)-Date.parse(row.latestAdAt)
  return age>=0 && age<86_400_000
}

const vehicleLater=/^(?:but )?i (?:prefer|want|need) to (?:buy|get) my (?:own )?(?:car|vehicle|motorcycle) first(?:,? (?:then|before) (?:we can )?(?:fix(?:ed)?|make|book|schedule|arrange) (?:an? |the )?(?:appointment|interview))?(?: please)?[.!]*$/i
const staffReceipt=/^(?:noted[.,! ]+)?will get back to you[.!]*$|^full[ -]?time(?:rs)? only[.!]*$/i

function areaPreference(text:string) {
  if (intakeRegionAnswer(text)) return true
  const name=text.trim().toLowerCase().replace(/\s+/g,' ').replace(/[.!]+$/,'')
  return /^(?:if possible(?: issible)?|plaines? wilhems|rose hill quatre bornes|eben|ebene)$/.test(name) ||
    (/^[a-zÀ-ž '-]{3,50}$/i.test(name) && !!zoneForLocality(name))
}

// These are display checks only. Some complete application exchanges contain
// a correction or an earlier courtesy. Match the whole unanswered sequence,
// the actual last response, a delivered staff form and its registered source.
// No deleted text is used as the current answer or as booking consent.
function questionnaireFollowup(events:Event[], boundary:number, source:Event) {
  const prompt=events[boundary]
  if (!prompt?.receipt_ok || prompt.created_at<=source.created_at) return false
  const form=events.slice(boundary).find(m=>m.direction==='out' && m.provider_confirmed && m.receipt_ok &&
    m.plain && m.body && isStaffForm(m.body) && m.created_at>source.created_at && !m.id.startsWith('local-'))
  if (!form) return false
  const burst=events.slice(0,boundary)
  const [answer,prior,original]=burst
  // An applicant can quote the remuneration section of the staff form
  // when replying to the later question about their working hours.
  const quotesForm=answer.review_target===form.id && form.created_at<prompt.created_at
  if (burst.length<2 || burst.length>3 || new Set(burst.map(m=>m.id)).size!==burst.length ||
      burst.some((m,i)=>!m.id || m.id===prompt.id || m.created_at<=events[i+1].created_at ||
        m.direction!=='in' || m.other_ad || m.source || m.pending_delivery ||
        (m.kind!=='revoke' && (m.kind!=='text' || !m.plain || !m.body || !m.reviewable ||
          (m.review_target ? m.review_target!==prompt.id && !(i===0 && quotesForm) : !m.original) ||
          possiblePurchase(m.body) || isAfterSalesMessage(m.body) || isCancellationRequest(m.body))))) return false

  const previous=prompt.body!.trim()
  if (burst.length===2 && prior.kind==='text' && answer.kind==='text') {
    // The generic classifier masks “colis” as a possible parcel issue.
    // Only this complete pay question after the specific hours exchange
    // can be listed for review. Never unmask or release a restricted turn.
    if (!prior.blocked && (!answer.blocked || answer.masked_pay_candidate) &&
        isRiderPayPair(prior.body!.trim(),answer.body!.replace(/[\r\n]+/g,' ').trim(),previous)) return true
    if (quotesForm || prior.blocked || answer.blocked) return false
    const receipt=events[boundary+1]
    return /^will get back to you[.!]*$/i.test(previous) && receipt?.direction==='out' &&
      receipt.receipt_ok && receipt.provider_confirmed && /^noted[.!]*$/i.test(receipt.body?.trim()??'') &&
      receipt.created_at>source.created_at && receipt.created_at<prompt.created_at &&
      /^(?:thanks? you+|thanks+)[.!]*$/i.test(prior.body!.trim()) &&
      /^(?:please )?let me know if i can start as soon as possible[.!]*$/i.test(answer.body!.trim())
  }
  if (quotesForm || burst.length!==3 || burst.some(m=>m.blocked) || answer.kind!=='text' || original.kind!=='text' ||
      prior.kind!=='revoke' || prior.review_target!==original.id || !prior.reviewable ||
      !/^Thanks for sending your rider application\. (?:I can’t confirm evening shifts yet\. )?Do you have a valid driving licence\?$/i.test(previous)) return false
  const years=/^yes (?:over(?:dose)? )?(\d{1,2}) years?[.!]*$/i.exec(original.body!.trim())
  return !!years && years[1]===/^yes (\d{1,2}) years? plus[.!]*$/i.exec(answer.body!.trim())?.[1]
}

// This is a list hint only. Do not copy any applicant details into an
// application. An amended form must still be a form on both sides of the edit.
function jobFormShape(value:string) {
  if (!value || value.length>800 || /[?@#]|https?:|\b(?:confirm|attend|book|reschedule|interview|send|deliver to|price|money|payment|product|cmd|delivery date|commande|tracking|delivery fee|complaint|disappoint\w*|problem|item|wallet|glue|fan|rs)\b/i.test(value) ||
      protectedInput(value)) return false
  const lines=value.trim().split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
  return lines.length>=6 && lines.length<=16 &&
    lines.some(s=>/^(?:\+?230[\s-]?)?5(?:[ -]?\d){7}$/.test(s)) &&
    /\blicen[cs]e\b/i.test(value) && /\b(?:full|part)[ -]?time\b/i.test(value) &&
    /\b(?:own vehicle|delivery experience|experience (?:in )?delivery)\b/i.test(value)
}

function jobFormEdit(events:Event[],boundary:number,source:Event) {
  const [change,prior]=events
  if (change.kind!=='edit' || !change.review_target || !change.edit_text || !change.reviewable ||
      change.source || change.other_ad || change.blocked || change.pending_delivery) return false
  const receipt=boundary===1 && prior.body==='Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'
  if (!receipt && boundary!==2) return false
  const original=events[receipt ? 2 : 1], form=events[receipt ? 3 : 2]
  if (!original?.body || !form?.body || !form.provider_confirmed || !form.receipt_ok ||
      form.direction!=='out' || !form.plain || !isStaffForm(form.body) || form.created_at<=source.created_at ||
      original.id!==change.review_target || original.direction!=='in' || original.kind!=='text' ||
      !original.reviewable || !original.original || original.other_ad || original.source || original.blocked ||
      original.pending_delivery || original.created_at<=form.created_at || original.created_at>=change.created_at ||
      (receipt && (!prior.receipt_ok || original.created_at>=prior.created_at || prior.created_at>=change.created_at))) return false
  return jobFormShape(original.body) && jobFormShape(change.edit_text)
}

const firstRiderQuestion='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'

// A withdrawal keeps the chat open for review. Neither of the two answers
// may be used for sales, scheduling or updating an applicant from this hint.
function jobWithdrawal(events:Event[], boundary:number, source:Event) {
  if (boundary!==3) return false
  const [withdrawal,second,first,prompt]=events
  if (withdrawal.kind!=='revoke' || !withdrawal.reviewable ||
      ![first.id,second.id].includes(withdrawal.review_target??'') ||
      !prompt.receipt_ok || prompt.created_at<=source.created_at ||
      !events.slice(boundary).some(m=>m.direction==='out' && m.receipt_ok && m.provider_confirmed &&
        m.body===firstRiderQuestion && m.created_at>source.created_at) ||
      events.slice(0,boundary).some((m,i)=>m.direction!=='in' || !m.id || m.source || m.other_ad ||
        m.blocked || m.pending_delivery || m.created_at<=events[i+1].created_at) ||
      [first,second].some(m=>m.kind!=='text' || !m.body || !m.original || !m.reviewable ||
        protectedInput(m.body) || /\b(?:deliver\w*|ship\w*|send|item|price|payment|buy|my order|parcel|rs|wallet|glue|fan|cod|disappoint\w*)\b/i.test(m.body))) return false
  const a=first.body!.trim(), b=second.body!.trim()
  if (prompt.body===firstRiderQuestion && /^no vehicle[.!]?$/i.test(a)) {
    // A street given after the location question is sensitive. A deletion
    // must point at that answer, and never creates an address or a pin.
    return withdrawal.review_target===second.id && /^[a-zÀ-ž '-]{3,72}$/i.test(b) &&
      /\b(?:road|street|lane|rue|chemin)\b/i.test(b)
  }
  if (prompt.body==='Thanks for the details. Which town or village do you live in? Do you have a valid driving licence?') {
    return /^(?:yes )?i have (?:my |a )?driving licen[cs]e[.!]?$/i.test(a) &&
      /^i? ?lived? in [a-zÀ-ž '-]{3,50}$/i.test(b)
  }
  return prompt.body==='Thanks for the details. Do you have a valid driving licence? Are you looking for full-time or part-time work?' &&
    /^(?:ofc[. ]+)?currently jobless[. ]+have a degree in [a-z ]{3,30}\. anything would be suitable for the moment[.!]?$/i.test(a) &&
    /^no vehicle[.!]?$/i.test(b)
}

function applyReview(row:Summary, events:Event[]) {
  if (!('waId' in row) || !applySource(row)) return false
  const first=events[0]
  if (!first || first.direction!=='in' || first.taken_over ||
      +first.created_at!==Date.parse(row.lastMessageAt!) ||
      row.lastSnippet!==(first.body?.slice(0,200).replace(/[\ud800-\udbff]$/, '\ufffd') || '['+first.kind+']')) return false
  const boundary=events.findIndex(e=>e.direction==='out')
  const burst=boundary===-1 ? events : events.slice(0,boundary)
  const source=events.find(e=>e.source)
  const registered=source?.direction==='in' && source.registered_ad && source.source===row.latestAdId &&
    +source.created_at===Date.parse(row.latestAdAt!)
  const ad=registered && (source.original && source.reviewable || source.receipt_opening)
  const prompt=events[boundary], request=boundary<0 ? undefined : events[boundary+1]
  const previous=prompt?.body?.trim()??''
  if (burst.length===depth || prompt && (!previous || !prompt.plain || !prompt.provider_confirmed ||
        row.lastOutboundText!==prompt.body || notice.test(previous) || prompt.id.startsWith('local-') ||
        +first.created_at-+prompt.created_at>=86_400_000)) return false

  const exact=prompt && request?.direction==='in' && request.application_event && !request.other_ad &&
    request.outbound_id===prompt.id && request.sent_reply===prompt.body && request.created_at<prompt.created_at
  const currentAd=ad && burst.includes(source!)
  // A fresh job ad can follow yesterday's product enquiry. Only the new
  // original greeting can establish the switch, never a prior product answer.
  if (currentAd && burst.length===1 && recruitmentGreetingLanguage(first.body??'') &&
      !first.blocked && !first.review_target && (!prompt || prompt.created_at<first.created_at)) return true
  // A restricted application answer must remain restricted. A match here
  // only puts the exchange in checks. The original ad, staff form and reply
  // remain mandatory even when the sender has no eligible turn to recover.
  if (registered && boundary>0 && (questionnaireFollowup(events,boundary,source) ||
      jobFormEdit(events,boundary,source) || jobWithdrawal(events,boundary,source))) return true
  if (!ad && !exact) return false
  if (!prompt || currentAd || !prompt.receipt_ok || (source && !ad)) return false
  const region=!!workRegionLanguage(previous)
  const receipt=INTAKE_RECEIPTS.some(line=>previous===line || previous.startsWith(line+'\n'))
  const form=isStaffForm(previous)
  const staff=staffReceipt.test(previous)
  const intake=isIntakePrompt(previous) || clearStaffReply(previous) || previous===legacyReceipt ||
    previous.startsWith('Thanks for sending your rider application.') ||
    previous.startsWith('Thanks for getting in touch about rider recruitment.')
  const pay=burst.length===2 && isRiderPayPair(burst[1].body??'',(first.body??'').replace(/[\r\n]+/g,' '),previous)
  const payQuestion=/hours would work for you|rider application|full-time or part-time work/i.test(previous)
  if (!(exact || ad && (form || staff || intake || region || receipt || pay || payQuestion))) return false
  // The exact legacy questionnaire describes pay per delivered customer
  // order. This exception never applies to a free-form message or an order.
  if (!form && /\b(?:order|product|purchase|refund|commande|prix|delivery date)\b/i.test(previous)) return false
  const seen=new Map<string,Event>()
  for (let i=boundary-1;i>=0;--i) {
    const m=events[i]
    if (!m.id || seen.has(m.id) || m.blocked || m.other_ad || m.source ||
        +m.created_at<=+events[i+1].created_at) return false
    seen.set(m.id,m)
    // Keep a labelled application file visible without reading its contents.
    if (m.kind==='document' && form && ad && m.application_file) continue
    if (!m.reviewable) return false
    if (m.kind==='reaction') {
      if (m.review_target!==prompt.id) return false
      continue
    }
    if (m.kind==='revoke' || m.kind==='edit') {
      let target=seen.get(m.review_target??'')
      // An applicant can correct or withdraw an earlier answer after the
      // next interview question. The original still needs to be visible,
      // belong to this application and match a job-only answer. Never
      // treat a deletion, an edit, or an attachment as a completed reply.
      if (!target && ad && m.review_target && (intake || form || region || receipt) &&
          prompt.created_at>source!.created_at) {
        const prior=events.find(e=>e.id===m.review_target)
        if (prior?.direction==='in' && prior.application_event && prior.original && prior.reviewable &&
            prior.body && !prior.blocked && !prior.other_ad && prior.created_at>=source!.created_at &&
            prior.created_at<prompt.created_at && !possiblePurchase(prior.body) &&
            !isAfterSalesMessage(prior.body) && !isCancellationRequest(prior.body) &&
            (staffFormFacts(prior.body) || (jobAnswer(prior.body) && !protectedInput(prior.body)))) target=prior
      }
      if (!target?.plain || target.created_at>=m.created_at) return false
      if (m.kind==='revoke') continue
    } else if (!m.plain || (m.review_target ? m.review_target!==prompt.id : !m.original)) return false
    const text=(m.kind==='edit'?m.edit_text:m.body)?.trim()
    if (!text || possiblePurchase(text) || isCancellationRequest(text) || isAfterSalesMessage(text)) return false
    if (receipt && vehicleLater.test(text)) continue
    if (pay || (payQuestion && isDirectRiderPayQuestion(text.replace(/[\r\n]+/g,' ')))) continue
    if (region && areaPreference(text)) continue
    if ((form || previous===legacyReceipt) && staffFormFacts(text)) continue
    if (/^(?:ahh? ok|ok,? thank u|ok(?:ay)? i will let you know|let me know if i can start as soon as possible|yes \d{1,2} years? plus)[!.]*$/i.test(text)) continue
    if (!jobAnswer(text) || protectedInput(text)) return false
  }
  return true
}

// A product campaign is never proof of an application. Only a complete,
// original, unambiguous application can supersede a cached product label.
function explicitJobHint(row:Summary, events:Event[]) {
  const [last, prior]=events
  if (!row.lastFromCustomer || !matchesSnapshot(row,events) || last.direction!=='in' ||
      !last.reviewable || !last.original || !last.body || last.blocked || last.pending_delivery ||
      !explicitRiderEnquiry(last.body) ||
      prior && (prior.direction==='in' || prior.created_at>=last.created_at || notice.test(prior.body?.trim()??''))) return
  if (last.other_ad || ('productId' in row && row.productId) || ('product' in row && row.product)) {
    return {jobAdFollowup:true as const,jobAdCorrection:true as const}
  }
}

function verifiedExchange(events: Event[], whatsapp: boolean, limit = depth, verifiedPay?: Set<string>) {
  const [last] = events
  if (!last?.body || !last.plain) return false
  let firstInbound = 0
  if (last.direction === 'out') {
    // A member of staff sometimes sends the exact application form after the
    // bot's question. Never step over a generic reply or a product offer.
    const form = isStaffForm(last.body)
    const paired = form && events[1]?.direction === 'out'
    const reply = paired ? events[1] : last
    firstInbound = paired ? 2 : 1
    const incoming = events[firstInbound]
    if (!reply.plain || !reply.body || incoming?.direction !== 'in' ||
        (paired && last.created_at.getTime() <= reply.created_at.getTime()) ||
        reply.created_at.getTime() <= incoming.created_at.getTime()) return false
    if (incoming.outbound_id) {
      if (incoming.outbound_id !== reply.id || incoming.sent_reply !== reply.body) return false
    } else if (paired || (!form && !clearStaffReply(reply.body))) {
      // A brief staff acknowledgement alone is never proof. Tie it to the
      // exact applicant message or the completed form directly above it.
      if (paired || !courtesy(reply.body) || !incoming.claimed || !incoming.body ||
          (!clearApplication(incoming.body) &&
            !(followsForm(incoming, events[firstInbound + 1]) && staffFormFacts(incoming.body)))) return false
    }
  }

  // Don't let a job application conceal an earlier customer request, even
  // when the applicant sends multiple bubbles before anyone answers.
  for (let i = firstInbound; i < events.length; i++) {
    const m = events[i]
    if (m.direction === 'out') {
      // A system notice can sit between an open sales question and a job
      // enquiry. Never treat it as proof the customer received an answer.
      if (!whatsapp && notice.test(m.body?.trim() ?? '')) return false
      return m.created_at.getTime() < events[i - 1].created_at.getTime()
    }
    if (m.body && followsForm(m, events[i + 1]) && /^(?:ok(?:ay)?|thanks?|noted|merci|mersi)\b/i.test(m.body.trim()) &&
        !courtesy(m.body)) return false
    if (!m.plain || (!m.claimed && !(firstInbound === 0 && beforeScan(m, events[i + 1]))) ||
        !m.body || isCancellationRequest(m.body) || isAfterSalesMessage(m.body) ||
        (classifyRecruitment({ text: m.body, recentJob: !m.other_ad }) !== 'job' &&
          !(whatsapp && i===firstInbound && m.claimed && verifiedPay?.has(m.id)))) return false
  }
  return events.length < limit
}

function customerReview(events: Event[]) {
  for (const event of events) {
    if (event.direction !== 'in') break
    if (!event.claimed || event.resolved || !event.body) continue
    // A past application or a cached campaign name alone does not establish
    // what the customer wants to apply. Keep ambiguous turns with staff.
    if (isRecruitmentApplyPrompt(event.body) && !(event.registered_ad && event.original)) return true
    if (possiblePurchase(event.body)) return true
  }
  return false
}

// Only the one inbound directly after a successful answer can close an
// application here. Recheck the earlier exchange too: the current ownership
// check stops when it reaches an outbound and cannot establish what it answered.
function closingThanks(channel: Channel, events: Event[]) {
  const [last, reply, request] = events
  if (!last.claimed || !last.closing_candidate || !isRecruitmentThanks(last.body) ||
      reply?.direction !== 'out' || !reply.plain || !reply.body || !endsRecruitmentExchange(reply.body) ||
      request?.direction !== 'in' || !request.claimed || !request.sent_at ||
      (request.reason !== null && request.reason !== reviewAfterReply(reply.body)) ||
      request.outbound_id !== reply.id || request.sent_reply !== reply.body ||
      last.created_at <= request.sent_at || last.created_at <= reply.created_at ||
      last.created_at.getTime() - reply.created_at.getTime() >= 7 * 86400_000) return false
  // The receipt proves an answer to one request. A separate unresolved
  // message in the same burst could still be waiting for its own answer.
  for (let i = 3; events[i]?.direction === 'in'; i++) {
    if (!events[i].resolved) return false
  }
  const previous = events.slice(1)
  return answered(channel, previous) && verifiedExchange(previous, channel === 'whatsapp', depth - 1)
}

// A small number of applications have a second sent response after the
// original receipt. Never generalise this exception to other outbound pairs.
const legacyReceipt = 'Thanks for sending your rider application details. Our recruitment team will review them. No need to send them again.'

async function answeredFollowUps(db: Pick<Client, 'query'>, channel: Channel, rows: Summary[], byRow: Map<number, Event[]>) {
  const candidates = new Map<number, string>()
  for (const [idx, events] of byRow) {
    const [sent, receipt, request] = events
    if (sent.direction !== 'out' || receipt?.direction !== 'out' || receipt.body !== legacyReceipt ||
        !request?.app || request.direction !== 'in' || !request.claimed || request.resolved ||
        !matchesSnapshot(rows[idx], events) || !sent.body?.trim() || courtesy(sent.body) || notice.test(sent.body.trim()) ||
        (channel === 'whatsapp' && !sent.provider_confirmed) ||
        classifyRecruitment({ text: sent.body, recentJob: true }) !== 'job' ||
        !answered(channel, events.slice(1)) || !verifiedExchange(events.slice(1), channel === 'whatsapp', depth - 1)) continue
    candidates.set(idx, request.app)
  }
  const confirmed = new Set<number>()
  if (!candidates.size) return confirmed

  // Only load the latest two turns per candidate. Use the same native history
  // and quotation checks as Recruitment, including failed WhatsApp sends.
  const result = await db.query<Turn & { applicant_id: string }>(`
    select t.*, false as acknowledged from unnest($1::uuid[]) ids(app)
    cross join lateral (
      select * from recruitment.turns where applicant_id = ids.app
      order by received desc, inbound_id desc limit 2
    ) t order by t.received desc, t.inbound_id desc`, [[...new Set(candidates.values())]])
  const histories = new Map<string, Turn[]>()
  for (const turn of result.rows) {
    const history = histories.get(turn.applicant_id) ?? []
    history.push(turn)
    histories.set(turn.applicant_id, history)
  }
  const verified = await channelHistory(db, histories)
  for (const [idx, app] of candidates) {
    const [marker, original] = histories.get(app) ?? []
    const [sent, receipt, request] = byRow.get(idx)!
    if (marker && original && isFollowUpTurn(marker) && verified?.has(marker) && !marker.team &&
        marker.outbound_id === sent.id && marker.reply === sent.body && original.inbound_id === request.id &&
        original.outbound_id === receipt.id && original.reply === receipt.body) confirmed.add(idx)
  }
  return confirmed
}

// Reuse the overview's original-message and calendar checks for plausible
// closings only. This is a bounded read on the caller's connection. A newer
// turn, stale snippet or unanswered question must never become a closing.
async function finishedHints(db:Pick<Client,'query'>, rows:Summary[], byRow:Map<number,Event[]>) {
  const candidates=new Map<number,string>()
  for (const [idx,events] of byRow) {
    const last=events[0], row=rows[idx]
    if (!last.display_app || !last.application_event || !row.lastFromCustomer || last.direction!=='in' ||
        last.other_ad || !last.reviewable || last.source || last.pending_delivery ||
        !events.some(e=>e.sent_at && e.sent_reply)) continue
    if (last.kind==='reaction') {
      if (!applicationContext(row,events) || last.review_target!==events[1]?.id) continue
    } else if (!matchesSnapshot(row,events) || !last.original || !last.body || last.body.length>72 ||
        /[?？]/u.test(last.body) || protectedInput(last.body) ||
        !/^(?:ok|thank|thnk|noted|merci|mersi|yes|no\b|non\b|d['’a]|i(?:['’]ll| will)|will let|je serai|mo pou vini|let me get)/iu.test(last.body.trim())) continue
    if (events.some((e,i)=>i>0 && e.direction==='in' && !e.sent_reply && !e.resolved &&
        (!e.application_event || /[?？]/u.test(e.body??'') && !(e.registered_ad && e.original && recruitmentGreetingLanguage(e.body??''))))) continue
    candidates.set(idx,last.display_app)
  }
  const confirmed=new Set<number>()
  if (!candidates.size) return confirmed
  const {recentTurns,control,slots,plan}=await import('./store')
  const ids=[...new Set(candidates.values())], evidence=new Map<string,ReplyEvidence>()
  const scoped=db as Client
  const histories=await recentTurns(scoped,ids,evidence)
  const settings=await control(scoped), diary=await slots(scoped)
  const apps=await db.query<import('./store').RecordRow>(
    'select id,channel,business,contact,owner_id,owner_name,details,stage,slot_id from recruitment.applicants where id=any($1::uuid[])',[ids])
  for (const [idx,id] of candidates) {
    const app=apps.rows.find(a=>a.id===id), native=byRow.get(idx)![0], row=rows[idx]
    const history=histories.get(id), latest=history?.[0]
    if (!app || app.owner_id || app.owner_name || app.details || !history || !latest || latest.team ||
        ('waId' in row ? app.channel!=='whatsapp' || app.contact!==row.waId ||
          !businesses.some(b=>b.code===app.business && b.phoneNumberId===row.phoneNumberId)
          : app.channel!=='messenger' || app.contact!==row.customer?.id ||
          !businesses.some(b=>b.code===app.business && b.pageId===row.pageId)) ||
        latest.inbound_id!==native.id || +latest.received!==+native.created_at || latest.body!==(native.body||'[Attachment]') ||
        latest.unsafeHistory || latest.restricted || latest.resolved || latest.status || latest.claimed ||
        history.some(t=>t.reviewProof==='failed') || evidence.get(id)==='failed') continue
    if ((evidence.get(id)==='finished' || verifiedClosing(app,history,diary,settings.settings)) &&
        !plan(app,history,settings.settings,diary,undefined,settings).draft) confirmed.add(idx)
  }
  return confirmed
}

/** A display hint for this snapshot only. Do not expose applications, remove
 * conversations, or assume a previous application owns the next message. */
export async function withRecruitmentOwnership<T extends Summary>(
  channel: Channel, rows: T[], reader?: Pick<Client, 'query'>,
): Promise<(T & { recruitment?: boolean; recruitmentAnswered?: boolean; recruitmentClosingAck?: boolean; recruitmentCustomerReview?: boolean; recruitmentContext?: boolean; jobAdReview?: true; jobAdFollowup?: true; jobAdFinished?: true; jobAdCorrection?: true; jobAdPrompt?: true })[]> {
  const targets = rows.flatMap((row, idx) => {
    const whatsapp = 'waId' in row
    if (whatsapp !== (channel === 'whatsapp')) return []
    const owner_id = whatsapp ? row.phoneNumberId : row.pageId
    const contact = whatsapp ? row.waId : row.customer?.id
    const business = businesses.find(b => (whatsapp ? b.phoneNumberId : b.pageId) === owner_id)
    const at = whatsapp ? row.lastMessageAt : row.updatedTime
    const incoming_at = row.lastFromCustomer && at && Number.isFinite(new Date(at).getTime()) ? at : null
    const inspect_opening=!!incoming_at && (applySource(row) || !!openingCue((whatsapp ? row.lastSnippet : row.snippet) ?? ''))
    return business && contact && /^\d{5,30}$/.test(contact)
      ? [{ idx, business: business.code, owner_id, contact, incoming_at, inspect_opening }] : []
  })
  if (!targets.length) return rows
  const connection = reader ? null : await connectInboxDatabase().catch(() => null)
  const db = reader ?? connection
  if (!db) return rows
  try {
    const result = await db.query<Event>(ownershipQuery(channel), [JSON.stringify(targets), channel, depth])
    const byRow = new Map<number, Event[]>()
    for (const event of result.rows) {
      const history = byRow.get(event.idx) ?? []
      history.push(event)
      byRow.set(event.idx, history)
    }
    // A pay question remains visible until the scanner has verified and
    // claimed the entire pair. Only a tracked provider reply can clear it.
    const payTargets=channel==='whatsapp' ? targets.flatMap(({idx,owner_id,contact})=>{
      const history=byRow.get(idx)
      if (!history || !matchesSnapshot(rows[idx],history)) return []
      const m=history[history[0].direction==='out'?1:0]
      return m?.direction==='in' && m.claimed && m.body && isDirectRiderPayQuestion(m.body)
        ? [{owner:owner_id,contact,id:m.id,body:m.body,created_at:m.created_at}] : []
    }) : []
    const pay=payTargets.length ? await verifiedRiderPayQuestions(db,payTargets,'display').catch(()=>new Set<string>()) : undefined
    // Optional legacy verification must not disturb ordinary inbox ownership.
    const extra = await answeredFollowUps(db, channel, rows, byRow).catch(() => new Set<number>())
    const finished = await finishedHints(db,rows,byRow).catch(()=>new Set<number>())
    return rows.map((row, idx) => {
      const history = byRow.get(idx)
      if (extra.has(idx)) return { ...row, recruitment: true, recruitmentAnswered: true }
      if (!history) return row
      const context=applicationContext(row,history)
      const explicit=explicitJobHint(row,history)
      if (context || !matchesSnapshot(row, history) || !verifiedExchange(history, channel === 'whatsapp',depth,pay)) {
        const visible=context ? {...row,recruitmentContext:true} : row
        if (explicit) return {...visible,...explicit}
        if (finished.has(idx)) return {...visible,jobAdFinished:true as const}
        const opening=privateOpeningHint(row,history)
        if (opening?.jobAdFollowup) return {...visible,...opening}
        if (channel !== 'whatsapp') return {...visible,...(opening ?? capturedJobHint(row,history))}
        const list = latestJobExchange(row, history)
        if (list === 'followup') return {...visible, jobAdFollowup:true as const}
        if (list === 'review') return {...visible, jobAdReview:true as const}
        if (!jobAdReview(row,history)) {
          if (applyReview(row,history)) return {...visible,jobAdReview:true as const}
          return {...visible,...(opening ?? capturedJobHint(row,history))}
        }
        const last=history[0]
        return last.application_event && last.kind==='text' && last.original && clearJobFollowup(last.body??'')
          ? {...visible,jobAdFollowup:true as const} : {...visible,jobAdReview:true as const}
      }
      if (customerReview(history)) {
        // This second proof is only for a verified Apply now prompt. A
        // purchase or conflicting customer hint must stay with customers.
        const prompt = capturedJobHint(row,history) && isRecruitmentApplyPrompt(history[0].body??'')
        return { ...row, recruitment: true, recruitmentCustomerReview: true,
          ...(prompt ? { jobAdReview:true as const, jobAdPrompt:true as const } : {}) }
      }
      // The exchange is answered even when its final message is a verified
      // acknowledgement. Keep the actual sender and direction intact.
      const closed = closingThanks(channel, history)
      return { ...row, recruitment: true, ...explicit, ...(!closed && finished.has(idx) ? {jobAdFinished:true as const} : {}),
        ...(closed || answered(channel, history) ? { recruitmentAnswered: true } : {}),
        ...(closed ? { recruitmentClosingAck: true } : {}) }
    })
  } catch {
    // The optional recruitment schema, query or summary can be unavailable.
    // A missing hint must never hide messages or prevent loading the inbox.
    return rows
  } finally {
    await connection?.end().catch(() => {})
  }
}
