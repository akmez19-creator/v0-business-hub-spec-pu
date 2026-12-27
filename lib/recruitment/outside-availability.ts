import type { OutsideEvent } from './outside-reply'
import type { Turn } from './store'
import { attachmentHold } from './pending'
import { zoneForLocality } from '../ads-region-zones'

const greeting='Hello! Can I get more info on this?'
const intro='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'

// Historical evidence only. These answers are not current recruitment terms,
// a reason to reject anyone, or a template for new replies.
const availability=/^(?:any part[ -]?time positions? available(?: please)?|do (?:u|you) hire part[ -]?time|(?:i )?am looking for part(?:[ -]?time|ime))[?.!]?$/i
const fullOnly=/^(?:full time(?:rs)? only|currently we['’]re looking for full timers)[.!]?$/i

// Require a complete first exchange. A registered WhatsApp greeting may
// survive a duplicate unsupported notification. It cannot prove an answer
// to a question, so verify the actual request and each outbound separately.
function originalThread(turns:Turn[],rows:OutsideEvent[]) {
  const [first]=rows
  const last=rows[rows.length-1]
  if (!first?.app || !last?.body || first.body!==greeting || first.direction!=='in' ||
      first.channel!=='whatsapp' || !first.adId || !turns[0]?.team?.delivered ||
      turns[0].team.form || last.direction!=='out' || last.id!==turns[0].team.id ||
      +last.created_at!==+turns[0].team.at || +last.created_at>Date.now() ||
      +last.created_at-+first.created_at>=86_400_000 || new Set(rows.map(e=>e.id)).size!==rows.length) return false
  const restored=first.originalType==='unsupported' && first.receiptOpening
  if (!(restored || (first.originalType==='text' && first.nativeText && first.registered))) return false
  let cursor=turns.length
  for (const [i,e] of rows.entries()) {
    if (e.app!==first.app || e.channel!=='whatsapp' || !e.available || !e.id?.trim() ||
        /^(?:local-|followup:)/.test(e.id) || !e.intact || e.failed || !e.body?.trim() ||
        e.quote || e.quoteSender || (i>0 && (!(rows[i-1].created_at<e.created_at) ||
          e.originalType!=='text' || !e.nativeText || !e.plainExchange || e.registered || e.adId))) return false
    if (e.direction==='out') {
      if (!e.externalProof || !e.delivered || !e.deliveryReceipt) return false
      continue
    }
    const t=turns[--cursor]
    if (!t || e.direction!=='in' || !e.reviewable || (i>0 && !e.original) ||
        t.inbound_id!==e.id || +t.received!==+e.created_at || t.body!==e.body || t.resolved ||
        t.restricted || t.unsafeHistory || t.acknowledged || t.reviewProof==='failed' ||
        ('applicant_id' in t && t.applicant_id!==first.app) || ('channel' in t && t.channel!=='whatsapp') ||
        (cursor!==0 && t.team) || (t.reason && (i>0 || !restored || t.reason!==attachmentHold)) ||
        (t.storedReason && (i>0 || !restored || t.storedReason!==attachmentHold))) return false
    if (t.status) {
      const sent=rows[i+1]
      if (i!==0 || t.status!=='sent' || !t.claimed || !t.sent_at || t.claimed<=t.received ||
          sent?.direction!=='out' || sent.body!==intro || sent.body!==t.reply || !t.outbound_id ||
          sent.id!==t.outbound_id || t.claimed>sent.created_at || sent.created_at>t.sent_at ||
          !rows[i+2] || t.sent_at>=rows[i+2].created_at) return false
    } else if (t.claimed || t.sent_at || t.reply || t.outbound_id) return false
  }
  return cursor===0
}

export function answeredAvailability(turns:Turn[],events:OutsideEvent[],tail:number) {
  const reply=events[tail]
  if (!reply?.body || !fullOnly.test(reply.body.trim()) || events[tail+1]?.app===reply.app ||
      !availability.test(turns[0]?.body.trim())) return false
  if (turns.length===2 && !turns[1].status && tail>=2 && events[tail-3]?.app!==reply.app) {
    const rows=events.slice(tail-2,tail+1)
    return +turns[0].received-+turns[1].received<=60_000 && originalThread(turns,rows)
  }
  // The standard intake question can precede the applicant's preference.
  // Check the whole intervening line, including whether it contains any
  // further question. A yes to vehicle ownership never indicates consent.
  if (turns.length!==3 || !turns[2].status || tail<4 || events[tail-5]?.app===reply.app ||
      +turns[0].received-+turns[1].received>60_000) return false
  const town=/^yes\s+([a-z][a-z '-]{1,45})$/i.exec(turns[1].body.trim())?.[1]
  return !!town && !!zoneForLocality(town) && originalThread(turns,events.slice(tail-4,tail+1))
}
