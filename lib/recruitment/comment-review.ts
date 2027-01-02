import 'server-only'
import type { Client } from 'pg'
import { fbGet, fbWrite } from '@/lib/facebook/graph'
import { getInboxPage, sendPrivateReply } from '@/lib/facebook/messages'
import type { FbPage } from '@/lib/facebook/pages'
import { metaPausedUntil } from '@/lib/facebook/rate-pause'
import { AI_AGENT_BUSINESSES, AI_AGENT_EMAIL, type AgentConfig, type BusinessCode } from '@/lib/inbox-ai-agent/contract'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { identifyJobComments } from './job-comments'
import { HOURLY_REPLY_LIMIT } from './pending'
import { interviewLanguage } from './questions'
import { isDirectRiderApplication, isRecruitmentApplyPrompt, recruitmentGreetingLanguage } from './routing'

type Options = {
  configs: Record<BusinessCode, AgentConfig>
  identity: string
  businesses: BusinessCode[]
  limit: number
  deadline: number
  remaining: Map<BusinessCode, number>
}
type Outcome = { business: BusinessCode, status: 'sent' | 'uncertain' }
type Comment = {
  prior_id: string | null, prior_version: string | null,
  business: BusinessCode, page_id: string, comment_id: string, author_id: string, post_id: string,
  message: string, created_time: Date, ad_id: string | null, product: string | null, ad_ids: string[], proof: string
}

const GRAPH = 'https://graph.facebook.com/v21.0'
const pointer = 'Sent you a message! Please check your inbox.'
const privateQuestion = {
  en: 'Thanks for your interest in delivery work. To apply, reply “I want to apply as a delivery rider” or send your question about the role.',
  fr: 'Merci pour votre intérêt pour le travail de livraison. Pour postuler, répondez « Je souhaite travailler comme livreur » ou posez votre question sur le poste.',
  mfe: 'Mersi pou ou lintere pou travay livrezon. Pou aplike, reponn « Mo anvi vinn livreur » ouswa poz ou kestion lor sa travay-la.',
}

