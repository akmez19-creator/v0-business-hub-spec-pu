import 'server-only'
import { additionalWording, approved, type Wording } from '@/lib/mega-ai/wording'
import type { Client } from 'pg'
import { connectInboxDatabase } from '@/lib/messenger/pg'
import { AI_AGENT_BUSINESSES, AI_AGENT_EMAIL, type BusinessCode } from './contract'

type Channel = 'messenger'|'whatsapp'
type Example = { thread: string, agent: string, request: string, answer: string, simple: boolean }

// Learn only the *choice* of a pre-written question. Never transfer a
// sentence, offer, phone number, address or order from one chat to another.
function phrase(text:string) {
  if (!text || text.length>120 || /[^a-z0-9 ’'.,?!]/i.test(text)) return ''
  return text.toLowerCase().replace(/[’']/g,"'").replace(/[.,?!]+$/g,'').replace(/ +/g,' ').trim()
    .replace(/^(?:hi|hello|please)[, ]+/, '').replace(/,? (?:please|pls|plz|thanks|thank you)$/, '')
}
export function staffQuestionCandidate(text:string, rules?:Wording) {
  return additionalWording('sales',text,rules) || /^(?:(?:can|could|may) i (?:get|have|order)|(?:i )?(?:want|need)|i would like(?: to order)?|i'll take) (?:one|two|1|2)$/.test(phrase(text))
}

function asksProduct(answer:string) {
  return /^(?:(?:which|what) (?:product|item)(?: (?:is it|is this|do you mean|are you interested in|would you like(?: to order)?|do you want))?|(?:could you |can you )?(?:share|send)(?: me| us)? (?:a |the )?(?:photo|picture|name) of the (?:product|item))$/.test(phrase(answer))
}

// One vote per conversation. A conflicting answer suspends the extension
// until it leaves the recent sample. The normal Sales rules remain in force.
export function questionEvidence(rows:Example[], rules:Wording=approved) {
  const threads=new Set<string>(), staff=new Set<string>()
  const conflicts=new Set<string>()
  for (const row of rows) {
    if (!staffQuestionCandidate(row.request,rules)) continue
    if (threads.size>=10 && !threads.has(row.thread)) continue
    if (!row.simple || !asksProduct(row.answer)) conflicts.add(row.thread)
    else if (!threads.has(row.thread)) staff.add(row.agent)
    threads.add(row.thread)
  }
  return {examples:threads.size, agents:staff.size, conflicts:conflicts.size, ready:threads.size>=3 && staff.size>=2 && conflicts.size===0}
}

export async function staffEvidence(db:Client,business:BusinessCode,channel:Channel, extraPhrase?:string) {
  // A single additional phrase can contribute evidence only for its own
  // decision. Never widen the sample for baseline Sales or held recoveries.
  const rules = extraPhrase ? {...approved, sales:[...approved.sales,extraPhrase]} : approved
  const source=AI_AGENT_BUSINESSES.find(b=>b.code===business)
  if (!source || (channel!=='messenger' && channel!=='whatsapp')) return questionEvidence([])
  const prefix=channel+':'+(channel==='messenger'?source.pageId:source.phoneNumberId)+':%'
  // Preserve the original 250-row sample until a three-item request is
  // approved. The SQL prefilter never substitutes for the exact check.
  const quantities=rules.sales.some(text=>/\b(?:three|3)\b/.test(text))
    ? '\\m(one|two|three|1|2|3)\\M' : '\\m(one|two|1|2)\\M'
  // Bind an approved staff send to a single matching Sales hold on that
  // same private thread. Skip ambiguous joins and automated sends.
  const result=await db.query<Example>(String.raw`
    select r.thread_key as thread,r.user_id as agent,r.customer_text as request,r.sent_text as answer,
      (not r.has_attachment and r.order_action='none' and cardinality(r.touched_fields)=0 and
        r.amendments is null and r.origin in ('manual','ai_edited','ai_replaced')) as simple
    from public.inbox_reply_audits r join public.profiles p on p.id=r.user_id
    where r.created_at between now()-interval '7 days' and now() and r.channel=$1 and r.thread_key like $2 and r.business=$3
      and p.approved is true and p.role in ('admin','manager','marketing_agent') and lower(btrim(p.email)) not in ('',lower($4))
      and length(r.customer_text)<=120 and r.customer_text ~* $5
      and (select count(*)=1 and bool_and(a.decision='held' and a.reason in ('product_unmatched','sales_offer_unverified')
           and a.flagged_at is null and a.delivery_id is null and a.provider_message_id is null
           and a.customer_text=r.customer_text and a.business=$3 and a.channel=$1 and a.decided_at between a.created_at and r.created_at)
        from public.inbox_ai_agent_actions a where a.thread_key=r.thread_key
          and a.created_at between r.created_at-interval '30 minutes' and r.created_at)
    order by r.created_at desc, r.id desc limit 250`,[channel,prefix,business,AI_AGENT_EMAIL,quantities])
  return questionEvidence(result.rows,rules)
}

export async function staffProductQuestion(business:BusinessCode,channel:Channel,text:string):Promise<boolean> {
  if (!staffQuestionCandidate(text)) return false
  let db:Client|undefined
  try {
    db=await connectInboxDatabase()
    return (await staffEvidence(db,business,channel)).ready
  } catch { return false }
  finally { await db?.end().catch(()=>{}) }
}
