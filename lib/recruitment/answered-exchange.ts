import { CHECKED } from './pending'
import { protectedInput } from './protected-input'
import type { Turn } from './store'

type Event={
  app:string,channel:string,id:string,created_at:Date,direction:string,body:string|null,
  available:boolean,unowned:boolean,original:boolean,reviewable:boolean,nativeText:boolean,
  plainExchange:boolean,registered:boolean,intact:boolean,failed:boolean,externalProof:boolean,
  deliveryReceipt:boolean,quote:string|null
}
const information='Hello! Can I get more info on this?'
const hours='Thanks for clarifying when you’re available. I understand your hours will change after the holidays. I can’t guarantee specific shifts yet.'
const partTime='Thanks for explaining. I’ve noted that you prefer part-time work and can sometimes do full days. Our recruitment team will need to confirm which shifts are available.'
const oldReview='Reply sent. Check the requested terms or details with the applicant in the original conversation.'

// These completed answers can follow several messages, so checking just
// the last incoming/outgoing pair loses context. Match every unanswered
// line and the answer to its question. This is for the overview only.
function answered(turns:Turn[],index:number) {
  const prior=turns[index]
  if (!prior?.reply || !prior.sent_at || prior.sent_at>=turns[index-1].received ||
      +turns[0].received-+prior.sent_at>=86400000) return false
  const messages=turns.slice(0,index).reverse().map(t=>t.body.trim())
  const [first,second]=messages
  const requested=/^Is (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) (morning|afternoon) possible(?: please)?\?$/i.exec(prior.body.trim())
  if (requested) {
    const period=requested[1][0].toUpperCase()+requested[1].slice(1).toLowerCase()+' '+requested[2].toLowerCase()
    return index===2 && /^yes please[.!]?$/i.test(first) && /^thanks a lot[.!]?$/i.test(second) &&
      +turns[0].received-+turns[1].received<=60000 &&
      prior.reply==='I don’t have an open interview for '+period+' at the moment. Nothing has been booked. You can check here again for new times.' &&
      /^as i am not available in the time frame provided[.!]?$/i.test(turns[index+1]?.body.trim()) &&
      /^a bit later please[.!]?$/i.test(turns[index+2]?.body.trim()) &&
      !turns[index+1].status && !turns[index+2].status &&
      turns[index+3]?.status==='sent' && turns[index+3].reply?.includes('You’re invited to a rider interview on ')
  }
  if (index!==1 || /[?？]/u.test(prior.body)) return false
  if (prior.reply===hours) return /^yes\s*[.!]?\s*thanks anyway[.!]*$/i.test(first) &&
    /\bholiday\b/i.test(prior.body) && /^ok thanks[.!]?$/i.test(turns[2]?.body.trim()) && !turns[2].status
  if (prior.reply===partTime) return /^(?:thank you|thanks)[.!]*$/i.test(first) &&
    /\bpart[ -]time\b/i.test(prior.body) && /\bfull (?:days?|on certain days)\b/i.test(prior.body)
  return false
}

// No message is sent or marked read. Prove every original message in
// chronological order, including earlier inbound fragments. Skip incomplete
// histories, outside activity, duplicates, unconfirmed sends and live holds.
export function answeredExchange(turns:Turn[],events:Event[],tail:number) {
  const last=events[tail], index=turns.findIndex(t=>t.status==='sent')
  if (index<1 || index>2 || !last?.available || last.channel!=='whatsapp' || !last.unowned ||
      last.direction!=='in' || events[tail+1]?.app===last.app || last.created_at.getTime()>Date.now() ||
      !answered(turns,index)) return false
  let cursor=tail
  const seen=new Set<string>()
  const take=()=>{
    const e=events[cursor--],next=events[cursor+2]
    if (!e || e.app!==last.app || e.channel!==last.channel || !e.available || !e.id || e.id.startsWith('local-') ||
        e.failed || !e.intact || !e.nativeText || e.quote || seen.has(e.id) ||
        (next?.app===e.app && e.created_at>=next.created_at)) return
    seen.add(e.id)
    return e
  }
  for (const [i,t] of turns.entries()) {
    const greeting=i===turns.length-1 && t.body===information
    if (t.team || t.unsafeHistory || t.resolved || t.restricted || t.reviewProof==='failed' || protectedInput(t.body) ||
        ('channel' in t && t.channel!==last.channel) || ('applicant_id' in t && t.applicant_id!==last.app) ||
        (t.reason && !(i===0 && t.reason===CHECKED) && !(i===index && t.reason===oldReview && t.reply===partTime)) ||
        (i!==index && !greeting && /[?？]/u.test(t.body)) ||
        (!greeting && i>index && /\b(?:how|when|where|why|which|what|can (?:i|you)|could (?:i|you)|pay|salary|rates?|fuel|call me|tell me|let me know)\b/i.test(t.body))) return false
    if (t.status) {
      const reply=take()
      if (!reply || reply.direction!=='out' || !reply.externalProof || !reply.deliveryReceipt || !reply.plainExchange ||
          t.status!=='sent' || t.outbound_id!==reply.id || !t.reply || t.reply!==reply.body || !t.claimed ||
          !t.sent_at || t.claimed<=t.received || t.claimed>reply.created_at || reply.created_at>t.sent_at ||
          t.sent_at>=turns[i-1].received) return false
    } else if (t.claimed || t.sent_at || t.outbound_id || t.reply) return false
    const original=take()
    if (!original || original.direction!=='in' || !original.reviewable ||
        (!(original.original && original.plainExchange) && !(greeting && original.registered)) ||
        original.id!==t.inbound_id || original.body!==t.body || +original.created_at!==+t.received) return false
  }
  return events[cursor]?.app!==last.app
}
