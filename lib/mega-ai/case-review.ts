import 'server-only'
import type { Client } from 'pg'
import { actorFor, readDesk, transaction } from '@/lib/recruitment/store'
import type { Applicant, Desk } from '@/lib/recruitment/contract'
import { HOLD_LABELS, HOLD_REASONS, type HoldReason } from '@/lib/inbox-ai-agent/contract'
import { reasons, status } from './applicant-reasons'
import { ledgerOnly, salesCases, type SalesCase } from './sales-cases'
import { salesSummary } from './sales'
import { clarifyRider } from '@/lib/recruitment/rider-intent'

type State=SalesCase['state']|'eligible'|'paused'
type Suggestion={title:string,next:string}
export type Check={
  area:'Sales'|'Recruitment',id:string,business:string,channel:string,at:string,
  reason:string,detail:string,state:State,plan:string,href:string
  automatic:'eligible'|'blocked'|'held'|'unknown'|'unrecorded'|'waiting'|'protected'|'reserved'
  checkedAt?:string
  checkReason?:string
}
export type Plan=Suggestion & {key:string,area:Check['area'],total:number,threads:number}
type Classified={row:Check,suggestion:Suggestion,thread:string}

const actions:Record<HoldReason|'other',Suggestion>={
  agent_has_it:{title:'Preserve staff ownership',next:'Wait for the current owner to finish or release this conversation.'},
  paused_by_agent:{title:'Keep the pause in place',next:'Check the reason for the pause before returning control to automation.'},
  complaint_or_after_sales:{title:'Keep support separate from sales',next:'Check the order and the complaint together. A fresh sales pitch could make this worse.'},
  open_order_change:{title:'Verify the existing order',next:'Compare the order with the latest request before changing quantities, address or delivery.'},
  product_unmatched:{title:'Identify the exact product',next:'Check the original ad, product name and any photo. Ask for the exact item if the evidence conflicts.'},
  sales_offer_unverified:{title:'Check the exact offer',next:'Match the ad and catalogue item, pack size and price before quoting. Never infer a free item.'},
  locality_unmatched:{title:'Confirm the delivery point',next:'Compare the requested area with any shared location. A landmark alone cannot confirm the doorstep.'},
  unpriced:{title:'Verify the selling price',next:'Check the current catalogue price for the exact product and pack. Keep zero or missing prices on hold.'},
  spec_question:{title:'Check the product specification',next:'Answer only from verified details for the exact product.'},
  attachment_unread:{title:'Check what the customer shared',next:'Match the original attachment to the enquiry. A product ad alone cannot identify a photo or verify a pin.'},
  no_draft:{title:'Check reply generation',next:'Leave eligible service failures to the existing retry process. Confirm no message went out before trying again.'},
  standby_model:{title:'Verify a main model draft',next:'The existing retry process checks eligible outages. Never send a standby order confirmation.'},
  confirmation_incomplete:{title:'Identify missing order details',next:'Ask only for the missing details. Do not confirm an incomplete order.'},
  orders_off:{title:'Keep automatic ordering off',next:'Check the business settings. Never change ordering permissions from a held chat.'},
  order_create_failed:{title:'Reconcile the order record',next:'Check for an order already created before another attempt or confirmation.'},
  order_amend_failed:{title:'Check the existing delivery',next:'Compare dispatch status and the rider sheet before any change. Avoid creating another order.'},
  window_closed:{title:'Wait for a new message',next:'The channel reply window is closed.'},
  send_unavailable:{title:'Check channel availability',next:'Verify the sender and delivery status before a retry.'},
  reply_rejected:{title:'Compare the draft with the safety check',next:'Check for unsupported promises and missing details. Never bypass a failed reply check.'},
  other:{title:'Verify the original decision',next:'Keep the case visible until its source and reason can be verified.'},
}
const offers:Record<string,Suggestion>={
  missing_product:{title:'Ask which product they mean',next:'The Sales worker checks for an unambiguous first enquiry and a safe clarification. It must verify no product, order, ad or prior response before sending.'},
  ad_link:{title:'Check the ad and product link',next:'Verify the page and product for the original ad or post, including any linked offer.'},
  price:{title:'Verify the offer total',next:'Check the current price for the exact product, pack and quantity before quoting.'},
  quantity:{title:'Check pieces and packs',next:'Compare the requested pieces with the offer size, including any free units.'},
  catalogue:{title:'Verify the catalogue item',next:'Check that the exact product is active and still matches the advertised item.'},
  product_conflict:{title:'Resolve conflicting product evidence',next:'Compare the selected product with the enquiry and confirm which item the customer wants.'},
  order_conflict:{title:'Check the order against the offer',next:'Confirm the existing order and the exact offer before making a change.'},
}
const stops={
  later_reply:{title:'Check the later reply',next:'A later outbound message exists. Check what it answered before following up. Delivery and resolution are separate checks.'},
  newer:{title:'Use the newer message',next:'Review the latest exchange together. Do not send a second reply to an earlier message.'},
  uncertain:{title:'Verify delivery before any retry',next:'Compare the original send with the channel receipt. An uncertain send must never be replayed automatically.'},
  closed:{title:'Respect the reply window',next:'Wait for a fresh enquiry before a new automatic reply.'},
  protected:{title:'Keep the conversation protected',next:'Leave any takeover, pause, opt-out, existing order or mixed request in place.'},
  unverified:{title:'Check the original channel record',next:'Verify missing, edited or ambiguous history. No automatic action on the incomplete evidence.'},
}
// A verified correction from the person takes priority over the old
// internal hold reason. Keep both visible and never infer a send.
const safeguards:Record<NonNullable<SalesCase['signal']>,Suggestion>={
  job:{title:'Keep the job enquiry out of Sales',next:'Check the original exchange in Recruitment. Only a verified application can receive a job follow-up.'},
  declined:{title:'Stop the sales follow-up',next:'Respect the refusal. Check for a pending order before taking any separate cancellation action.'},
  stop:{title:'Respect the request to stop contact',next:'Do not follow up. Keep any existing contact restrictions in place.'},
  mixed:{title:'Separate the job and customer requests',next:'Check both parts together. Preserve the customer issue and avoid an automatic pitch or invitation.'},
  support:{title:'Check the delivery or product problem',next:'Check the customer’s existing order and previous replies before giving support.'},
}
const skipReasons={
  other_turn:'The chat moved on to another message.',manual:'Staff control or a manual restriction applies.',
  order:'An existing order needs attention.',recruitment:'Recruitment must handle this enquiry.',
  unsafe:'No safe automatic reply could be verified.',history:'The conversation history needs verification.',
  public:'Only private messages qualify.',closed:'The reply window has closed.',
  prior_reply:'A prior reply prevents another send.',uncertain:'Check the previous send before any retry.',
}
const waitReasons={
  capacity:'Waiting for available capacity.',busy:'The chat was busy at the last check.',
  verification:'The last check could not verify the conversation.',
}
const clarification={
  product:'Product question',locality:'Delivery area question',attachment:'Attachment question',
  interest:'Interest question',topic:'Product or delivery work question',price:'Verified unit price',
}
type Review=Pick<Check,'automatic'|'checkedAt'|'checkReason'>
type Reviews={byId:Map<string,Review>,sent:number,comments?:{privateSent:number,notes:number,unconfirmed:number}}

