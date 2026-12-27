import { zoneForLocality } from '../ads-region-zones'
import type { PrivateEvent } from './private-history'
import type { Turn } from './store'
import { attachmentHold, CHECKED, CHANNEL_HELD, FOLLOWUP_HELD, maxWait, PRIVATE_REVIEW } from './pending'

const greeting='Hello! Can I get more info on this?'
const question='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?'

const interest=/^(?:(?:je suis )?(?:interec|interessee?|interesee?)(?: (?:par|pour) (?:ce poste|le poste(?: de livreur)?|le travail))?|(?:ca|cela|ce poste) m'?interesse|je (?:veux|souhaite|voudrais) postuler(?: (?:pour ce poste|au poste de livreur))?)$/
const motorcycle=/^(?:oui,? )?(?:j'?ai|j ai|je possede) (?:une|ma(?: propre)?) (?:moto|motocyclette)$/

// A pair of directory names may mean a suburb and town or two separate
// locations. The safe next step is a question. Never pick one as a fact.
function twoLocalities(text:string) {
  if (!/^[a-z]+(?:[' ][a-z]+|, ?[a-z]+)*$/.test(text) || zoneForLocality(text)) return false
  const known=(s:string)=>s!=='fuel' && s!=='modern' && !!zoneForLocality(s)
  const pair=(a:string,b:string)=>a!==b && known(a) && known(b)
  const parts=text.split(/, ?| (?:ou|et) /)
  if (parts.length!==1) return parts.length===2 && pair(parts[0],parts[1])
  const names=text.split(' ')
  return names.some((_,i)=>i>0 && pair(names.slice(0,i).join(' '),names.slice(i).join(' ')))
}
function matches(body:string|null,index:number) {
  if (index===0 || index===5) return body===greeting
  if (index===1) return body===question
  if (!body || body.length>100 || !/^[\p{Script=Latin} ',’.!]+$/u.test(body)) return false
  const text=body.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
    .replace(/’/g,"'").trim().replace(/ *[.!]+$/,'').replace(/ +/g,' ')
  if (index===2) return interest.test(text)
  return index===3 ? twoLocalities(text) : motorcycle.test(text)
}
const reviewable=new Set([CHECKED,CHANNEL_HELD,FOLLOWUP_HELD])
type Event=PrivateEvent & {adId?:string|null, available?:boolean}

// Only the original registered enquiry, our tracked question, the three
// answers and a delayed repeat. This proves no locality or appointment.
export function verifiedRepeatGreeting(turns:Turn[], events:Event[], tail:number, sender?:string):boolean {
  if (turns.length!==5 || tail<5 || !events[tail]?.app) return false
  const app=events[tail].app, now=Date.now()
  if (events[tail-6]?.app===app || events[tail+1]?.app===app) return false
  const rows=events.slice(tail-5,tail+1)
  const [start,reply,first,,last,repeat]=rows
  if (!start.registered || !start.adId?.trim() || new Set(rows.map(e=>e.id)).size!==6 ||
      !(now-+start.created_at<maxWait && +repeat.created_at<=now) ||
      +last.created_at-+first.created_at>60_000 || +repeat.created_at-+last.created_at<=60_000) return false

  const sent=turns[4]
  if (sent.status!=='sent' || sent.reply!==question || sent.outbound_id!==reply.id ||
      !sent.claimed || !sent.sent_at || !(sent.received<sent.claimed && sent.claimed<=reply.created_at &&
        reply.created_at<=sent.sent_at && sent.sent_at<first.created_at)) return false

  return rows.every((e,i)=>{
    if (e.app!==app || e.channel!=='whatsapp' || !e.unowned || e.available===false ||
        !e.id?.trim() || /^(?:local-|followup:)/.test(e.id) || !matches(e.body,i) ||
        !e.intact || !e.nativeText || e.failed || e.verifiedMedia || e.verifiedMessengerQuote ||
        (i>0 && !(e.created_at>rows[i-1].created_at))) return false
    // Locally persisted WhatsApp sends can retain a provisional timestamp.
    // Require the tracked claim interval and send proof in that case.
    if (i===1) return e.direction==='out' && e.delivered && (e.reviewable || e.externalProof) && e.plainExchange && !e.adId &&
      !e.registered && !e.quote && !e.quoteSender && e.originalType==='text' && !e.recoveredText

    const t=turns[i===0?4:5-i]
    if (e.direction!=='in' || !e.reviewable || t.inbound_id!==e.id || t.body!==e.body || +t.received!==+e.created_at ||
        t.team || t.restricted || t.resolved || t.unsafeHistory || t.acknowledged || t.reviewProof==='failed' ||
        ('channel' in t && t.channel!=='whatsapp') || ('applicant_id' in t && t.applicant_id!==app) ||
        (i>0 && (t.status || t.claimed || t.reply || t.sent_at || t.outbound_id))) return false
    const middle=i>=2 && i<=4
    const duplicate=e.originalType==='unsupported' && (e.registered || e.recoveredText)
    if (e.originalType!=='text' && !duplicate) return false
    if (t.reason && !(i>0 && (reviewable.has(t.reason) || t.reason===PRIVATE_REVIEW ||
        (t.reason===attachmentHold && (duplicate || middle && !!e.quote))))) return false
    if (t.storedReason && t.storedReason!==t.reason &&
        !(middle && !t.reason && reviewable.has(t.storedReason))) return false

    if (e.registered) return e.adId===start.adId && !e.original && !e.quote && !e.quoteSender &&
      !e.plainExchange && !e.recoveredText
    if (e.adId) return false
    if (e.quote || e.quoteSender) return middle && e.originalType==='text' && !e.recoveredText &&
      !e.original && !e.plainExchange && e.quote===reply.id && !!sender && /^\d{5,15}$/.test(sender) && e.quoteSender===sender
    if (duplicate) return middle && !!e.recoveredText && !e.original && !e.plainExchange
    return !e.recoveredText && e.original && e.plainExchange
  })
}
