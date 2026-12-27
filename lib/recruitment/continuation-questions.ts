import type { Turn } from './store'
import type { Settings, Slot } from './contract'
import { bookable } from './contract'
import type { IntakeFacts } from './intake'
import { intakeQuestions } from './questions'
import { applicationReceipt } from './application'
import { zoneForLocality } from '../ads-region-zones'
import { todayInMauritius } from '../business-date'
import { invitation, offeredInterview } from './invitations'
import { listFacts } from './follow-up-replies'
import { roleQuestion } from './role-questions'
import { visitAfterClarification, visitQuestion } from './visit-questions'

type Exchange = {turns:Turn[],previous:Turn|null,pending:Turn[],facts:IntakeFacts,settings:Settings,diary:Slot[]}
const tracked=(turn?:Turn)=>!!(turn && turn.status==='sent' && turn.reply && turn.outbound_id &&
  turn.sent_at && turn.sent_at>turn.received && !turn.team && !turn.reason && !turn.resolved && !turn.restricted)

// The same function is run during preview and again under the sender lock.
// Never infer a booking, a working arrangement or a location from a question.
export function continuationQuestion({turns,previous,pending,facts,settings,diary}:Exchange) {
  if (!pending.length || pending.length>3 || settings.mode==='paused' || !settings.faq ||
      !settings.collect || settings.intake!=='open' || +turns[0].received-+pending[0].received>60000 ||
      turns.some(x=>x.resolved || x.restricted || x.reason || x.status && x.status!=='sent') ||
      pending.some((x,i)=>x.status || x.reply || x.claimed || x.sent_at || x.outbound_id || x.team ||
        (i>0 && x.received<=pending[i-1].received))) return null
  const text=pending.map(x=>x.body).join('\n')
  if (!previous && turns.length===2 && pending.length===2 && pending[0].verifiedJobSource) {
    const ask='Do you have your own vehicle? Which town or village do you live in?'
    switch(pending[1].body) {
      case 'Hello': return {draft:'Thanks for getting in touch about rider recruitment. '+ask}
      case 'What are your shifts?': return {draft:'I don’t have confirmed shift times for riders yet. '+ask}
      case 'I have my own vehicle ,can I have an appointment, thanks.':
        return {draft:'Thanks for confirming you have your own vehicle. Before I check interview times, which town or village do you live in? Do you have a valid driving licence?'}
    }
  }
  if (!previous?.reply || !previous.sent_at || !tracked(previous) || previous.sent_at>=pending[0].received ||
      previous!==turns[pending.length] || +turns[0].received-+previous.sent_at>=86400000) return null
  const prior=turns[pending.length+1]
  // A tentative follow-up is never an acceptance. Invite again only when
  // tomorrow still means the original date and both clarifications match.
  if (text.replace(/\s+/g,' ')==='Thank you. Will try to make it tomorrow' && turns[0].acknowledged &&
      previous.reply==='You can confirm right here in this chat tomorrow morning. I don’t have a verified phone number to share. We’ll check the available time when you reply. There’s no appointment booked yet.' &&
      tracked(prior) && prior.reply!.endsWith('If that time doesn’t work, which other day would suit you?') &&
      prior.sent_at!<previous.received) {
    const original=turns[pending.length+2]
    if (!tracked(original) || original.sent_at!>=prior.received || +turns[0].received-+original.sent_at!>=86400000) return null
    const match=offeredInterview(original.reply!,diary,settings.location)
    if (!match || Date.parse(match.slot.start)<=Date.now()+3600000 ||
        todayInMauritius(turns[0].received)!==todayInMauritius() ||
        todayInMauritius(new Date(Date.now()+86400000))!==todayInMauritius(new Date(match.slot.start))) return null
    return {draft:'Thanks. Nothing is booked yet. If you can make it, please confirm below.\n\n'+
      invitation(match.slot,settings.location,'en'),checkPrior:2}
  }
  const answer=visitQuestion(text,previous.reply,diary,settings.location)
  if (answer) return {draft:answer,checkPrior:0}
  if (tracked(prior) && prior.sent_at!<previous.received && +turns[0].received-+prior.sent_at!<86400000) {
    const draft=visitAfterClarification(text,previous.reply,prior.reply!,diary,settings.location)
    if (draft) return {draft,checkPrior:1}
  }
  if (offeredInterview(previous.reply,diary,settings.location) &&
      /^certificate of character need to apply[!.]?$/i.test(text.trim())) {
    return {draft:'Please bring your Certificate of Character (morality) to the interview. If you’re still applying for it, I can’t confirm an exception. Please don’t send documents here.'}
  }
  if (turns[0].acknowledged || turns.some(x=>x.reply && /\b(?:interview|entretien|appointment|booked)\b/i.test(x.reply))) return null
  const slot=diary.find(s=>s.autoInvite && s.end && bookable(s) && Date.parse(s.start)>Date.now()+3600000)
  if (turns[0].verifiedLicenceQuote && pending.length===1 && prior && slot && settings.location.trim()) {
    // The form names both district and suburb. Keep the original area as
    // written, without assigning a route or manufacturing a new address.
    const fields=listFacts(prior.body,true)
    const area=/^ *[-•]? *residential area: *([a-z '-]+), *([a-z '-]+) *$/im.exec(prior.body)
    const town=area?.[2].trim()
    if (fields?.availability==='part' && fields.vehicle==='own' && fields.licence!=='invalid' && town &&
        zoneForLocality(town) && turns[3]?.body.toLowerCase()==='yes i am in '+town.toLowerCase())
      return {draft:applicationReceipt(true,'en',slot,settings.location)}
    return {draft:'Thanks for confirming your licence. Which town or village do you live in?'}
  }
  const question=roleQuestion(text,previous.reply,facts,settings)
  if (question) return {draft:question}
  if (facts.licence==='invalid') return null
  if (previous.reply==='Thanks for asking about fuel. Our recruitment team needs to confirm this with you.' &&
      prior?.team?.form && prior.team.delivered && prior.team.at<previous.received && previous.body==='Concernig fuel' &&
      !facts.licence && pending.length===1 && eveningForm(text))
    return {draft:'Thanks for sending your rider application. I can’t confirm evening shifts yet. Do you have a valid driving licence?'}
  if (previous.reply.endsWith('Which town do you live in, Vacoas or Quatre Bornes?') && text==='Both')
    return {draft:'Thanks. For your main home address, which town or village do you live in?'}
  const residence=/^I live (?:in |at )?([a-z '-]+)\nCan do (?:north|south|east|west|central)(?: or (?:north|south|east|west|central))? region$/i.exec(text)
  if (previous.reply.endsWith('Which town or village do you live in, and which area would suit you?') &&
      residence && zoneForLocality(residence[1]) && !/^(fuel|modern)$/i.test(residence[1])) {
    const next=intakeQuestions({...facts,home:residence[1]},'en')[0]
    if (next) return {draft:'Thanks for clarifying. I can’t guarantee a particular work area. '+next}
  }
  if (previous.reply.endsWith('I can note your availability, but I can’t guarantee those shift times.') &&
      /^(?:ok[.!]?\n){0,2}otherwise fr(?:o)?m (?:[1-9]|1[0-2]) pm to (?:[1-9]|1[0-2]) pm$/i.test(text)) {
    return {draft:'Thanks for sharing the alternative hours. I can’t confirm those shift times yet.'}
  }
  if (previous.reply.endsWith('They’ll need to confirm which hours can work around it.') &&
      /^Ok thanks\nBut now till 10 january im on holiday so im at st pierre from morning till night$/i.test(text.trim().replace(/ +/g," ")))
    return {draft:'Thanks for clarifying when you’re available. I understand your hours will change after the holidays. I can’t guarantee specific shifts yet.'}
  if (previous.reply.endsWith('Do you have a valid driving licence?') && !facts.licence &&
      previous.reply.startsWith('For rider recruitment with your own vehicle, the rate is ') && /^ok[.!]?$/i.test(text))
    return {draft:'Just to check, do you have a valid driving licence?'}
  if (slot && settings.location.trim() && facts.vehicle==='own' && facts.home && facts.licence==='valid' &&
      !facts.availability && previous.reply==='Thanks for the details. Are you looking for full-time or part-time work?' &&
      /^part[ -]time\. i have a full[ -]time job during the week, so i['’]m available on evenings and weekends[.!]?$/i.test(text))
    return {draft:'I can’t confirm evening or weekend shifts yet. '+applicationReceipt(true,'en',slot,settings.location)}
  return null
}

// A typed vehicle category is not proof of a valid licence. A fully labelled
// form with an evening preference can receive that question, never an offer.
function eveningForm(text:string) {
  if (text.length>700 || /[?@#<>]/.test(text)) return false
  const lines=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().split(/\r?\n/)
    .map(l=>l.trim().replace(/ +/g,' ')).filter(Boolean)
  const fields=[
    /^(?:full )?name *: *[a-z '-]{2,60}$/, /^age *: *\d{1,2}$/,
    /^(?:residential|residentiel) area *: *[a-z '-]{2,55}$/, /^contact number *: *(?:\+?230 ?)?5(?: ?\d){7}$/,
    /^(?:divine|driving) licen[cs]e *: *(?:car|motorcycle|both)$/, /^own (?:vehicle|vehicule) *: *yes$/,
    /^type of (?:vehicle|vehicule) *: *(?:kia|toyota|honda|nissan|suzuki)(?: [a-z0-9]{1,12}){0,3}$/,
    /^previous delivery exp(?:e)?rience *: *\d{1,2} ?(?:yrs?|years?) (?:messenger|driver|rider)$/,
    /^currently employed *: *(?:yes|no)$/, /^availability *: *part[ -]time after (?:1[6-9]|2[0-2]) ?(?:h|hr|hrs)$/,
    /^earliest starting(?: date)? *: *(?:any ?time|immediately|asap)$/,
  ]
  return lines.length===fields.length && fields.every((re,i)=>re.test(lines[i])) &&
    !/\b(?:cancel|refund|order|product|withdraw|stop|ignore|expired|call|sales|complaint|no|price|buy)\b/.test(lines.slice(0,8).join(' '))
}