// Keep only fixed explanations and normalized timestamps. A reservation
// never confirms a send, even if the channel shows later activity.
export async function salesReviews(db:Client,end?:Date):Promise<Reviews> {
  const {rows}=await db.query<{id:string,decision:string,status:string,reason:string,at:string,confirmed:boolean}>(`
    select id::text,decision,assist#>>'{heldReview,status}' as status,assist#>>'{heldReview,reason}' as reason,
      assist#>>'{heldReview,at}' as at,decision='sent' and audit_id is not null as confirmed
    from public.inbox_ai_agent_actions
    cross join (select least(now(),coalesce($1::timestamptz,now())) as until) bounds
    where channel in ('messenger','whatsapp') and created_at between until-interval '24 hours' and until
      and assist ? 'heldReview'`,[end??null])
  const byId=new Map<string,Review>()
  let sent=0
  for(const row of rows) {
    const {id,status,reason,at}=row
    const reasons:Record<string,string>|null=status==='protected'?skipReasons:status==='waiting'?waitReasons:
      status==='reserved'||status==='sent'?clarification:null
    if (!reasons || !Object.hasOwn(reasons,reason) || !Number.isFinite(Date.parse(at))) {
      byId.set(id,{automatic:'unknown'})
      continue
    }
    if (status==='sent' && row.decision==='sent' && row.confirmed) sent++
    if (row.decision!=='held') continue
    if (status==='sent') byId.set(id,{automatic:'unknown'})
    else if (status==='protected'||status==='waiting'||status==='reserved') byId.set(id,{
      automatic:status,checkedAt:new Date(at).toISOString(),checkReason:reasons[reason],
    })
  }
  const {rows:[counts]}=await db.query<{private_sent:number,notes:number,unconfirmed:number}>(`
    select count(*) filter(where provider_message_id is not null)::int as private_sent,
      count(*) filter(where provider_message_id is not null and decision='sent' and audit_id is not null
        and assist->>'publicNoteId' is not null)::int as notes,
      count(*) filter(where provider_message_id is null)::int as unconfirmed
    from public.inbox_ai_agent_actions
    cross join (select least(now(),coalesce($1::timestamptz,now())) as until) bounds
    where channel='comment' and assist->>'jobComment'='true'
      and created_at between until-interval '24 hours' and until`,[end??null])
  const comments=counts && Number.isInteger(counts.private_sent)
    ? {privateSent:counts.private_sent,notes:counts.notes,unconfirmed:counts.unconfirmed}:undefined
  return {byId,sent,comments}
}