// A Lead Desk hint alone cannot authorise an outbound message. Require both
// the registered source (checked in SQL) and a complete, positive response.
function question(c: Comment) {
  const text = c.message
  if (!text || text.length > 160 || /[^a-zàâäçéèêëîïôöùûüÿ '’.,?!\u00a0\u202f-]/i.test(text.normalize('NFC'))) return null
  const [hint] = identifyJobComments([{
    pageId: c.page_id, postId: c.post_id, adId: c.ad_id, product: c.product,
    createdTime: c.created_time.toISOString(), fromPage: false, replies: [], message: text,
  }], c.ad_ids)
  if (!hint.jobAdComment) return null
  const s = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim()
    .replace(/^(?:hi|hello|hey|bonjour|bonsoir|bonzour|bonzur|salut) /, '')
    .replace(/^(?:please|pls|plz|svp) /, '').replace(/ (?:please|pls|plz|thanks|thks|thank you|merci|svp)$/, '')
  if (!isDirectRiderApplication(text) && !isRecruitmentApplyPrompt(text) && !recruitmentGreetingLanguage(text) &&
      !/^(?:(?:can|could|may) i (?:get|have) |puis je avoir )?(?:more |plus de )?(?:details?|info(?:rmation)?s?|renseignements?)$/.test(s) &&
      !/^(?:i am |am |i m |im )?interested(?: (?:more )?(?:details?|info)| (?:and )?i have my (?:own )?(?:car|van|bike|motorcycle|scooter|motorbike))?$/.test(s) &&
      !/^(?:inbox(?: me)? (?:i )?have (?:my )?own (?:car|van|motorbike|motorcycle|moto|scooter|vehicle|bike)|(?:there )?(?:please |kindly )?inbox (?:me )?(?:your|the) (?:work )?conditions)$/.test(s) &&
      !/^(?:interesting i have my (?:own )?(?:car|motorcycle|motorbike|scooter|van|vehicle|bike)|bonjou ?r j ?ai ma (?:moto|noto))$/.test(s) &&
      !/^(?:is part time avaible|i m interessted)$/.test(s) &&
      !/^(?:i want to apply(?: for a job)?|how (?:can|do) i apply|(?:is )?(?:part|full) ?time(?: work)?(?: possible| available| only)?)$/.test(s) &&
      !/^(?:mo (?:anvi|le) vinn? (?:enn )?(?:livreur|rider|contractor)|je (?:veux|souhaite) travailler comme livreur)$/.test(s) &&
      !/^(?:(?:i am |i m )?interested (?:for|in)|i want to (?:be|apply as)|can i apply as) (?:a )?(?:delivery )?contractor$/.test(s)) return null
  return privateQuestion[/^bonjou ?r j ?ai ma (?:moto|noto)$/.test(s) ? 'fr' : interviewLanguage(text, '')]
}

// A Sales routing hold is evidence of no send only for the two exact
// pre-send branches in runtime.ts. Preserve the earlier decision in full.
// The separate private review may have stamped a public-only disposition.
const untouchedHold = `
  h.channel='comment' and h.business=s.business and h.inbound_at=c.created_time and h.customer_text=btrim(c.message)
  and h.decision='held' and h.created_at>=h.inbound_at and h.decided_at between h.created_at and clock_timestamp()-interval '2 minutes'
  and h.provider_message_id is null and h.audit_id is null and h."order" is null and h.delivery_id is null
  and h.followup is null and h.flagged_at is null and h.flagged_by is null and h.flag_note is null
  and to_jsonb(h) @> '{"retry_requested_at":null,"retry_requested_by":null}'::jsonb
  and (h.assist->'heldReview' is null or (
    h.assist->'heldReview' @> '{"status":"protected","reason":"public"}'::jsonb
    and (h.assist#>'{heldReview,version}' is null or h.assist#>'{heldReview,version}'='2'::jsonb)
    and (h.assist->'heldReview')-array['at','status','reason','version']='{}'::jsonb))
  and (
    (h.reason='agent_has_it' and h.reply_text is null
      and h.reason_detail='Recruitment enquiry. Review it separately from sales and check any customer request with Lead Desk.'
      and (h.assist is null or h.assist-'heldReview'='{}'::jsonb))
    or (h.reason='sales_offer_unverified' and length(btrim(h.reply_text))>0 and
      (h.reason_detail in ('No exact active-ad product could be identified for this enquiry.',
        'No exact active-ad product was established for this enquiry.')
        or h.reason_detail like 'The customer named “%”, but it does not identify one catalogue product.')
      and h.assist->>'intent' in ('other','price_enquiry')
      and h.assist @> '{"afterSales":false,"readyToOrder":false,"specGap":false,"error":null,"notice":null,"code":null}'::jsonb
      and h.assist-array['afterSales','readyToOrder','specGap','error','notice','code','intent','order','servedBy',
        'missing','unmatched','heldReview']='{}'::jsonb
      and h.assist#>>'{unmatched,locality}' is null
      and (h.assist->'order'='null'::jsonb or (
        h.assist->'order' @> '{"salesType":"sale","contact1":"","contact2":"","region":"","productId":null,
          "productName":"","amount":0,"notes":"","qty":1}'::jsonb
        and (h.assist->'order')-array['salesType','customerName','contact1','contact2','region','productId',
          'productName','amount','qty','deliveryDate','notes']='{}'::jsonb)))
  )`

// Business Suite sometimes copies the original comment into a new chat.
// Only disregard the complete two-row Graph history. A live webhook,
// another message, or a change to either row invalidates this exception.
// The confirmed private receipt can appear as an echo during the note check.
const privateHistory = `
  with recent as materialized (
    select m.mid,m.body,m.created_at,m.xmin::text as version,
      coalesce(m.direction='in' and m.is_echo is false and m.app_id is null
        and m.mid<>'' and m.mid not like 'local-%'
        and m.created_at between c.created_time and clock_timestamp()
        and m.created_at=date_trunc('milliseconds',m.created_at)
        and m.raw#>>'{_akmez_history,source}'='meta_graph'
        and coalesce(m.raw#>>'{_akmez_history,liveWebhookSeen}','false')='false'
        and coalesce(m.raw#>>'{_akmez_history,attachmentsTruncated}','false')='false'
        and (m.raw-array['_akmez_history','message'])='{}'::jsonb
        and (m.raw->'message')-array['id','from','message','created_time','attachments']='{}'::jsonb
        and m.raw#>>'{message,id}'=m.mid and m.raw#>>'{message,from,id}'=c.author_id
        and m.raw#>>'{message,message}'=m.body
        and replace(m.raw#>>'{message,created_time}','+0000','Z') in (
          to_char(m.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          case when m.created_at=date_trunc('second',m.created_at)
            then to_char(m.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') end)
        and coalesce(m.attachments::jsonb,'null'::jsonb) in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb)
        and coalesce(m.raw#>'{message,attachments}','null'::jsonb) in ('null'::jsonb,'[]'::jsonb,'{"data":[]}'::jsonb),
        false) as intact
    from public.messenger_messages m where m.page_id=c.page_id and m.psid=c.author_id
      and (m.mid=$5::text and m.direction='out' and m.created_at>=c.created_time
        and m.body=(select reply_text from public.inbox_ai_agent_actions where id=$6 and provider_message_id=$5)) is not true
    order by m.created_at desc limit 3
  )
  select array_agg(mid||':'||version order by mid) as versions,
    count(*)=0 or (count(created_at)=count(*) and max(created_at)<=clock_timestamp()-interval '24 hours')
    or (count(*)=2 and bool_and(intact) and exists (
      select from recent opener join recent mirror on opener.mid<>mirror.mid
      where mirror.body=c.message and mirror.created_at>opener.created_at
        and mirror.created_at<=opener.created_at+interval '60 seconds'
        and opener.body ~ ('^Facebook created this chat because [^[:cntrl:]/?&:]+ commented on your post[.][[:space:]]+'
          ||'https://(www[.])?facebook[.]com/permalink[.]php[?]story_fbid=(pfbid[A-Za-z0-9]+|[0-9]+)'
          ||'&id=[0-9]+&comment_id=[0-9]+$')
        and (opener.body like '%?story_fbid=pfbid%' or
          substring(opener.body from '[?]story_fbid=([0-9]+)&')=split_part(c.post_id,'_',2))
        and split_part(opener.body,'&id=',2)=c.page_id||'&comment_id='||split_part(c.comment_id,'_',2)
    )) as safe
  from recent`

// Use one set of conditions for selection, reservation and the optional
// public note. Every failed check has a code-only category for diagnostics.
const inspected = `
  select s.business,c.comment_id,c.page_id,c.author_id,c.post_id,c.message,c.created_time,c.updated_at,
    coalesce(c.ad_id,ad.ad_id) as ad_id,coalesce(c.product,ad.product) as product,ad.ad_id as linked_ad,
    r.settings->'adIds' as ad_ids,r.mode_since,g.updated_at as config_at,
    h.id::text as prior_id,h.xmin::text as prior_version,history.versions as private_versions,
    case
      when not exists (select from public.profiles where id=$3 and approved is true and role='marketing_agent' and email=$4)
        then 'identity'
      when (g.mode='live' and g.killed_at is null and g.channels @> '{"comment":true}'::jsonb
        and r.settings @> '{"mode":"automatic","intake":"open","collect":true,"faq":true}'::jsonb
        and jsonb_typeof(r.settings->'adIds')='array') is not true then 'controls'
      when (c.created_time>r.mode_since and c.created_time between clock_timestamp()-interval '23 hours 59 minutes'
        and clock_timestamp()-interval '30 seconds') is not true then 'window'
      when (c.author_id ~ '^[0-9]{5,30}$' and c.author_id<>c.page_id
        and c.post_id ~ ('^'||c.page_id||'_[0-9]{5,40}$')
        and c.comment_id ~ ('^'||split_part(c.post_id,'_',2)||'_[0-9]{5,40}$')
        and coalesce(c.raw#>>'{value,verb}',c.raw->>'verb','add')='add') is not true then 'original'
      when (c.product_id is null and ad.product_id is null and (c.ad_id is null or c.ad_id=ad.ad_id)
        and (c.product is null or ad.product is null or c.product=ad.product)
        and ((r.settings->'adIds') ? split_part(c.post_id,'_',2)
          or (ad.ad_id ~ '^[0-9]+$' and (r.settings->'adIds') ? ad.ad_id))) is not true then 'link'
      when exists (select from public.page_comments q where q.parent_id=c.comment_id)
        or exists (select from public.page_comments q where q.page_id=c.page_id and q.author_id=c.author_id
          and q.comment_id<>c.comment_id and q.created_time>clock_timestamp()-interval '24 hours') then 'other_comment'
      when exists (select from recruitment.applicants where channel='messenger' and business=s.business and contact=c.author_id)
        or history.safe is not true then 'private_thread'
      when exists (select from public.inbox_ai_agent_thread_controls where thread_key=any(k.keys) and paused)
        or exists (select from public.inbox_thread_marks where thread_key=any(k.keys))
        or exists (select from public.inbox_thread_stars where thread_key=any(k.keys))
        or exists (select from public.inbox_ai_agent_presence where thread_key=any(k.keys)
          and seen_at>=clock_timestamp()-greatest(2,g.hands_off_minutes)*interval '1 minute')
        or exists (select from public.agent_activity_events where thread_key=any(k.keys)
          and created_at>=least(c.created_time,clock_timestamp()-g.hands_off_minutes*interval '1 minute')) then 'staff'
      when exists (select from public.inbox_reply_audits where thread_key=any(k.keys)
          and (thread_key='comment:'||c.comment_id or created_at>=c.created_time))
        or exists (select from public.inbox_ai_agent_actions a where a.thread_key=any(k.keys)
          and (a.thread_key='comment:'||c.comment_id or a.created_at>=c.created_time)
          and a.id is distinct from $6::bigint and a.id is distinct from h.id) then 'other_activity'
      when h.id is not null and (${untouchedHold}) is not true then 'protected_action'
    end as blocked
  from public.page_comments c
  join jsonb_to_recordset($1::jsonb) s(business text,page_id text) on s.page_id=c.page_id
  join public.inbox_ai_agent_config g on g.business=s.business
  join recruitment.control r on r.singleton
  left join public.page_post_ads ad on ad.post_id=c.post_id
  left join public.inbox_ai_agent_actions h on $6::bigint is null
    and h.thread_key='comment:'||c.comment_id and h.inbound_message_id=c.comment_id
  cross join lateral (${privateHistory}) history
  cross join lateral (select array['comment:'||c.comment_id,'messenger:'||c.page_id||':'||c.author_id] as keys) k
  where ($2::text is null or c.comment_id=$2)
    and c.created_time>=clock_timestamp()-interval '24 hours' and c.platform='facebook'
    and c.parent_id is null and not c.is_hidden and not c.is_deleted and not c.from_page and c.replied_at is null
    and ((r.settings->'adIds') ? split_part(c.post_id,'_',2)
      or (r.settings->'adIds') ? c.ad_id or (r.settings->'adIds') ? ad.ad_id)
`

// The claim changes the prior action. Compare the source independently
// so the post-send check can bind the new reservation by its own id.
const sourceProof = "(to_jsonb(e)-array['prior_id','prior_version'])::text"
const eligible = `select * from (${inspected}) candidates where blocked is null`

const caps = `
  select from public.inbox_ai_agent_config cfg where cfg.business=e.business
    and (cfg.max_per_hour=0 or cfg.max_per_hour>(select count(*) from public.inbox_ai_agent_actions
      where business=e.business and reply_text is not null and created_at>clock_timestamp()-interval '1 hour'))
    and (cfg.max_per_day=0 or cfg.max_per_day>(select count(*) from public.inbox_ai_agent_actions
      where business=e.business and reply_text is not null and created_at>=date_trunc('day',clock_timestamp(),'Indian/Mauritius')))
    and $9::int>(select count(*) from recruitment.turns where claimed>clock_timestamp()-interval '1 hour')
      +(select count(*) from public.inbox_ai_agent_actions where channel='comment' and assist->>'jobComment'='true'
        and greatest(created_at,decided_at)>clock_timestamp()-interval '1 hour')`

type Native = {
  id?: string, message?: string, from?: { id?: string }, created_time?: string, is_hidden?: boolean,
  parent?: unknown, attachment?: unknown, can_reply_privately?: boolean, comment_count?: number
}
async function nativeBlock(page: FbPage, c: Comment, privateStep: boolean) {
  const fields = 'id,message,from{id},created_time,is_hidden,parent,attachment,can_reply_privately,comment_count'
  const data = await fbGet<Native>(GRAPH + '/' + c.comment_id + '?' + new URLSearchParams({ fields, access_token: page.access_token }),
    { cacheTtl: 0, staleWhenLimited: false, timeoutMs: 5000 })
  if (!data.id) return 'native_comment_missing'
  if (data.id !== c.comment_id) return 'native_comment_mismatch'
  if (!data.from?.id) return 'native_author_missing'
  if (data.from.id !== c.author_id) return 'native_author_mismatch'
  if (data.message !== c.message || Date.parse(data.created_time ?? '') !== c.created_time.getTime()) return 'native_changed'
  if (data.is_hidden !== false || data.parent != null || data.attachment != null || data.comment_count !== 0) return 'native_context'
  return privateStep && data.can_reply_privately !== true ? 'private_unavailable' : null
}

// Never keep a transaction open across Graph. A reservation is immediately
// non-retryable, even if the worker dies before receiving either receipt.
async function claim(db: Client, args: unknown[], c: Comment, text: string, deadline: number) {
  await db.query('begin')
  try {
    await db.query("set local lock_timeout='2s'")
    await db.query('select from recruitment.control where singleton for update')
    await db.query('select from public.inbox_ai_agent_config where business=$1 for update', [c.business])
    const reserve = c.prior_id === null ? `
      insert into public.inbox_ai_agent_actions(business,channel,thread_key,inbound_message_id,inbound_at,customer_text,
        decision,reason,reason_detail,reply_text,assist,decided_at)
      select e.business,'comment','comment:'||e.comment_id,e.comment_id,e.created_time,e.message,
        'held','send_unavailable','Job comment reserved. Check delivery before any follow-up.',$8,'{"jobComment":true}',clock_timestamp()
      from ready e where e.prior_id is null
      on conflict (thread_key,inbound_message_id) do nothing returning id` : `
      update public.inbox_ai_agent_actions a set
        reason='send_unavailable',reason_detail='Job comment reserved. Check delivery before any follow-up.',
        reply_text=$8,decided_at=clock_timestamp(),
        assist=jsonb_build_object('jobComment',true,'originalHold',jsonb_build_object(
          'decision',a.decision,'reason',a.reason,'detail',a.reason_detail,'decidedAt',a.decided_at,
          'replyText',a.reply_text,'assist',a.assist))
      from ready e where e.prior_id=$11 and e.prior_version=$12
        and a.id=e.prior_id::bigint and a.xmin::text=e.prior_version
      returning a.id`
    const result = await db.query(`with eligible as (${eligible}), ready as (
        select * from eligible e where ${sourceProof}=$7 and exists (${caps})
          and clock_timestamp()<to_timestamp($10::double precision/1000)
      ) ${reserve}`, [...args,null,null,c.proof,text,HOURLY_REPLY_LIMIT,deadline,
        ...(c.prior_id === null ? [] : [c.prior_id,c.prior_version])])
    await db.query('commit')
    return result.rows[0]?.id as string | undefined
  } catch (e) {
    await db.query('rollback').catch(() => {})
    throw e
  }
}

async function deliver(db: Client, args: unknown[], c: Comment, page: FbPage, text: string, id: string, deadline: number): Promise<Outcome['status']> {
  if (Date.now() >= deadline) return 'uncertain'
  const sent = await sendPrivateReply(page, c.comment_id, text)
  if (sent.ok !== true || !sent.messageId?.trim()) return 'uncertain'
  const receipt = await db.query(`update public.inbox_ai_agent_actions set provider_message_id=$2,
      reason_detail='Private job reply sent. Check the public inbox note before replying.'
    where id=$1 and decision='held' and reason='send_unavailable' and provider_message_id is null returning id`, [id,sent.messageId])
  if (receipt.rows.length !== 1) return 'uncertain'

  // The normal comments endpoint falls back to public sales instructions
  // when private delivery is blocked. Never use that fallback for hiring.
  let note: string | null = null
  try {
    if (Date.now() < deadline && !await nativeBlock(page,c,false)) {
      const check = await db.query(`with eligible as (${eligible}) select from eligible e
        join public.inbox_ai_agent_actions a on a.thread_key='comment:'||e.comment_id
        where ${sourceProof}=$7 and a.id=$6 and a.provider_message_id=$5 and a.flagged_at is null
          and a.decision='held' and a.reason='send_unavailable'`, [...args,sent.messageId,id,c.proof])
      if (check.rows.length === 1 && Date.now() < deadline) {
        const reply = await fbWrite<{ id?: string }>(GRAPH + '/' + c.comment_id + '/comments', {
          retries: 0, body: new URLSearchParams({ message: pointer, access_token: page.access_token }),
        })
        note = reply.id?.trim() || null
      }
    }
  } catch { /* Keep the confirmed private delivery. Never retry the public note. */ }
  const saved = await db.query(`with original as (
      select * from public.inbox_ai_agent_actions where id=$1 and provider_message_id=$2 and decision='held' and audit_id is null
    ), audit as (
      insert into public.inbox_reply_audits(user_id,channel,thread_key,business,customer_text,ai_draft,sent_text,origin,similarity)
      select $3,channel,thread_key,business,customer_text,reply_text,reply_text,'ai',100 from original returning id
    ), activity as (
      insert into public.agent_activity_events(user_id,kind,channel,thread_key)
      select $3,'inbox_reply',channel,thread_key from original
    ), answered as (
      update public.page_comments c set replied_at=clock_timestamp(),updated_at=clock_timestamp() from original a
      where c.comment_id=a.inbound_message_id and btrim(c.message)=btrim(a.customer_text) and c.created_time=a.inbound_at
        and c.replied_at is null and not exists (select from public.page_comments q where q.parent_id=c.comment_id and not q.from_page)
    )
    update public.inbox_ai_agent_actions a set audit_id=audit.id,decided_at=clock_timestamp(),
      decision=case when $4::text is null then 'held' else 'sent' end,
      reason=case when $4::text is null then a.reason end,reason_detail=case when $4::text is null then a.reason_detail end,
      assist=a.assist||jsonb_build_object('publicNoteId',$4::text)
    from audit where a.id=$1 returning a.id`, [id,sent.messageId,args[2],note])
  return saved.rows.length === 1 && note ? 'sent' : 'uncertain'
}

export async function reviewJobComments(options: Options): Promise<Outcome[]> {
  const { configs, identity, businesses, limit, deadline } = options
  const outcomes: Outcome[] = []
  const remaining = new Map(options.remaining)
  if (process.env.VERCEL_ENV !== 'production' || !identity || !Number.isInteger(limit) || limit < 1 ||
      !Number.isFinite(deadline) || Date.now() >= deadline) return outcomes
  const scopes = AI_AGENT_BUSINESSES.filter(({ code }) => businesses.includes(code) && (remaining.get(code) ?? 0) > 0 &&
    configs[code]?.mode === 'live' && !configs[code].killedAt && configs[code].channels.comment).map(b => ({ business: b.code, page_id: b.pageId }))
  if (!scopes.length || await metaPausedUntil()) return outcomes
  const db = await connectInboxDatabase()
  try {
    const scope = JSON.stringify(scopes)
    // Rotate by the native-read budget each minute, including when all
    // four current candidates fail live verification.
    const queue = await db.query<Comment & { blocks: Record<string, number> | null }>(`
      with inspected as materialized (${inspected}), numbered as (
        select e.*,${sourceProof} as proof,row_number() over(order by created_time desc,comment_id) as pos,
          count(*) over() as total from inspected e where blocked is null
      ), reasons as (select blocked,count(*)::int as n from inspected where blocked is not null group by blocked)
      select batch.*,stats.blocks from (select jsonb_object_agg(blocked,n) as blocks from reasons) stats
      left join (select * from numbered
        order by (pos+4*floor(extract(epoch from statement_timestamp())/60)::bigint)%total limit 24) batch on true`,
      [scope,null,identity,AI_AGENT_EMAIL,null,null])
    const blocked = queue.rows[0]?.blocks ?? {}
    const count = (reason: string) => { blocked[reason] = (blocked[reason] ?? 0) + 1 }
    let checked = 0
    for (const c of queue.rows) {
      if (!c.comment_id || outcomes.length >= Math.min(2,limit) || checked >= 4 || Date.now() >= deadline) break
      const left = remaining.get(c.business) ?? 0
      const text = question(c)
      if (!text || left <= 0) { count(text ? 'capacity' : 'wording'); continue }
      checked++
      const args = [scope,c.comment_id,identity,AI_AGENT_EMAIL]
      let page: FbPage | null
      try {
        page = await getInboxPage(c.page_id)
        if (!page || page.id !== c.page_id || !page.access_token) { count('page'); continue }
        const reason = await nativeBlock(page,c,true)
        if (reason) { count(reason); continue }
      } catch {
        count('graph_read')
        if (await metaPausedUntil()) break
        continue
      }
      try {
        const id = await claim(db,args,c,text,deadline)
        if (!id) { count('changed_or_capped'); continue }
        remaining.set(c.business,left-1)
        const status = await deliver(db,args,c,page,text,id,deadline).catch(() => 'uncertain' as const)
        outcomes.push({ business:c.business,status })
        if (status === 'uncertain') { count('uncertain'); break }
      } catch { count('reservation_error'); break }
    }
    if (Object.keys(blocked).length) console.info('[ai-agent] Job comment review', { checked, attempts:outcomes.length, blocked })
    return outcomes
  } finally { await db.end().catch(() => {}) }
}
