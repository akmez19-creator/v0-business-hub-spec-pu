import type {Client} from 'pg'
import {zoneForLocality} from '../ads-region-zones'
import type {ApplicationEvent} from './application-events'
import {readerPrompt} from './channel-reader'
import {intakeFacts, isFormQuestion} from './intake'
import {attachmentHold, maxWait, PRIVATE_REVIEW, CHECKED} from './pending'
import {privateHistory,type PrivateEvent} from './private-history'
import {isDirectRiderApplication,recruitmentGreetingLanguage} from './routing'
import {isStaffForm} from './staff-form'
import type {Turn} from './store'
import {messengerUpload,whatsappUpload} from './upload-proof'
import {writtenApplication} from './written-application'

type Event=ApplicationEvent & PrivateEvent & {available:boolean, deliveryReceipt:boolean}
type Original=Pick<Event,'id'|'direction'|'created_at'|'body'|'attachmentOnly'>
export type UploadIntake={count:number,draft:string,originals:Original[]}
const blank='Please keep personal documents for the interview.'
const visit=/\b(?:interview|entretien|appointment|book|accept|attend|invite|reply yes|reschedule)\b/i
const routine=/^(?:I have my own (?:car|van|vehicle|motorcycle)|I have a valid driving licen[cs]e|(?:full|part)[- ]time(?: work)?)[.!]?$/i

