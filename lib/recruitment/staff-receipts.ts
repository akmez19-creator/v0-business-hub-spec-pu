import type { OutsideEvent } from './outside-reply'
import type { Turn } from './store'
import { isStaffForm, staffFormFacts } from './staff-form'
import { priorStop } from './protected-input'
import { attachmentHold, CHECKED, PRIVATE_REVIEW } from './pending'

// The first three lines of a partial questionnaire can be unlabelled.
// Validate every line before using the normal staff-form checks. A line
// such as "25 years old" supplies no locality. Do not retain age or contact.
export function receiptForm(text:string) {
  if (!text || text.length>1300 || /[?@#<>]|\p{Cf}/u.test(text) ||
      priorStop(text.replace(/[^\p{L}\d]+/gu,' '))) return null
  const lines=text.split(/\r?\n/).map(l=>l.trim()).filter(Boolean)
  const [name,area,phone,...fields]=lines
  if (lines.length!==10 || !/^[\p{L}][\p{L} .’'-]{1,78}$/u.test(name) ||
      /\b(?:no|not|don't|dont|never|don’t|no longer|pas|nepli|mo|stop|cannot|work|yes)\b/i.test(name) ||
      !/^(?:\+?230 ?)?5\d{7}$/.test(phone)) return null
  const age=/^\d{1,3}(?: +(?:years?|yrs?) +old)?$/i.test(area)
  if (!age && !/^[\p{L}][\p{L} .’'-]{1,60}$/u.test(area)) return null
  const patterns=[
    /^driving licen[cs]e *: *(?:car|motorcycle|both)$/i,
    /^own vehicle *: *(?:yes|no)$/i,
    /^(?:type|type of vehicle|vehicle type) *: *[a-z0-9 -]{2,50}$/i,
    /^(?:previous )?delivery experience *: *(?:yes|no)$/i,
    /^currently employed *: *(?:yes|no)$/i,
    /^availability *: *(?:full|part)[ -]time$/i,
    /^(?:earliest )?starting date *: *(?:immediately|asap|now|today|tomorrow)$/i,
  ]
  if (!patterns.every((pattern,i)=>pattern.test(fields[i]))) return null
  fields[2]=fields[2].replace(/^type *:/i,'Type of vehicle:')
  const form=['Full name: '+name,...(age?[]:['Residential area: '+area]),...fields].join('\n')
  const facts=staffFormFacts(form)
  if (!facts?.vehicle || !facts.licence || !facts.availability || (!age && !facts.home)) return null
  return {form,facts}
}

type Event=OutsideEvent & {unowned:boolean}
export type Receipts={id:string,body:string,at:Date}[]

// Only this exact, uninterrupted staff exchange can continue. Leave the
// external-reply hold in place for every other sender and every other path.
export function verifyStaffReceipts(turns:Turn[],events:Event[]) {
  const [opening,form,answer,noted,receipt,sent]=events
  const t=turns[turns.length-2],first=turns[turns.length-1]
  if (!t || !receipt || !opening.unowned || opening.channel!=='whatsapp' ||
      !first.team?.form || !first.team.delivered || first.team.id!==form.id ||
      !t.team?.delivered || t.team.id!==receipt.id || t.team.form ||
      first.body!=='Hello! Can I get more info on this?' || !opening.registered ||
      first.status || first.claimed || first.sent_at || first.outbound_id || first.reply || first.reason ||
      first.storedReason && first.storedReason!==attachmentHold && first.storedReason!==CHECKED ||
      [t,first].some(x=>x.restricted || x.resolved || x.unsafeHistory ||
        ('channel' in x && x.channel!=='whatsapp')) ||
      !isStaffForm(form.body??'') || noted.body!=='Noted' || receipt.body!=='Will get back to you' ||
      +receipt.created_at-+noted.created_at>60000 || +answer.created_at-+opening.created_at>=7*86400000 ||
      +receipt.created_at-+answer.created_at>=86400000 || !receiptForm(t.body)) return
  const prefix=events.slice(0,5)
  if (new Set(prefix.map(e=>e.id)).size!==5 ||
      prefix.some((e,i)=>!e.id || e.id.startsWith('local-') || !e.intact || e.failed ||
        !e.nativeText || (!e.reviewable && !(e.direction==='out' && e.externalProof && e.delivered)) || e.quote || (i>0 && !e.plainExchange) ||
        (i>0 && e.created_at<=events[i-1].created_at) || +e.created_at>Date.now()) ||
      [form,noted,receipt].some(e=>e.direction!=='out' || !e.externalProof || !e.delivered) ||
      !answer.original || [opening,answer].some((e,i)=>{
        const source=i===0?first:t
        return e.direction!=='in' || e.id!==source.inbound_id || e.body!==source.body || +e.created_at!==+source.received
      })) return
  if (sent) {
    // After a successful follow-up, recognise our own exact tracked answer
    // so that the applicant's next turn can use their original form.
    if (t.status!=='sent' || !t.sent_at || !t.claimed || t.claimed<=receipt.created_at ||
        sent.direction!=='out' || !sent.delivered || sent.failed || !sent.intact || !sent.nativeText ||
        !sent.plainExchange || sent.id!==t.outbound_id || !t.reply || sent.body!==t.reply ||
        sent.created_at<=receipt.created_at) return
    delete t.team
  } else if (turns.length!==2 || !opening.available || t.acknowledged || t.status || t.claimed ||
      t.sent_at || t.outbound_id || t.reply || (t.reason && t.reason!==CHECKED && t.reason!==PRIVATE_REVIEW)) return
  t.staffReceipts=[noted,receipt].map(e=>({id:e.id,body:e.body!,at:e.created_at}))
}