function sale(c:SalesCase,reviews:Reviews|null):Classified {
  const review:Review=reviews?.byId.get(c.id)??{automatic:reviews?'unrecorded':'unknown'}
  // An in-flight reservation can predate the channel receipt. Never
  // recommend a new question for that message while delivery is unclear.
  if (review.automatic==='reserved' && c.state!=='later_reply' && c.state!=='newer') {
    c={...c,state:'uncertain',detail:'A reply was reserved. Its send status still needs verification.'}
  }
  const reason=HOLD_REASONS.find(r=>r===c.reason)??'other'
  const issue=reason==='sales_offer_unverified' && c.issue && Object.hasOwn(offers,c.issue)?c.issue:null
  const evidence=c.state!=='waiting'?stops[c.state]:null
  const remedy=issue?offers[issue]:actions[reason]
  // The most recent channel evidence takes precedence over the original reason.
  const original=c.state==='waiting' || (c.state==='unverified' && reason==='attachment_unread') ||
    (c.state==='protected' && ['open_order_change','orders_off','order_create_failed','order_amend_failed',
      'complaint_or_after_sales','attachment_unread','paused_by_agent','agent_has_it'].includes(reason))
  const signal=c.state==='protected'?c.signal:undefined
  const suggestion=signal?safeguards[signal]:original?remedy:evidence??stops.unverified
  const label=reason==='other'?'Other reason':HOLD_LABELS[reason]
  return {thread:c.thread,suggestion,row:{
    area:'Sales',id:c.id,business:c.business,channel:c.channel,at:c.at,state:c.state,
    ...review,
    reason:signal?suggestion.title:issue?remedy.title:label,
    detail:signal?c.detail+' Original hold · '+label:c.detail,
    plan:signal?'wording-'+signal:'sales-'+(original?(issue??reason):c.state),
    href:'/dashboard/mega-ai?view=case&action='+encodeURIComponent(c.id),
  }}
}
function recruitment(a:Applicant,desk:Desk):Classified {
  const why=status(a,desk.settings.mode)??'unavailable'
  const state:State=why==='eligible'?'eligible':why==='delivery'?'uncertain':
    why==='closed'?'closed':why==='paused'?'paused':why==='protected'||why==='mixed'?'protected':'unverified'
  const [title,next]=why==='eligible'?['Recheck before replying','Recruitment can check the original conversation again if capacity allows. Eligibility alone does not confirm a send.']:reasons[why]
  const reason=why==='eligible'?'Eligible for another check':title
  return {thread:a.id,suggestion:{title,next},row:{
    area:'Recruitment',id:a.id,business:a.business,channel:a.channel,at:a.lastAt,state,reason,
    automatic:why==='eligible'?'eligible':a.reviewedWithoutReply?'held':why==='unavailable'?'unknown':'blocked',
    plan:'rider-'+why,detail:why==='eligible'?'The current application passes the first review.':
      (why==='scheduled'?'Keep the agreed visit and verify the follow-up question.':
       why==='delivery'?'A previous send failed or its outcome is unknown.':
       why==='closed'?'The window, application stage or message date prevents automatic continuation.':
       why==='protected'||why==='mixed'||why==='paused'?next:
       a.sourceCheck==='text'?'The message is verified, but the next step is unclear.':next),
    href:'/dashboard/storekeeper/recruitment?applicant='+encodeURIComponent(a.id),
  }}
}
export function classify(sales:SalesCase[],desk:Desk,reviews:Reviews|null=null) {
  const jobs=desk.applicants.filter(a=>a.channel!=='manual' && a.replyState==='review')
  const items=[...sales.map(c=>sale(c,reviews)),...jobs.map(a=>recruitment(a,desk))]
  const groups=new Map<string,Plan>(), distinct=new Map<string,Set<string>>()
  const seen=new Set<string>()
  const rows=items.map(({row,suggestion,thread})=>{
    const key=row.area+'-'+row.id
    if (seen.has(key)) throw Error('Duplicate review case')
    seen.add(key)
    const plan=groups.get(row.plan)??{...suggestion,key:row.plan,area:row.area,total:0,threads:0}
    const threads=distinct.get(row.plan)??new Set<string>()
    threads.add(thread)
    distinct.set(row.plan,threads)
    plan.total++
    plan.threads=threads.size
    groups.set(row.plan,plan)
    return row
  })
  const priority:Record<State,number>={eligible:0,waiting:1,uncertain:2,unverified:3,protected:4,paused:5,closed:6,newer:7,later_reply:8}
  rows.sort((a,b)=>priority[a.state]-priority[b.state] || Date.parse(b.at)-Date.parse(a.at) || a.id.localeCompare(b.id))
  const {background,capacity}=desk
  return {sales:sales.length,threads:new Set(sales.map(x=>x.thread)).size,applicants:jobs.length,
    reviewSent:reviews?.sent??null,commentReview:reviews?.comments??null,
    background:background?{enabled:background.enabled,lastScan:background.lastScan,queued:background.queued}:null,
    capacity:capacity?{used:capacity.used,limit:capacity.limit}:null,
    rows,plans:[...groups.values()].sort((a,b)=>b.total-a.total||a.key.localeCompare(b.key))}
}

