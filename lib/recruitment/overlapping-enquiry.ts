import type { Client } from 'pg'
import type { Control, RecordRow, Turn } from './store'
import type { OutsideEvent } from './outside-reply'
import { maxWait, PRIVATE_REVIEW, CHECKED } from './pending'

const opening='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'
const draft='Riders deliver parcels to customers. We accept both full-time and part-time applications. Which would suit you?'

// The introductory reply belongs to the earlier greeting. A second question
// can arrive while that reply is in flight. Never infer this from timing alone.
function pair(turns:Turn[],at:Date) {
  const [q,g]=turns
  return turns.length===2 && !g.team && !g.reason && !g.storedReason &&
    g.body==='Hello! Can I get more info on this?' && /^details (?:plz|please)[.!?]?$/i.test(q.body.trim()) &&
    g.status==='sent' && g.reply===opening && !!g.claimed && !!g.sent_at && !!g.outbound_id &&
    g.received<g.claimed && g.claimed<=at && at<=g.sent_at && +g.sent_at<=Date.now() &&
    g.received<q.received && +q.received-+g.received<=60000 && q.received<at && +at-+q.received<=5000 &&
    !turns.some(t=>t.restricted || t.resolved || t.unsafeHistory || t.acknowledged || t.reviewProof==='failed')
}
function source(turns:Turn[],events:OutsideEvent[],i:number) {
  const [q,g]=turns, [first,last,out]=events.slice(Math.max(0,i-2),i+1)
  if (!out || !pair(turns,out.created_at) || events[i-3]?.app===out.app ||
      new Set([first.id,last.id,out.id]).size!==3 ||
      [first,last,out].some(e=>!e.id || e.id.startsWith('local-') || e.channel!=='whatsapp' ||
        e.app!==out.app || !e.available || !e.intact || !e.nativeText || e.failed || e.quote || (e.direction==='in' && !e.reviewable))) return false
  return first.registered && !!first.adId && last.original && last.plainExchange && !last.adId &&
    [first,last].every((e,j)=>{
      const t=j?q:g
      return e.direction==='in' && e.id===t.inbound_id && e.body===t.body && +e.created_at===+t.received
    }) && out.direction==='out' && out.id===g.outbound_id && out.body===opening &&
    out.externalProof && out.plainExchange && out.delivered && out.deliveryReceipt===true
}
function unanswered(turns:Turn[]) {
  const [q,g]=turns
  return !!q?.team?.delivered && !q.team.form && pair(turns,q.team.at) &&
    q.team.id===g.outbound_id && !q.status && !q.claimed && !q.sent_at && !q.outbound_id && !q.reply &&
    Date.now()-+q.received<maxWait && (!q.storedReason || q.reason===q.storedReason)
}

export function overlappingEnquiry(turns:Turn[],events:OutsideEvent[],i:number) {
  return unanswered(turns) && source(turns,events,i) && events[i+1]?.app!==events[i].app &&
    +turns[0].team!.at===+events[i].created_at
}

export function overlapAnswer(a:RecordRow,turns:Turn[],c:Control,worker:boolean) {
  const q=turns[0],s=c.settings
  if (!q?.overlap || !unanswered(turns) || a.stage!=='new' || a.channel!=='whatsapp' ||
      a.owner_id || a.owner_name || a.slot_id || !a.contact || a.details || s.mode!=='automatic' ||
      !s.collect || !s.faq || s.intake!=='open' || turns.some(t=>t.received<=c.mode_since) ||
      (worker ? q.reason!==PRIVATE_REVIEW : q.reason!==null && q.reason!==CHECKED)) return null
  return {draft,count:1,history:turns}
}

export function answeredOverlap(turns:Turn[],events:OutsideEvent[],i:number) {
  // Rebuild the same opening pair when the applicant later continues.
  // A new inbound must not turn the already accounted intro into a takeover.
  const history=turns.slice(-2), [q,g]=history,next=events[i+1]
  return !!next && source(history,events,i) && q.status==='sent' && q.reply===draft &&
    !!q.claimed && !!q.sent_at && q.claimed>g.sent_at! && q.claimed<=next.created_at &&
    next.created_at<=q.sent_at && next.app===events[i].app && next.direction==='out' && next.body===draft &&
    next.id===q.outbound_id && next.delivered && !next.failed && next.externalProof && next.plainExchange
}

// Recheck under the reservation lock. Any other activity cancels this action.
export async function confirmOverlap(db:Pick<Client,'query'>,owner:string,contact:string,turns:Turn[]) {
  const [q,g]=turns
  if (!q?.overlap || !owner || !contact || !unanswered(turns) || q.reason!==PRIVATE_REVIEW) return false
  const {rows}=await db.query(`select id,body,direction,created_at,status from public.whatsapp_messages
    where phone_number_id=$1 and wa_id=$2 order by created_at desc,id desc limit 4`,[owner,contact])
  return rows.length===3 && rows[0].direction==='out' && rows[0].body===opening &&
    rows[0].id===g.outbound_id && +rows[0].created_at===+q.team!.at &&
    ['delivered','read'].includes(rows[0].status) && [q,g].every((t,i)=>{
      const m=rows[i+1]
      return m.direction==='in' && m.status===null && m.body===t.body &&
        m.id===t.inbound_id && +m.created_at===+t.received
    })
}
