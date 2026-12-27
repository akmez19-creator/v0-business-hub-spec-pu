import 'server-only'
import type { Client } from 'pg'
import { isAfterSalesMessage } from '@/lib/inbox/after-sales'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import { hasCancellationClaim, isCancellationRequest } from '@/lib/inbox/cancellation-review'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { classifyRecruitment, recruitmentGreetingLanguage } from './routing'
import { verifiedAdTextSql } from './ad-text'
import { isStaffForm, staffFormFacts } from './staff-form'
import { endsRecruitmentExchange, isRecruitmentThanks } from './closing'
import { reviewAfterReply } from './follow-up-replies'
import { channelHistory, isFollowUpTurn } from './channel-history'
import type { Turn } from './store'
import { verifiedRiderPayQuestions } from './ingest'
import { isDirectRiderPayQuestion } from './role-questions'

type Channel = 'messenger' | 'whatsapp'
type Summary = { lastFromCustomer?: boolean } & (
  { pageId: string; customer: { id: string } | null; updatedTime: string; snippet: string; snapshotMid?: string } |
  { phoneNumberId: string; waId: string; lastMessageAt: string | null; lastSnippet: string | null }
)
type Event = {
  kind: string; application_event: boolean
  idx: number; app: string | null; id: string; direction: 'in' | 'out'; body: string | null; created_at: Date
  provider_confirmed: boolean; plain: boolean; fresh: boolean; registered_ad: boolean; other_ad: boolean
  claimed: boolean | null; outbound_id: string | null; sent_reply: string | null
  closing_candidate: boolean; resolved: boolean | null; sent_at: Date | null; reason: string | null
}

const businesses = Object.values(AUTOPILOT_BUSINESSES)
const depth = 20

// Only examine applicants and very recent incoming messages already in the
// authorized list. One bounded, indexed history read per matching thread.
const scanWindow = `greatest(c.installed_at, now()-interval '2 minutes')`
// The message sources follow the same rules as the channel summary writers.
function ownershipQuery(channel: Channel) {
  const messages = channel === 'whatsapp' ? `
    select id, direction, body, created_at, ad_id, m.type as kind,
      (status in ('sent','delivered','read') and coalesce(raw->>'imported','false') <> 'true') as provider_confirmed,
      m.type = 'text' as plain_close,
      (m.type = 'text' or (${verifiedAdTextSql})) as plain,
      (raw->>'type' = 'text' and raw->>'id' = m.id and raw->>'from' = wa_id
        and raw#>>'{text,body}' = body and raw#>>'{_inbox,contentSource}' = 'webhook'
        and raw->'context' is null and coalesce(raw->>'imported','false') <> 'true'
        and not (raw ?| array['audio','image','video','document','contacts','location','sticker','revoke'])
        and ((ad_id is null and raw->'referral' is null)
          or (ad_id = raw#>>'{referral,source_id}' and raw#>>'{referral,source_type}' in ('ad','post')))) as original
    from public.whatsapp_messages m where phone_number_id = p.owner_id and wa_id = p.contact
      and type <> 'external' and not (direction = 'out' and coalesce(status,'') = 'failed')
    order by created_at desc, (direction = 'in') desc, id desc` : `
    select mid as id, direction, body, created_at, 'messenger' as kind,
      (raw#>>'{message,is_echo}' = 'true' and raw#>>'{message,mid}' = mid and raw#>>'{message,text}' = body
        and raw#>>'{sender,id}' = page_id and raw#>>'{recipient,id}' = psid
        and coalesce(raw->>'imported','false') <> 'true') as provider_confirmed,
      coalesce(raw#>>'{referral,ad_id}',raw#>>'{message,referral,ad_id}') as ad_id,
      (raw->'referral' is null and not ((raw->'message') ?| array['referral','is_deleted'])) as plain_close,
      (attachments is null or attachments in ('null'::jsonb, '[]'::jsonb)) as plain,
      (raw#>>'{message,mid}' = mid and raw#>>'{sender,id}' = psid and raw#>>'{message,text}' = body
        and raw#>'{message,attachments}' is null and raw#>'{message,reply_to}' is null
        and coalesce(raw->>'imported','false') <> 'true'
        and (raw#>>'{message,referral,ad_id}' is null or raw#>>'{referral,ad_id}' is null or
             raw#>>'{message,referral,ad_id}' = raw#>>'{referral,ad_id}')) as original
    from public.messenger_messages where page_id = p.owner_id and psid = p.contact
    order by created_at desc, mid desc`
  return `
    select p.idx, m.id, m.direction, m.body, m.created_at, m.kind, m.plain, m.provider_confirmed,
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
    from jsonb_to_recordset($1::jsonb) p(idx int, business text, owner_id text, contact text, incoming_at timestamptz)
    left join recruitment.applicants a on a.channel = $2 and a.business = p.business and a.contact = p.contact
    left join recruitment.control c on c.singleton
    cross join lateral (${messages} limit $3) m
    left join recruitment.turns t on t.channel = $2 and m.direction = 'in' and t.inbound_id = m.id
    where a.id is not null or p.incoming_at between ${scanWindow} and now()
    order by p.idx, m.created_at desc, (m.direction = 'in') desc, m.id desc`
}