// The caller has already checked the delivered staff questionnaire and
// captionless upload. Require both earlier questions and the original
// answers before omitting the vehicle and town questions.
function vehicleThenDocument(turns:Turn[],events:Event[]) {
  if (turns.length!==4 || events.length!==7) return false
  const [ad,opening,town,repeat,answer,form,file]=events
  const [,last,place,start]=turns
  if (file.channel!=='whatsapp' || file.originalType!=='document' || !file.attachmentOnly ||
      !last.team?.form || !form.nativeText || !ad.registered || ad.body!=='Hello! Can I get more info on this?' ||
      opening.body!=='Thanks for getting in touch about rider recruitment. Do you have your own vehicle? Which town or village do you live in?' ||
      repeat.body!=='Thanks for the details. Do you have your own vehicle?' ||
      !/^yes i have[.!]?$/i.test(answer.body?.trim()??'') ||
      +form.created_at-+answer.created_at>=86400000 || +file.created_at-+ad.created_at>=7*86400000) return false
  const locality=/^yes i have, i live in ([\p{L} .’'-]{2,55}?)[.!]?$/iu.exec(town.body?.trim()??'')?.[1]
  if (!locality || !zoneForLocality(locality) || !intakeFacts([{role:'applicant',text:locality}]).home) return false
  const incoming=(t:Turn,e:Event)=>!t.reason && !t.storedReason && e.direction==='in' && e.nativeText &&
    e.originalType==='text' && e.reviewable && (e===ad || e.original && e.plainExchange && !e.registered) &&
    t.inbound_id===e.id && t.body===e.body && +t.received===+e.created_at
  const tracked=(t:Turn,e:Event,next:Event)=>!t.team && t.status==='sent' && t.reply===e.body &&
    t.outbound_id===e.id && e.direction==='out' && e.delivered && e.nativeText && e.plainExchange &&
    !!t.claimed && !!t.sent_at && t.received<t.claimed && t.claimed<=e.created_at &&
    e.created_at<=t.sent_at && t.sent_at<next.created_at
  return incoming(start,ad) && tracked(start,opening,town) && incoming(place,town) &&
    tracked(place,repeat,answer) && incoming(last,answer) && !last.status && !last.claimed &&
    !last.sent_at && !last.outbound_id && !last.reply
}

// An upload never supplies an answer or consent. Require the original job
// opening, the delivered intake question and every intervening event. Only
// the unsent burst immediately following that question may contain files.
export function uploadIntake(turns:Turn[],events:Event[]):UploadIntake|null {
  const latest=turns[0],now=Date.now()
  const count=turns.findIndex(t=>t.team || t.status)
  if (!latest || count<1 || count>6 || turns.length>12 || events.length<=count+1 ||
      !(+latest.received<=now && now-+latest.received<maxWait) ||
      +latest.received-+turns[count-1].received>15*60_000 ||
      turns.some(t=>t.restricted || t.resolved || t.acknowledged || t.unsafeHistory || t.reviewProof==='failed')) return null
  const pending=events.slice(-count), files=pending.filter(e=>e.attachmentOnly)
  if (!files.length || files.length>4) return null
  const source=events[0], last=events[events.length-1], prompt=events[events.length-count-1]
  if (!['whatsapp','messenger'].includes(last.channel) ||
      events.some((e,i)=>!e.unowned || !e.available || e.channel!==last.channel || e.app!==last.app ||
        !e.id || /^(local-|followup:)/.test(e.id) || e.failed || e.quote || e.quoteSender ||
        (!e.attachmentOnly && (!e.intact || e.displayFile || e.verifiedMedia)) ||
        (i>0 && !(events[i-1].created_at<e.created_at))) ||
      new Set(events.map(e=>e.id)).size!==events.length ||
      !source.body || !source.reviewable || source.direction!=='in' ||
      !(source.registered ? recruitmentGreetingLanguage(source.body) :
        source.original && source.plainExchange && isDirectRiderApplication(source.body)) ||
      prompt.direction!=='out' || !prompt.body || !prompt.delivered || !prompt.plainExchange ||
      +latest.received-+prompt.created_at>=86400000) return null
  const question=turns[count]
  if (question.team) {
    if (!question.team.form || !question.team.delivered || question.team.id!==prompt.id ||
        +question.team.at!==+prompt.created_at || !isStaffForm(prompt.body) || !prompt.externalProof ||
        (last.channel==='whatsapp' && !prompt.deliveryReceipt)) return null
  } else if (question.status!=='sent' || question.outbound_id!==prompt.id || question.reply!==prompt.body ||
      visit.test(prompt.body) || !prompt.body.endsWith('?') || !(readerPrompt(prompt.body) || isFormQuestion(prompt.body))) return null
  const text:Turn[]=[]
  for (let i=0;i<count;i++) {
    const t=turns[i],e=pending[count-1-i]
    if (t.status || t.team || t.reply || t.claimed || t.outbound_id || t.sent_at ||
        e.direction!=='in' || e.id!==t.inbound_id || +t.received!==+e.created_at ||
        (t.storedReason && t.reason!==t.storedReason) ||
        (t.reason && ![PRIVATE_REVIEW,CHECKED,attachmentHold].includes(t.reason))) return null
    if (e.attachmentOnly) {
      if (!e.hasFile || !e.displayFile || t.body!==(e.body||'[Attachment]') ||
          ![PRIVATE_REVIEW,attachmentHold].includes(t.reason??'')) return null
    } else {
      if (!e.original || !e.plainExchange || e.body!==t.body) return null
      text.push(t)
    }
  }
  let draft:string
  if (!text.length && count===1 && vehicleThenDocument(turns,events)) {
    draft='Please reply in text. Do you have a valid driving licence? Are you looking for full-time or part-time work? '+blank
  } else if (!text.length) {
    // Without typed answers allow only the very first, verified exchange.
    if (turns.length!==count+1 || events.length!==count+2 || question.inbound_id!==source.id ||
        question.body!==source.body || +question.received!==+source.created_at || question.reason ||
        question.storedReason || (last.channel==='whatsapp' && !source.nativeText) ||
        (question.team ? question.status || question.claimed || question.reply || question.sent_at || question.outbound_id :
          !question.claimed || !question.sent_at || !(question.received<question.claimed &&
            question.claimed<=prompt.created_at && prompt.created_at<=question.sent_at && question.sent_at<pending[0].created_at))) return null
    draft=question.team
      ? 'Thanks for applying. Could you type your town, whether you have your own vehicle and a valid driving licence, and your full-time or part-time preference here? '+blank
      : 'Thanks for your message. Could you type your answer to the rider application question here? '+blank
  } else {
    const plain=events.filter(e=>!e.attachmentOnly)
    const history=[...text,...turns.slice(count)]
    if (plain.length!==events.length-files.length || plain.length!==history.length+history.filter(t=>t.status || t.team).length ||
        !privateHistory(history,plain,plain.length-1,undefined,history.length-1) ||
        history.some(t=>visit.test(t.reply??''))) return null
    const parts=text.map(t=>t.body.trim()).reverse()
    const labelled=parts.every(s=>s.includes(':')) ? writtenApplication(parts.join('\n')) : null
    const answers=labelled ?? (parts.every(s=>routine.test(s))
      ? intakeFacts(parts.map(s=>({role:'applicant' as const,text:s}))) : null)
    if (!answers || !Object.values(answers).some(Boolean)) return null
    // No personal text, file details or guessed facts can enter the reply.
    const missing=[
      !answers.vehicle && 'Do you have your own vehicle?',
      !answers.licence && 'Do you have a valid driving licence?',
      !answers.home && 'Which town or village do you live in?',
      !answers.availability && 'Are you looking for full-time or part-time work?',
    ].filter(Boolean)
    draft='Thanks for the details. '+(missing.slice(0,2).join(' ') ||
      'Which areas would you prefer to work in (North, Centre, West, South or East)?')
  }
  if (turns.some(t=>t.reply===draft)) return null
  const originals=events.map(({id,direction,created_at,body,attachmentOnly})=>({id,direction,created_at,body,attachmentOnly}))
  return {count,draft,originals}
}

// The worker already rebuilt the evidence. Check the channel again inside
// the claim transaction in case a new message arrived or a caption changed.
export async function confirmUpload(db:Pick<Client,'query'>,owner:string,contact:string,channel:string,proof:UploadIntake) {
  const expected=proof.originals.slice().reverse()
  const {rows}=await db.query(channel==='whatsapp'
    ? `select id,direction,body,created_at,status,(${whatsappUpload}) as file from public.whatsapp_messages m
        where phone_number_id=$1 and wa_id=$2
        order by created_at desc,id desc limit $3`
    : `select mid as id,direction,body,created_at,(${messengerUpload}) as file from public.messenger_messages m
        where page_id=$1 and psid=$2 order by created_at desc,mid desc limit $3`,[owner,contact,expected.length+1])
  return rows.length===expected.length && rows.every((m,i)=>{
    const e=expected[i]
    return m.id===e.id && m.direction===e.direction && +m.created_at===+e.created_at &&
      m.body===e.body && m.file===e.attachmentOnly && (channel==='messenger' ||
        (m.direction==='in' ? m.status===null : ['sent','read','delivered'].includes(m.status)))
  })
}
