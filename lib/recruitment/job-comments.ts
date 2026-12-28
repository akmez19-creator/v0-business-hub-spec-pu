import 'server-only'
import type { CommentItem } from '@/lib/facebook/comments'
import { AUTOPILOT_BUSINESSES } from '@/lib/inbox-autopilot/contract'
import { isAfterSalesMessage } from '@/lib/inbox/after-sales'
import { isCancellationRequest } from '@/lib/inbox/cancellation-review'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { explicitRiderEnquiry } from './rider-intent'
import { classifyRecruitment, isDirectRiderApplication, isRecruitmentAdName, isRecruitmentApplyPrompt, recruitmentGreetingLanguage } from './routing'

type Comment = Pick<CommentItem, 'pageId' | 'adId' | 'adName' | 'postId' | 'productId' | 'product' | 'campaignName' | 'message' | 'replies' | 'fromPage' | 'createdTime' | 'repliedAt'>
type CommentHint = { jobAdComment?: boolean, jobCommentAnswered?: boolean, jobAdReview?: boolean }
const pages = new Set<string>(Object.values(AUTOPILOT_BUSINESSES).map(b => b.pageId))

// These short comments rely on the registered ad or post for context.
// Keep typos local to complete phrases so an unrelated public comment
// cannot become a job lead just because it contains a vehicle name.
function registeredJobReply(s:string) {
  if (/^bonjou ?r j ?ai ma (?:moto|noto)$/.test(s)) return true
  const reply=s.replace(/^(?:hi|hello)(?: there)? /,'').replace(/ (?:please|pls|plz|thanks|thks|thank you)$/,'')
  if (/^(?:is part time avaible|i m interessted)$/.test(reply)) return true
  if (/^(?:please |kindly )?inbox (?:me )?(?:your|the) (?:work )?conditions$/.test(reply)) return true
  const interest=reply.replace(/^(?:i am|i m|im|am) /,'')
  return /^interested (?:more )?(?:details?|info(?:rmation)?)$/.test(interest) ||
    /^(?:interested|interesting) i have my (?:own )?(?:car|motorcycle|motorbike|scooter|van|vehicle|bike)$/.test(interest)
}

