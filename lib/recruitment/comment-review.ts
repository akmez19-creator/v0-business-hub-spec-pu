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
    .replace(/^(?:please|pls|plz|svp) /, '').replace(/ (?:please|pls|plz|thanks|thank you|merci|svp)$/, '')
  if (!isDirectRiderApplication(text) && !isRecruitmentApplyPrompt(text) && !recruitmentGreetingLanguage(text) &&
      !/^(?:(?:can|could|may) i (?:get|have) |puis je avoir )?(?:more |plus de )?(?:details?|info(?:rmation)?s?|renseignements?)$/.test(s) &&
      !/^(?:i am |am |i m |im )?interested(?: (?:more )?(?:details?|info)| (?:and )?i have my (?:own )?(?:car|van|bike|motorcycle|scooter|motorbike))?$/.test(s) &&
      !/^(?:i want to apply(?: for a job)?|how (?:can|do) i apply|(?:is )?(?:part|full) ?time(?: work)?(?: possible| available| only)?)$/.test(s) &&
      !/^(?:mo (?:anvi|le) vinn? (?:enn )?(?:livreur|rider|contractor)|je (?:veux|souhaite) travailler comme livreur)$/.test(s) &&
      !/^(?:(?:i am |i m )?interested (?:for|in)|i want to (?:be|apply as)|can i apply as) (?:a )?(?:delivery )?contractor$/.test(s)) return null
  return privateQuestion[interviewLanguage(text, '')]
}

// Use the identical source, controls and staff checks for selection, the
// atomic claim, and the optional public pointer. A cached ad label cannot
// substitute for a registered post or the current post-to-ad mapping.
const eligible = `
  select s.business,c.comment_id,c.page_id,c.author_id,c.post_id,c.message,c.created_time,c.updated_at,
    c.ad_id,coalesce(c.product,ad.product) as product,ad.ad_id as linked_ad,r.settings->'adIds' as ad_ids,r.mode_since,g.updated_at as config_at
  from public.page_comments c
  join jsonb_to_recordset($1::jsonb) s(business text,page_id text) on s.page_id=c.page_id
  join public.inbox_ai_agent_config g on g.business=s.business
  join recruitment.control r on r.singleton
  left join public.page_post_ads ad on ad.post_id=c.post_id
  cross join lateral (select array['comment:'||c.comment_id,'messenger:'||c.page_id||':'||c.author_id] as keys) k
  where ($2::text is null or c.comment_id=$2)
    and exists (select from public.profiles where id=$3 and approved is true and role='marketing_agent' and email=$4)
    and g.mode='live' and g.killed_at is null and g.channels @> '{"comment":true}'::jsonb
    and r.settings @> '{"mode":"automatic","intake":"open","collect":true,"faq":true}'::jsonb
    and jsonb_typeof(r.settings->'adIds')='array' and c.created_time>r.mode_since
    and c.created_time between clock_timestamp()-interval '23 hours 59 minutes' and clock_timestamp()-interval '30 seconds'
    and c.platform='facebook' and c.parent_id is null and not c.is_hidden and not c.is_deleted and not c.from_page
    and c.replied_at is null and c.product_id is null and ad.product_id is null
    and (c.ad_id is null or c.ad_id=ad.ad_id)
    and (c.product is null or ad.product is null or c.product=ad.product)
    and c.author_id ~ '^[0-9]{5,30}$' and c.author_id<>c.page_id
    and c.post_id ~ ('^'||c.page_id||'_[0-9]{5,40}$')
    and c.comment_id ~ ('^'||split_part(c.post_id,'_',2)||'_[0-9]{5,40}$')
    and coalesce(c.raw->>'verb','add')='add'
    and ((r.settings->'adIds') ? split_part(c.post_id,'_',2)
      or (c.ad_id=ad.ad_id and c.ad_id ~ '^[0-9]+$' and (r.settings->'adIds') ? c.ad_id))
    and not exists (select from public.page_comments q where q.parent_id=c.comment_id)
    and not exists (select from public.page_comments q where q.page_id=c.page_id and q.author_id=c.author_id
      and q.comment_id<>c.comment_id and q.created_time>clock_timestamp()-interval '24 hours')
    and not exists (select from recruitment.applicants where channel='messenger' and business=s.business and contact=c.author_id)
    and not exists (select from public.messenger_messages where page_id=c.page_id and psid=c.author_id
      and created_at>clock_timestamp()-interval '24 hours' and mid is distinct from $5::text)
    and not exists (select from public.inbox_ai_agent_thread_controls where thread_key=any(k.keys) and paused)
    and not exists (select from public.inbox_thread_marks where thread_key=any(k.keys))
    and not exists (select from public.inbox_thread_stars where thread_key=any(k.keys))
    and not exists (select from public.inbox_ai_agent_presence where thread_key=any(k.keys)
      and seen_at>=clock_timestamp()-greatest(2,g.hands_off_minutes)*interval '1 minute')
    and not exists (select from public.agent_activity_events where thread_key=any(k.keys)
      and created_at>=least(c.created_time,clock_timestamp()-g.hands_off_minutes*interval '1 minute'))
    and not exists (select from public.inbox_reply_audits where thread_key=any(k.keys) and created_at>=c.created_time)
    and not exists (select from public.inbox_ai_agent_actions a where a.thread_key=any(k.keys)
      and a.created_at>=c.created_time and a.id is distinct from $6::bigint)
`

