import type { OutsideEvent } from './outside-reply'
import type { Turn } from './store'
import { isStaffForm, staffFormFacts } from './staff-form'
import { priorStop } from './protected-input'
import { attachmentHold, CHANNEL_HELD, CHECKED, FOLLOWUP_HELD, PRIVATE_REVIEW } from './pending'

// The first three lines of a partial questionnaire can be unlabelled.
// Validate every line before using the normal staff-form checks. A line
// such as "25 years old" supplies no locality. Do not retain age or contact.
export function receiptForm(text:string) {
  if (!text || text.length>1300 || /[?@#<>]|\p{Cf}/u.test(text) ||
      priorStop(text.replace(/[^\p{L}\d]+/gu,' '))) return null
  const lines=text.split(/\r?\n/).map(l=>l.trim()).filter(Boolean)
  // A complete response in the exact order of the eleven staff fields
  // has separate age and home lines. Never shift answers around a gap.
  if (lines.length===11) {
    const [name,age,home,phone,licence,own,kind,experience,employed,availability,start]=lines
    if (!/^\d{1,3}(?: (?:yrs?|years?|ans)(?: old)?)?$/i.test(age) ||
        !/^[\p{L}][\p{L} .’'-]{1,60}$/u.test(home) || !/^(?:car|motorcycle|both)$/i.test(licence) ||
        ![own,experience,employed].every(s=>/^(?:yes|no)$/i.test(s)) ||
        !/^(?:car|motorcycle|motorbike|bike|scooter|van|none|ek[1-9])$/i.test(kind) ||
        !/^(?:full|part)[ -]time$/i.test(availability) ||
        !/^(?:immediately|asap|now|today|tomorrow|any ?time)$/i.test(start)) return null
    // A chassis code isn't proof of ownership. Only use the explicit
    // answer to the ownership question, never infer it from the car.
    const model=/^ek[1-9]$/i.test(kind)
    if (model && !/^yes$/i.test(own)) return null
    return receiptForm([name,home,phone,'Driving licence: '+licence,'Own vehicle: '+own,
      'Type: '+(model?'car':kind),'Delivery experience: '+experience,'Currently employed: '+employed,
      'Availability: '+availability,'Starting date: '+start].join('\n'))
  }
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
    /^(?:earliest )?starting date *: *(?:immediately|asap|now|today|tomorrow|any ?time)$/i,
  ]
  if (!patterns.every((pattern,i)=>pattern.test(fields[i]))) return null
  fields[2]=fields[2].replace(/^type *:/i,'Type of vehicle:')
  const form=['Full name: '+name,...(age?[]:['Residential area: '+area]),...fields].join('\n')
  const facts=staffFormFacts(form)
  if (!facts?.vehicle || !facts.licence || !facts.availability || (!age && !facts.home)) return null
  return {form,facts}
}

type Event=OutsideEvent & {unowned:boolean,quoteSender:string|null,receiptOpening:boolean,originalType:string,rawUnavailable:boolean}
const noSend=new Set([CHECKED,CHANNEL_HELD,FOLLOWUP_HELD,attachmentHold])
export type Receipts={id:string,body:string,at:Date}[]

// Only this exact, uninterrupted staff exchange can continue. Leave the
// external-reply hold in place for every other sender and every other path.
export function verifyStaffReceipts(turns:Turn[],events:Event[],sender?:string) {
  const [opening,form,answer,noted,receipt,sent]=events
  const t=turns[turns.length-2],first=turns[turns.length-1]
  if (!t || !receipt || opening.channel!=='whatsapp' || !first.team?.form || noted.body!=='Noted' ||
      receipt.body!=='Will get back to you') return
  const restored=opening.receiptOpening && opening.originalType==='unsupported' && opening.rawUnavailable
  if (!opening.registered && !restored) return 'The staff form was found. Its opening message could not be verified against a registered job ad.'
  if (!receiptForm(t.body)) return 'The team acknowledged a form. Check incomplete or unrecognised answers before continuing.'
  if (!opening.unowned || opening.channel!=='whatsapp' ||
      !first.team?.form || !first.team.delivered || first.team.id!==form.id ||
      !t.team?.delivered || t.team.id!==receipt.id || t.team.form ||
      first.body!=='Hello! Can I get more info on this?' ||
      first.status || first.claimed || first.sent_at || first.outbound_id || first.reply || (first.reason && !noSend.has(first.reason)) ||
      first.storedReason && !noSend.has(first.storedReason) ||
      [t,first].some(x=>x.restricted || x.resolved || x.unsafeHistory ||
        ('channel' in x && x.channel!=='whatsapp')) ||
      !isStaffForm(form.body??'') || noted.body!=='Noted' || receipt.body!=='Will get back to you' ||
      +receipt.created_at-+noted.created_at>60000 || +answer.created_at-+opening.created_at>=7*86400000 ||
      +receipt.created_at-+answer.created_at>=86400000) return 'The form or its acknowledgements have a conflicting status or timestamp.'
  // The native quote is accepted only on the applicant's answer to
  // this exact delivered form and only from the verified business line.
  const quoted=answer.quote===form.id && !!sender && sender===answer.quoteSender &&
    !answer.original && !answer.plainExchange && !answer.registered
  if (!opening.nativeText && !opening.receiptOpening) return 'Check the original job ad greeting. WhatsApp could not verify the complete message.'
  if (!answer.nativeText || (!answer.original && !quoted)) return 'Check the original questionnaire answer and any message it quotes.'
  const prefix=events.slice(0,5)
  if (new Set(prefix.map(e=>e.id)).size!==5 ||
      prefix.some((e,i)=>!e.id || e.id.startsWith('local-') || !e.intact || e.failed ||
        e.app!==opening.app || e.channel!=='whatsapp' ||
        (!e.nativeText && !(i===0 && e.receiptOpening)) ||
        (!e.reviewable && !(e.direction==='out' && e.externalProof && e.delivered)) ||
        (!(i===2 && quoted) && (e.quote || e.quoteSender || (i>0 && !e.plainExchange))) ||
        (i>0 && e.created_at<=events[i-1].created_at) || +e.created_at>Date.now()) ||
      [form,noted,receipt].some(e=>e.direction!=='out' || !e.externalProof || !e.delivered) ||
      (!answer.original && !quoted) || [opening,answer].some((e,i)=>{
        const source=i===0?first:t
        return e.direction!=='in' || e.id!==source.inbound_id || e.body!==source.body || +e.created_at!==+source.received
      })) return 'The original WhatsApp messages or delivery records could not be matched to the staff exchange.'
  if (sent) {
    // After a successful follow-up, recognise our own exact tracked answer
    // so that the applicant's next turn can use their original form.
    if (t.status!=='sent' || !t.sent_at || !t.claimed || t.claimed<=receipt.created_at ||
        sent.direction!=='out' || !sent.delivered || sent.failed || !sent.intact || !sent.nativeText ||
        !sent.plainExchange || sent.id!==t.outbound_id || !t.reply || sent.body!==t.reply ||
        sent.created_at<=receipt.created_at) return
    delete t.team
  } else if (turns.length!==2 || !opening.available || t.acknowledged || t.status || t.claimed ||
      t.sent_at || t.outbound_id || t.reply || (t.reason && !noSend.has(t.reason) && t.reason!==PRIVATE_REVIEW)) return 'The form was acknowledged, but an earlier action needs verification.'
  t.staffReceipts=[noted,receipt].map(e=>({id:e.id,body:e.body!,at:e.created_at}))
}