// Keep the whole message. "Part time" and "inbox, have my own car" need
// a verified source. A complete request to work as a rider is stronger.
function riderComment(text: string) {
  if (!text || text.length > 220 || /(?:…|\.{3,})/u.test(text) ||
      !/^[\p{Script=Latin}\p{M}\d\s.,!?'’\-]+$/u.test(text) ||
      isCancellationRequest(text) || isAfterSalesMessage(text)) return
  const s = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[\s.,!?'’\-]+/g, ' ').trim()
    .replace(/^(?:hi|hello|hey|bonsoir|bonjour|bnjr|good morning|good afternoon) /, '')
    .replace(/^(?:please|pls|plz|kindly|svp) /, '')
    .replace(/ (?:please|pls|plz|thanks|thks|thank you|merci|svp)$/, '')
  if (/^(?:is )?(?:part|full) ?time(?: work| jobs?| positions?| shifts?)?(?: only| available| possible| vacancies)?$/.test(s) ||
      /^inbox(?: me)? (?:i )?have (?:my )?own (?:car|van|motorbike|motorcycle|moto|scooter|vehicle|bike)$/.test(s)) return 'short'
  const request = s.replace(/ (?:and )?(?:i )?have (?:my )?(?:own )?(?:car|van|motorbike|motorcycle|moto|scooter|vehicle|bike)$/, '')
  if (explicitRiderEnquiry(text) || isDirectRiderApplication(request) ||
      /^(?:i am |i m |im |am )?(?:interested in|looking for) (?:a )?(?:part time |full time )?(?:delivery )?(?:driver|rider) (?:job|position|vacancy)$/.test(request) ||
      /^(?:for|4) (?:delivery )?driver (?:private |own )(?:car|van)(?: livraison (?:antier|entier) l ?ile maurice)? (?:can i apply|how (?:do|can) i apply|can i it s my jo[bd])$/.test(s)) return 'application'
}

// The cache's "product" can be an ad label such as APPLY NOW. It is
// independent of productId, the actual catalogue link. Never rely on a
// button label to verify a job source or infer a product purchase.
function applyLabel(text: string | null | undefined) {
  return /^(?:(?:mbm|dbm)\s*-\s*)?apply\s+now(?:\s*-\s*\d+)?$/i.test(text?.normalize('NFKC').trim() ?? '')
}

// An ad identifies the subject of a short "Details please". It is never
// sufficient evidence that every person under that post wants a job.
function clearJobText(text: string, registered: boolean) {
  if (!text || text.length > 600 || /(?:…|\.{3,})\s*$/u.test(text) || isAfterSalesMessage(text) || isCancellationRequest(text)) return false
  const s = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  if (!s || /\b(?:sell\w*|order\w*|product\w*|produit\w*|item\w*|parcel|payment|rs|pri|cost|how much|shipping|komann\w*|refund\w*|buy\w*|purchased?|promo\w*|disponible|stock|offer|customer|client|where is|not interested)\b/.test(s)) return false
  // The ad title alone cannot disambiguate a generic button label.
  if (isRecruitmentApplyPrompt(text)) return registered
  const intent = classifyRecruitment({ text, recentJob: false })
  if (intent === 'mixed') return false
  if (intent === 'job' || recruitmentGreetingLanguage(text)) return true
  if (classifyRecruitment({ text, jobAd: true, recentJob: false }) !== 'job') return false
  if (registered && /^[\p{Script=Latin}\p{M}\s.,!?'’]+$/u.test(text) && registeredJobReply(s)) return true
  const short = s.replace(/^(?:hi|hello|salut|bonjour|bonsoir|bonzour|bonzur|bnjr) (?:made by moris )?/, '')
    .replace(/^(?:please |kindly )/, '').replace(/ (?:pl[sz]|please|svp|merci|s il vous plait)$/, '')
  if (/^(?:(?:can|could|may) i (?:get|have) |(?:give|send) me |puis je avoir )?(?:some |more |plus de )?(?:details?|info(?:rmation)?s?|renseignements?)$/.test(short)) return true
  if (/^(?:(?:i am|am|im|i m) )?interested$/.test(short)) return true
  // Vehicle and licence answers can span several lines. Require an ownership
  // or interest statement and a vehicle, with no unrelated words left over.
  return /\b(?:car|bike|scooter|van|auto|moto|voiture|vehicle|vehicule)\b/.test(short) &&
    /\b(?:own|interested|interessee?|have|my|ma|mon|mo)\b/.test(short) &&
    short.split(' ').every(word => /^(?:i|im|am|m|interested|in|and|n|a|an|the|my|own|have|with|valid|licen[sc]e|driving|car|suv|bike|scooter|van|vehicle|live|north|south|east|west|centre|j|ai|ma|mon|une?|voiture|auto|moto|vehicule|et|suis|interessee?|puis|je|avoir|plus|de|details?|mo|ena|enn?)$/.test(word))
}

function answeredAfterLastComment(c: Comment) {
  let latest = Date.parse(c.createdTime)
  let answered = c.repliedAt ? Date.parse(c.repliedAt) : 0
  for (const reply of c.replies) {
    const time = Date.parse(reply.createdTime)
    if (reply.fromPage) answered = Math.max(answered, time)
    else latest = Math.max(latest, time)
  }
  return latest > 0 && answered > latest
}

// A display hint only. Public messages stay with the existing comment
// tools. Never create an applicant, enqueue a reply or share settings here.
export async function withJobComments<T extends Comment>(rows: T[]): Promise<(T & CommentHint)[]> {
  if (!rows.some(c => !c.fromPage && pages.has(c.pageId) && !c.productId)) return rows
  const db = await connectInboxDatabase().catch(() => null)
  if (!db) return rows
  try {
    const ids = (await db.query("select settings->'adIds' as ids from recruitment.control where singleton")).rows[0]?.ids
    if (!Array.isArray(ids)) return rows
    return identifyJobComments(rows, ids)
  } catch {
    return rows
  } finally {
    await db.end().catch(() => {})
  }
}

export function identifyJobComments<T extends Comment>(rows: T[], ids: unknown[]): (T & CommentHint)[] {
  const sources = new Set(ids.filter(id => typeof id === 'string' && /^\d+$/.test(id)))
  return rows.map(c => {
    if (c.fromPage || c.productId || !pages.has(c.pageId)) return c
    const post = c.postId ?? ''
    if (post.includes('_') && !post.startsWith(c.pageId + '_')) return c
    const postId = post.startsWith(c.pageId + '_') ? post.slice(c.pageId.length + 1) : post
    const registered = sources.has(c.adId ?? '') || sources.has(postId)
    const named = isRecruitmentAdName(c.adName)
    if (c.product?.trim() && !applyLabel(c.product) && !isRecruitmentAdName(c.product)) return c
    const texts = [c.message, ...c.replies.filter(r => !r.fromPage).map(r => r.message)]
    // The short forms cannot decide the topic of a sale. Require an exact
    // hiring source and check every later public reply for a change of topic.
    if ((registered || named) && texts.every(text => clearJobText(text, registered) || (registered && riderComment(text)))) {
      return { ...c, jobAdComment: true, ...(answeredAfterLastComment(c) ? {jobCommentAnswered: true} : {}) }
    }
    if (registered) return c
    // Unverified sources get a separate manual check in Lead Desk only.
    // No application, reply or public acknowledgement is created here.
    const possibleSource = named || isRecruitmentAdName(c.campaignName) || isRecruitmentAdName(c.product) ||
      [c.adName, c.campaignName, c.product].some(applyLabel)
    const clues = texts.map(riderComment)
    if (clues.every(Boolean) && (possibleSource || clues.includes('application'))) {
      return { ...c, jobAdReview: true, ...(answeredAfterLastComment(c) ? {jobCommentAnswered: true} : {}) }
    }
    return c
  })
}

// Match Lead Desk's current cache. Never attach public names or phone numbers
// to an application. Storekeepers only receive anonymous counter entries.
export function jobCommentOverview(rows: (Comment & {id:string, hidden:boolean})[], ids:string[], role:'admin'|'storekeeper') {
  const result=identifyJobComments(rows,ids).filter(c=>c.jobAdComment)
  return result.map((c,i)=>({
    id:role==='admin' ? c.id : String(i),
    at:role==='admin' ? c.createdTime : '',
    business:role==='admin' ? Object.values(AUTOPILOT_BUSINESSES).find(b=>b.pageId===c.pageId)?.code??'' : '',
    text:role==='admin' ? c.message.replace(/\S+@\S+|https?:\/\/\S+|(?:\+?\p{Nd}[^\p{L}\p{Nd}]*){6,}\p{Nd}/gu,'[hidden]').slice(0,180) : '',
    answered:c.jobCommentAnswered===true, hidden:c.hidden,
  }))
}