export function period(value:unknown,now=Date.now()) {
  if (typeof value!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) return undefined
  const at=new Date(value)
  if (!Number.isFinite(+at) || +at>now || +at<now-48*3600000 || at.toISOString()!==value) return undefined
  return at
}

// Follow the same 24-hour cohort as the Sales list, even when opened
// from an earlier overview. Outcomes can change after the cohort ends.
export async function recoveries(db:Client,end?:Date) {
  const {rows:[counts]}=await db.query<{sent:number,other:number}>(`
    select count(*) filter(where decision='sent')::int as sent,
      count(*) filter(where decision is distinct from 'sent')::int as other
    from public.inbox_ai_agent_actions
    cross join (select least(now(),coalesce($1::timestamptz,now())) as until) bounds
    where channel in ('messenger','whatsapp') and assist->'productClarification'->>'originalReason'='sales_offer_unverified'
      and created_at between until-interval '24 hours' and until`,[end??null])
  return counts
}

// Count only a recorded Recruitment send for the very same Sales turn.
// A queue entry, a proposal and a channel delivery receipt are different.
export async function jobChecks(db:Client,end?:Date) {
  const {rows:[counts]}=await db.query<{sent:number,other:number}>(`
    with linked as (
      select (t.status='sent' and t.sent_at is not null and nullif(t.outbound_id,'') is not null
        and t.reply=$1) is true as confirmed
      from public.inbox_ai_agent_actions a
      join recruitment.turns t on t.channel=a.channel and t.inbound_id=a.inbound_message_id
        and t.received=a.inbound_at and t.body=a.customer_text
      join recruitment.applicants p on p.id=t.applicant_id and p.business=a.business and p.channel=a.channel
        and p.contact=split_part(a.thread_key,':',3)
      cross join (select least(now(),coalesce($2::timestamptz,now())) as until) bounds
      where a.channel='whatsapp' and a.decision='held' and a.reason='product_unmatched'
        and a.created_at between until-interval '24 hours' and until
        and (t.reply=$1 or t.reply is null)
    )
    select count(*) filter(where confirmed)::int as sent, count(*) filter(where not confirmed)::int as other from linked
  `,[clarifyRider,end??null])
  return counts
}

export async function reviewEveryCase(id:string,end?:Date) {
  return transaction(async db=>{
    const actor=await actorFor(db,id)
    if (actor.role!=='admin') throw Error('Admin required')
    const at=new Date().toISOString()
    let sales:SalesCase[], channelChecks=true
    await db.query('savepoint channel_check')
    try { sales=await salesCases(db,end) }
    catch (error) {
      await db.query('rollback to savepoint channel_check')
      const code=(error as {code?:string})?.code
      console.warn('[mega-ai] Sales channel check unavailable',typeof code==='string' && /^[0-9A-Z]{5}$/.test(code)?code:'unknown')
      channelChecks=false
      sales=await ledgerOnly(db,end)
    }
    if (!end && sales.length!==(await salesSummary(db)).held) throw Error('Incomplete sales coverage')
    const desk=await readDesk(db,actor)
    let reviews:Reviews|null=null
    await db.query('savepoint sales_reviews')
    try { reviews=await salesReviews(db,end) }
    catch { await db.query('rollback to savepoint sales_reviews') }
    const report=classify(sales,desk,reviews)
    let recovery:null|Awaited<ReturnType<typeof recoveries>>=null
    await db.query('savepoint clarification_count')
    try { recovery=await recoveries(db,end) }
    catch { await db.query('rollback to savepoint clarification_count') }
    let jobs:null|Awaited<ReturnType<typeof jobChecks>>=null
    await db.query('savepoint job_count')
    try { jobs=await jobChecks(db,end) }
    catch { await db.query('rollback to savepoint job_count') }
    return {...report,channelChecks,at,until:end?.toISOString()??at,recovery,jobs}
  },true)
}
export type CaseReport=Awaited<ReturnType<typeof reviewEveryCase>>