const caps = `
  select from public.inbox_ai_agent_config cfg where cfg.business=e.business
    and (cfg.max_per_hour=0 or cfg.max_per_hour>(select count(*) from public.inbox_ai_agent_actions
      where business=e.business and reply_text is not null and created_at>clock_timestamp()-interval '1 hour'))
    and (cfg.max_per_day=0 or cfg.max_per_day>(select count(*) from public.inbox_ai_agent_actions
      where business=e.business and reply_text is not null and created_at>=date_trunc('day',clock_timestamp(),'Indian/Mauritius')))
    and $9::int>(select count(*) from recruitment.turns where claimed>clock_timestamp()-interval '1 hour')
      +(select count(*) from public.inbox_ai_agent_actions where channel='comment' and assist->>'jobComment'='true'
        and created_at>clock_timestamp()-interval '1 hour')`

type Native = {
  id?: string, message?: string, from?: { id?: string }, created_time?: string, is_hidden?: boolean,
  parent?: unknown, attachment?: unknown, can_reply_privately?: boolean, comment_count?: number
}
async function unchanged(page: FbPage, c: Comment, privateStep: boolean) {
  const fields = 'id,message,from,created_time,is_hidden,parent,attachment,can_reply_privately,comment_count'
  const data = await fbGet<Native>(GRAPH + '/' + c.comment_id + '?' + new URLSearchParams({ fields, access_token: page.access_token }),
    { cacheTtl: 0, staleWhenLimited: false, timeoutMs: 5000 })
  return data.id === c.comment_id && data.from?.id === c.author_id && data.message === c.message &&
    Date.parse(data.created_time ?? '') === c.created_time.getTime() && data.is_hidden === false &&
    data.parent == null && data.attachment == null && data.comment_count === 0 && (!privateStep || data.can_reply_privately === true)
}

// Never keep a transaction open across Graph. A reservation is immediately
// non-retryable, even if the worker dies before receiving either receipt.
async function claim(db: Client, args: unknown[], c: Comment, text: string, deadline: number) {
  await db.query('begin')
  try {
    await db.query("set local lock_timeout='2s'")
    await db.query('select from recruitment.control where singleton for update')
    await db.query('select from public.inbox_ai_agent_config where business=$1 for update', [c.business])
    const result = await db.query(`with eligible as (${eligible})
      insert into public.inbox_ai_agent_actions(business,channel,thread_key,inbound_message_id,inbound_at,customer_text,
        decision,reason,reason_detail,reply_text,assist,decided_at)
      select e.business,'comment','comment:'||e.comment_id,e.comment_id,e.created_time,e.message,
        'held','send_unavailable','Job comment reserved. Check delivery before any follow-up.',$8,'{"jobComment":true}',clock_timestamp()
      from eligible e where to_jsonb(e)::text=$7 and exists (${caps})
        and clock_timestamp()<to_timestamp($10::double precision/1000)
      on conflict (thread_key,inbound_message_id) do nothing returning id`,
      [...args,null,null,c.proof,text,HOURLY_REPLY_LIMIT,deadline])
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
    if (Date.now() < deadline && await unchanged(page,c,false)) {
      const check = await db.query(`with eligible as (${eligible}) select from eligible e
        join public.inbox_ai_agent_actions a on a.thread_key='comment:'||e.comment_id
        where to_jsonb(e)::text=$7 and a.id=$6 and a.provider_message_id=$5 and a.flagged_at is null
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
      where c.comment_id=a.inbound_message_id and c.message=a.customer_text and c.created_time=a.inbound_at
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
    const queue = await db.query<Comment>(`with eligible as (${eligible}), numbered as (
      select e.*,to_jsonb(e)::text as proof,row_number() over(order by created_time desc,comment_id) as pos,
        count(*) over() as total from eligible e
    ) select * from numbered
      order by (pos+4*floor(extract(epoch from statement_timestamp())/60)::bigint)%total limit 24`,
      [scope,null,identity,AI_AGENT_EMAIL,null,null])
    let checked = 0
    for (const c of queue.rows) {
      if (outcomes.length >= Math.min(2,limit) || checked >= 4 || Date.now() >= deadline) break
      const left = remaining.get(c.business) ?? 0
      const text = question(c)
      if (!text || left <= 0) continue
      checked++
      const args = [scope,c.comment_id,identity,AI_AGENT_EMAIL]
      try {
        const page = await getInboxPage(c.page_id)
        if (!page || page.id !== c.page_id || !page.access_token || !(await unchanged(page,c,true))) continue
        const id = await claim(db,args,c,text,deadline)
        if (!id) continue
        remaining.set(c.business,left-1)
        const status = await deliver(db,args,c,page,text,id,deadline).catch(() => 'uncertain' as const)
        outcomes.push({ business:c.business,status })
        if (status === 'uncertain') break
      } catch { break }
    }
    return outcomes
  } finally { await db.end().catch(() => {}) }
}
