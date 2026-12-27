import { zoneForLocality } from '../ads-region-zones'
import { readerPrompt } from './channel-reader'
import { isFormQuestion } from './intake'
import { attachmentHold, maxWait, PRIVATE_REVIEW } from './pending'
import type { PrivateEvent } from './private-history'
import { protectedInput } from './protected-input'
import { isDirectRiderApplication, recruitmentGreetingLanguage } from './routing'
import { isStaffForm } from './staff-form'
import type { Turn } from './store'

export type PrivateMediaEvent=PrivateEvent & {
  available:boolean, verifiedDocument:boolean, originalType:string,
  editTarget:string|null, editedBody:string|null
}

const day=86_400_000
const visit=/\b(?:interview|appointment|entretien|rendez[- ]vous|reply yes|booked|reschedule|confirm attendance)\b/i
const sensitive=/passport|passeport|identit|national|morali|certificat|permis|licen[sc]e|bank|medical|salaire|salary|statement|invoice|receipt|payment|address|adresse|brn|releve|payslip|complaint|refund|order|produit|commande|cancel|forwarded|edited|card|carte|stop|\b(?:id|nic|nid|cin|mnic|pin|otp)(?:\b|\d|copy|scan)/i
function safeFilename(name:string) {
  if (!/^[\p{Script=Latin}][\p{Script=Latin} 0-9_()’-]{0,95}\.pdf$/iu.test(name)) return false
  const words=name.slice(0,-4).normalize('NFD').replace(/\p{M}/gu,'').replace(/[^a-zA-Z0-9]+/g,' ')
  const spaced=words.replace(/([a-z])([A-Z])/g,'$1 $2')
  return !sensitive.test(words) && !sensitive.test(spaced) && !/(?:\d\D*){5}/.test(name) && !protectedInput(spaced)
}

function intake(text:string) {
  if (!text.endsWith('?') || visit.test(text)) return false
  if (readerPrompt(text) || (!text.startsWith('Thanks for sending your rider application details. ') && isFormQuestion(text))) return true
  const pair=/^Thanks, I[’']ve noted ([\p{L} '’-]{2,50}) and the (?:car|van|motorcycle|scooter|Yaris)\. Do you have a valid driving licence, and are you looking for full-time or part-time work\?$/u.exec(text)
  return !!pair && !!zoneForLocality(pair[1])
}
function routine(text:string,prompt:string,form:boolean) {
  const answer=text.trim().replace(/[.!]$/,'')
  if (/^(?:full|part)[- ]time(?: to start| work)?$/i.test(answer)) return form || /part[- ]time/i.test(prompt)
  if (/^I have a valid driving licen[cs]e$/i.test(answer)) return form || /licen[cs]e/i.test(prompt)
  return /^I have my own (?:car|van|vehicle|motorcycle)$/i.test(answer) && (form || /own vehicle/i.test(prompt))
}

// Verify a single native upload in the same unanswered intake. The caller
// may ask for a written answer only. No file, URL or name goes to a provider.
export function privateMedia(turns:readonly Turn[],events:readonly PrivateMediaEvent[],tail:number):boolean {
  const latest=turns[0],file=events[tail],now=Date.now()
  if (!file?.app || file.channel!=='whatsapp' || events[tail+1]?.app===file.app || !latest ||
      turns.length>12 || ![attachmentHold,PRIVATE_REVIEW].includes(latest.reason??'') ||
      !(+latest.received<=now && now-+latest.received<maxWait) || file.direction!=='in' ||
      file.original || file.registered || file.plainExchange || file.nativeText || file.externalProof ||
      file.reviewable || file.delivered || file.verifiedMedia===file.verifiedDocument) return false
  if (file.verifiedDocument) {
    if (file.originalType!=='document' || file.body!==latest.body || !safeFilename(latest.body)) return false
  } else if (!file.verifiedMedia || !['image','audio'].includes(file.originalType) ||
      latest.body!=='[Attachment]' || (file.body!==null && file.body!=='')) return false

  const index=turns.findIndex(t=>!!t.status || !!t.team)
  const prompt=events[tail-index]
  if ((index!==1 && index!==2) || !prompt?.body || !(+latest.received-+prompt.created_at<day) ||
      +latest.received-+turns[index-1].received>15*60_000) return false
  const form=!!turns[index].team
  if (form ? !isStaffForm(prompt.body) : !intake(prompt.body)) return false
  if (index===2 && !routine(turns[1].body,prompt.body,form)) return false

  let cursor=tail
  const ids=new Set<string>()
  function take(id:string,direction:'in'|'out') {
    const e=events[cursor--]
    if (!e || e.app!==file.app || e.channel!==file.channel || !e.available || !e.unowned ||
        !id?.trim() || /^(?:local-|followup:)/.test(id) || ids.has(id) || e.id!==id || e.direction!==direction ||
        !e.intact || e.failed || e.quote || e.quoteSender || e.verifiedMessengerQuote || e.editTarget || e.editedBody ||
        !(+latest.received-+e.created_at<7*day) ||
        (events[cursor]?.app===file.app && !(events[cursor].created_at<e.created_at)) ||
        (e!==file && (e.verifiedMedia || e.verifiedDocument || e.originalType!=='text' || !e.nativeText))) return null
    ids.add(id)
    return e
  }
  for (const [i,t] of turns.entries()) {
    const end=i ? +turns[i-1].received : now+1
    if (t.restricted || t.resolved || t.unsafeHistory || t.reviewProof==='failed' || t.acknowledged ||
        (i && (t.reason || t.storedReason || !t.body.trim() || protectedInput(t.body) || visit.test(t.body) ||
          /\[|\]|https?:|@|(?:\d\D*){5}/i.test(t.body))) ||
        (t.storedReason && t.reason!==t.storedReason) ||
        ('applicant_id' in t && t.applicant_id!==file.app) || ('channel' in t && t.channel!==file.channel) ||
        (i<index && (t.team || t.status)) || (i>index && !t.status)) return false
    if (t.status) {
      if (t.team || t.status!=='sent' || !t.reply || !t.outbound_id || !t.claimed || !t.sent_at ||
          !intake(t.reply) || !(t.received<t.claimed && t.claimed<=t.sent_at && +t.sent_at<end)) return false
      const sent=take(t.outbound_id,'out')
      if (!sent?.delivered || !sent.plainExchange || sent.body!==t.reply ||
          !(t.claimed<=sent.created_at && sent.created_at<=t.sent_at)) return false
    } else {
      if (t.claimed || t.sent_at || t.outbound_id || t.reply) return false
      if (t.team) {
        if (i!==index || !t.team.form || !t.team.delivered || +t.team.at!==+prompt.created_at ||
            +t.team.at-+t.received>=day) return false
        const sent=take(t.team.id,'out')
        if (!sent?.delivered || !sent.externalProof || !sent.plainExchange) return false
      }
    }
    const e=take(t.inbound_id,'in')
    if (!e || +e.created_at!==+t.received) return false
    if (i===0) continue
    if (!e.reviewable || e.body!==t.body || e.externalProof) return false
    if (e.registered) {
      if (i!==turns.length-1 || !recruitmentGreetingLanguage(t.body)) return false
    } else if (!e.original || !e.plainExchange ||
        (i===turns.length-1 && !isDirectRiderApplication(t.body))) return false
  }
  const older=events[cursor]
  return older?.app!==file.app || +latest.received-+older.created_at>=7*day
}