// Before the minute scan, require the original webhook, an exact direct ad
// greeting or a complete application request. The scanner also has to classify
// it as a job. An old campaign, a job keyword, or a contact alone cannot qualify.
function clearApplication(text: string) {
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

// The scanner can claim short replies on an existing application. A possible
// purchase there needs a person, never a Sales draft. Match complete requests,
// not an applicant's phone, date, pay question, vehicle count or shift length.
const count = '(?:[1-9]\\d?|one|two|three|four|five|six|seven|eight|nine|ten|un|une|deux|trois|quatre|cinq)'
const units = '(?:pcs?|pieces?|units?|sets?|pairs?|packs?|box(?:es)?|kits?)'
const request = '(?:(?:i |we )?(?:want|need|take)|i(?: would| d) like|(?:can|could|may) (?:i|we) (?:have|get)|' +
  'send me|je (?:veux|voudrais|prends)|mo (?:bizin|pran|oule))'
const quantityRequest = new RegExp('^(?:' + request + ' ' + count + '(?: of (?:these|those|them))?|' +
  '(?:' + request + ' )?' + count + ' ?' + units + '|x ?[1-9]\\d?)$')
const amountQuestion = new RegExp('^how much (?:is (?:this|it|that)|does (?:this|it|that) cost|for (?:these|those|both|' + count + '))$')

function customerReview(events: Event[]) {
  for (const event of events) {
    if (event.direction !== 'in') break
    if (!event.claimed || event.resolved || !event.body) continue
    const text = event.body.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
      .replace(/['’,]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '').trim()
      .replace(/^(?:hi|hello|please|bonjour) /, '').replace(/ (?:please|pls|plz|svp|thanks|merci)$/, '')
    if (quantityRequest.test(text) || amountQuestion.test(text)) return true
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

/** A display hint for this snapshot only. Do not expose applications, remove
 * conversations, or assume a previous application owns the next message. */
export async function withRecruitmentOwnership<T extends Summary>(
  channel: Channel, rows: T[], reader?: Pick<Client, 'query'>,
): Promise<(T & { recruitment?: boolean; recruitmentAnswered?: boolean; recruitmentClosingAck?: boolean; recruitmentCustomerReview?: boolean; recruitmentContext?: boolean })[]> {
  const targets = rows.flatMap((row, idx) => {
    const whatsapp = 'waId' in row
    if (whatsapp !== (channel === 'whatsapp')) return []
    const owner_id = whatsapp ? row.phoneNumberId : row.pageId
    const contact = whatsapp ? row.waId : row.customer?.id
    const business = businesses.find(b => (whatsapp ? b.phoneNumberId : b.pageId) === owner_id)
    const at = whatsapp ? row.lastMessageAt : row.updatedTime
    const incoming_at = row.lastFromCustomer && at && Number.isFinite(new Date(at).getTime()) ? at : null
    return business && contact && /^\d{5,30}$/.test(contact)
      ? [{ idx, business: business.code, owner_id, contact, incoming_at }] : []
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
    return rows.map((row, idx) => {
      const history = byRow.get(idx)
      if (extra.has(idx)) return { ...row, recruitment: true, recruitmentAnswered: true }
      if (history && applicationContext(row, history)) return { ...row, recruitmentContext: true }
      if (!history || !matchesSnapshot(row, history) || !verifiedExchange(history, channel === 'whatsapp',depth,pay)) return row
      if (customerReview(history)) return { ...row, recruitment: true, recruitmentCustomerReview: true }
      // The exchange is answered even when its final message is a verified
      // acknowledgement. Keep the actual sender and direction intact.
      const closed = closingThanks(channel, history)
      return { ...row, recruitment: true, ...(closed || answered(channel, history) ? { recruitmentAnswered: true } : {}),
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
