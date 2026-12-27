import { termsAcknowledgement } from './terms'
import { customerLanguage } from '../inbox/customer-language'
import { isIntakePrompt, needsHomeClarification, type IntakeFacts } from './intake'
import type { Settings, Slot } from './contract'
import { alternateDateReply, invitation, interviewDocuments, offeredInterview, windowText, type Lang } from './invitations'
import type { Reading } from './understand'
import { isWorkApplicationQuestion, workEnquiryReply, workPreferenceReply } from './work-pattern'

const normalize = (s:string) => s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()
const local = (lang:Lang,en:string,fr:string,mfe:string) => lang==='fr'?fr:lang==='mfe'?mfe:en

export function intakeQuestions(facts:IntakeFacts,lang:Lang) {
  const questions:string[]=[]
  if (!facts.vehicle) questions.push(local(lang,'Do you have your own vehicle?', 'Avez-vous votre propre véhicule ?', 'Eski ou ena ou prop veyikil?'))
  if (!facts.home) questions.push(local(lang,'Which town or village do you live in?', 'Dans quelle ville ou quel village habitez-vous ?', 'Dan ki landrwa ou reste?'))
  if (!facts.licence) questions.push(local(lang,'Do you have a valid driving licence?', 'Avez-vous un permis de conduire valide ?', 'Eski ou ena enn permi kondir valid?'))
  if (!facts.availability) questions.push(local(lang,'Are you looking for full-time or part-time work?', 'Cherchez-vous un poste à plein temps ou à temps partiel ?', 'Eski ou pe rod travay full-time ouswa part-time?'))
  return questions
}

export function payAnswer(rate:number, vehicle:IntakeFacts['vehicle'],lang:Lang) {
  if (!Number.isInteger(rate)||rate<1||rate>9999) return null
  const withoutVehicle=local(lang,'I don’t have a confirmed rate for riders without their own vehicle.',
    'Je n’ai pas de rémunération confirmée pour les livreurs sans véhicule personnel.',
    'Mo pena tarif konfirme pou bann livreur ki pena zot prop veyikil.')
  if (vehicle==='none') return withoutVehicle
  const own=local(lang,'For rider recruitment with your own vehicle, the rate is Rs '+rate+' per successful customer delivery.',
    'Pour le recrutement avec votre propre véhicule, le tarif est de Rs '+rate+' par livraison réussie par client.',
    'Pou travay livreur avek ou prop veyikil, tarif-la Rs '+rate+' par livrezon reisi par kliyan.')
  return vehicle==='own'?own:own+' '+withoutVehicle
}

type Topic = 'documents'|'venue'|'time'|'role'|'pay'|'requirements'|'applications'
// Only self-contained questions qualify without a model. Document numbers,
// attachments and unsupported combinations never become a provider prompt.
export function directTopic(text:string):Topic|null {
  if (isWorkApplicationQuestion(text)) return 'applications'
  const s=normalize(text).replace(/^(?:hi|hello|bonjour|bonsoir|bonzour|please) /,'').replace(/ (?:please|pls|svp|merci|thanks)$/,'')
  if (/^(?:(?:i (?:don t|dont|dnt|do not) (?:have|hv)|can i (?:come|attend|apply) without|can i apply for) (?:my |a |the )?(?:morality|certificate of character)(?: yet| later| afterwards)?|certificate of character need to apply)$/.test(s) ||
      /^(?:je n ai pas (?:de|mon)|puis je venir sans (?:mon|le)|faut il un) certificat de moralite$/.test(s) ||
      /^(?:eski )?mo (?:pena|bizin|kapav vini san) (?:enn |mo )?sertifika moralite$/.test(s)) return 'documents'
  if (/^(?:what (?:do i (?:need to )?|should i |must i )bring(?: (?:for|to) the interview)?|(?:what|which) documents?(?: (?:are required|are needed|do i need|should i bring|to bring)(?: for the interview)?)?|documents?|do i need (?:a |my )?(?:brn|morality|certificate of character|id copy)|is (?:a )?brn (?:required|compulsory|mandatory)|(?:i )?(?:don t have|dont have|do not have|have no|no) (?:a )?brn(?: yet)?|can i (?:come|attend|apply) without (?:a )?brn|(?:que|qu est ce que je) dois je apporter|quoi (?:apporter|amener)|quels? (?:documents?|papiers?)(?: (?:faut il|apporter|sont necessaires))?|(?:faut il|il faut) un brn|je n ai pas de brn|ki (?:dokiman|document|papie|papier)(?: mo bizin(?: amene| amenn)?)?|ki mo bizin (?:amene|amenn)|(?:eski )?(?:mo )?(?:bizin|pena) (?:enn )?brn)$/.test(s)) return 'documents'
  if (/^(?:where (?:is|s|will) (?:it|the interview|your office)(?: be| take place| located)?|where (?:you are|are you) located|where should i (?:come|go)|(?:interview |office )?(?:address|location|venue|map|pin)|(?:can you |please )?send (?:me )?(?:the |your )?(?:location|address|map|pin)|ou (?:est|aura lieu|se passe) (?:l entretien|votre bureau)|adresse(?: du bureau)?|kot (?:interview|biro|zot ete|mo bizin vini))$/.test(s)) return 'venue'
  if (/^(?:(?:when|what time|which day|what date) (?:is|s|will be) (?:it|the (?:next )?interview)|interview (?:date|time)|what time|quand (?:est|aura lieu) l entretien|(?:a )?quelle heure(?: pour l entretien)?|(?:ki ler|kan|ki zour)(?: (?:ena )?interview)?)$/.test(s)) return 'time'
  if (/^(?:what (?:does the job involve|is the (?:job|role)|do (?:i|you) (?:have to )?do)|(?:job|work) (?:details|description)|tell me (?:more )?about the (?:job|role)|en quoi consiste le travail|quel est le travail|ki travay(?: la)?|ki bizin fer)$/.test(s)) return 'role'
  if (/^(?:requirements?|what (?:are the requirements|do i need to apply)|quelles sont les conditions pour postuler|ki bizin pou aplike)$/.test(s)) return 'requirements'
  if (/^(?:how much (?:will (?:i )?get pay|do you pay) per (?:package|parcel)|is it pay per delivery|salary how much|how much (?:do you pay|do i get paid|per delivery|per parcel|can i earn)|(?:what is the )?(?:salary|pay|rate per (?:delivery|parcel)|remuneration)|quel est le salaire|combien par livraison|(?:ki|komie|konbien) (?:saler|lapey|par livrezon))$/.test(s)) return 'pay'
  return null
}

export function interviewLanguage(text:string,previous:string,reading?:Reading|null):Lang {
  if (reading) return reading.language
  const language=customerLanguage([text])
  if (language==='Mauritian Kreol' || /\b(?:mo|pena|bizin|kot|ki|konbien|wiii*)\b/i.test(text)) return 'mfe'
  if (language==='French' || /\b(?:bonjour|quels?|quelle|apporter|faut|salaire|entretien|adresse|oui|certificat de moralite)\b/.test(normalize(text))) return 'fr'
  if (language==='English'||/\b(?:what|where|when|how|which|please|yes)\b/i.test(text)) return 'en'
  if (/\b(?:nou|eski|veyikil)\b/i.test(previous)) return 'mfe'
  if (/\b(?:vous|votre|merci)\b/i.test(previous)) return 'fr'
  return 'en'
}

type Enquiry={
  text:string, previous:string, facts:IntakeFacts, settings:Settings, diary:Slot[], booked?:Slot,
  acknowledged:boolean, reading?:Reading|null
}

// A preferred day is not consent. Re-offer only the actual window discussed
// in the last message, including the day of month, month and both hours.
function preferredDay(text:string,previous:string,diary:Slot[],place:string) {
  const day=normalize(text).match(/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche) (?:ok|okay|is ok|works for me|me convient|bon)$/)?.[1]
  if (!day || !place || !/\b(?:interview|entretien)\b/i.test(previous)) return null
  const lang=/di$|dimanche/.test(day)?'fr':'en'
  const zone='Indian/Mauritius'
  const fmt=new Intl.DateTimeFormat(lang==='en'?'en-GB':'fr-FR',{timeZone:zone,weekday:'long',day:'numeric',month:'long'})
  const clock=new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
  const normalized=normalize(previous.replace(/\bnoon\b/gi,'12:00').replace(/\b(\d{1,2})\s*am\b/gi,'$1:00'))
  const candidates=diary.filter(w=>{
    if (!w.autoInvite || w.paused || !w.end || !(Date.parse(w.start)>Date.now()+3600000 && Date.parse(w.end)>Date.parse(w.start))) return false
    const date=normalize(fmt.format(new Date(w.start)))
    const start=normalize(clock.format(new Date(w.start))), end=normalize(clock.format(new Date(w.end)))
    return date.startsWith(day+' ') && normalized.includes(date+' ') && normalized.includes(start+' ') && normalized.includes(end)
  })
  if (candidates.length!==1) return null
  return local(lang,'Please confirm the following visit.','Merci de confirmer le rendez-vous suivant.','Konfirm sa randevou-la.')+'\n\n'+invitation(candidates[0],place,lang)
}
// Accept a branch question only as part of an existing interview exchange.
// A home area alone is not a request for a different venue.
function asksAboutVenue(text:string, place:string) {
  const parts=text.split(/\n+|\?+/).map(normalize).filter(Boolean)
  if (parts.length>3) return false
  const distance=(part:string)=>{
    const town=/^([a-z]+(?: [a-z]+){0,3}) is too far$/.exec(part)?.[1]
    return !!town && (' '+normalize(place)+' ').includes(' '+town+' ')
  }
  const branch=(part:string)=>/^(?:you don t have|you dont have|do you have) (?:any )?other branch(?:e|es)?$/.test(part)
  return parts.some(part=>distance(part)||branch(part)) &&
    parts.every(part=>distance(part)||branch(part)||/^i live in the (?:north|nord)$/.test(part))
}

// No answers from model prose. Offer and confirmation text always comes from
// the current diary, even if the applicant mentions a different date or venue.
export function jobQuestion({text,previous,facts,settings,diary,booked,acknowledged,reading}:Enquiry) {
  if (!settings.faq || settings.intake!=='open' || settings.mode==='paused'||reading?.intent==='staff' ||
      text.length>240 || /[@#]/.test(text)) return null
  const s=normalize(text)
  if (!booked && !acknowledged && settings.collect && facts.licence!=='invalid' &&
      !/\b(?:interview|appointment|entretien|order|product|refund|withdraw|cancel|stop)\b/i.test(previous)) {
    const enquiry=text.replace(/^hello! can i get more info on this\?\r?\n/i,'')
    const next=intakeQuestions(facts,'en')[0]
    const application=workEnquiryReply(enquiry,next)
    if (application) return previous===application ? null : application
    const answer=workPreferenceReply(text,previous,next)
    if (answer) return answer
  }
  // An FAQ following an invitation does not accept, cancel or replace it.
  // Use the exact outstanding offer again so the next YES still has a target.
  if (booked || acknowledged) {
    const answer=termsAcknowledgement(text)
    if (answer && !/[\r\n]/.test(text)) {
      const open=offeredInterview(previous,diary,settings.location)
      if (booked || !open || !settings.collect || Date.parse(open.slot.start)<=Date.now()+3600000) return answer
      return answer+'\n\n'+invitation(open.slot,settings.location,open.lang)
    }
  }
  if (!booked && settings.collect && acknowledged) {
    const offered=offeredInterview(previous,diary,settings.location)
    if (offered && Date.parse(offered.slot.start)>Date.now()+3600000) {
      // Repeat only the verified invitation. A proposed time or a location
      // concern is neither consent nor a change to the diary.
      const timeQuestion=/^at (?:(?:[01]?\d|2[0-3])[.:][0-5]\d|(?:0?[1-9]|1[0-2])[.:][0-5]\d *(?:am|pm)) is that possible[?.!]*$/i.test(text.trim())
      if (timeQuestion || asksAboutVenue(text,settings.location)) {
        const answer=timeQuestion ? 'Your invitation covers the time window shown below.'
          : 'The address below is the venue for this interview. I don’t have another confirmed venue to offer.'
        return answer+'\n\n'+invitation(offered.slot,settings.location,offered.lang)
      }
      // Someone who suggests another time has not agreed to this one.
      // Re-present the exact live offer only if they mention attending within it.
      const day='(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)'
      const attend=new RegExp('^(?:can it be on '+day+' (?:if possible )?)?(?:yes )?(?:i )?can attend on ('+day+') at (\\d{1,2}) ?(am|pm)$').exec(s)
      if (attend && !text.trim().endsWith('?')) {
        const when=windowText(offered.slot,'en').toLowerCase()
        const hour=Number(attend[2])
        const at=hour%12+(attend[3]==='pm'?12:0)
        if (hour>=1 && hour<=12 && when.startsWith(attend[1]+',') && when.includes(', '+String(at).padStart(2,'0')+':00–')) {
          return 'Please confirm the following visit.'+'\n\n'+invitation(offered.slot,settings.location,'en')
        }
      }
      if (/^(?:no i cannot attend it i work during the day|i will be at w(?:o)?rk|i cannot attend during the day|i can t make it that day)$/.test(s) ||
          new RegExp('^'+day+' i am busy can (?:u|you) schedule another day(?: around \\d{1,2}hr\\d{2})?(?: thanks| thks)?$').test(s))
        return alternateDateReply(previous,diary,settings.location)
    }
  }
  if (/[\d:/]/.test(text)) return null
  // An interpretation can select only an uncertainty response. Require
  // an actual job question and local evidence, never a model-supplied fact.
  if (reading?.intent==='terms' && !booked && !acknowledged && isIntakePrompt(previous) &&
      !/[\r\n]/.test(text) && text.split('?').length<=2 &&
      /\b(?:fuel|petrol|diesel|training|overtime|working hours|shifts|daily volume|carburant|horaires|formation|lesans|ler travay)\b/.test(s) &&
      !/\b(?:order|item|price|rs|client|product|cancel|refund|complaint|commande|produit|livraison|delivery time|interview|attend|hired|stop|agent|manager|human|no|not|never|ignore|instructions|instead|unless|if|change)\b/.test(s)) {
    const answer=local(reading.language,'I don’t have confirmed information on that work arrangement yet.',
      'Je n’ai pas encore d’information confirmée sur cette condition de travail.',
      'Mo pena detay konfirme lor sa kondisyon travay-la pou lemoman.')
    const next=settings.collect && facts.licence!=='invalid' ? intakeQuestions(facts,reading.language)[0] : null
    return next ? answer+'\n\n'+next : answer
  }
  if (!booked && settings.collect && acknowledged) {
    const requested=preferredDay(text,previous,diary,settings.location.trim())
    if (requested) return requested
  }
  if (!booked && settings.collect && !acknowledged && /^(?:no for (?:the )?job|no i mean the job)$/.test(normalize(text)))
    return 'Thanks for clarifying. Are you asking about applying for work as a delivery rider?'
  if (!booked && settings.collect && !acknowledged && !facts.home && needsHomeClarification(text, previous)) {
    return local(interviewLanguage(text, previous), 'Please give just one place. Which town or village do you live in?',
      'Une seule localité suffit. Dans quelle ville ou quel village habitez-vous ?', 'Enn sel landrwa ase. Dan ki landrwa ou reste?')
  }
  if (!booked && settings.collect && !acknowledged && !text.includes('?') && /^(?:yes(?: i do)?|oui|wi+)$/.test(normalize(text)) &&
      previous.split('?').length===3 && /own vehicle|propre véhicule|prop veyikil|valid driving licence|permi kondir valid|permis de conduire valide/i.test(previous)) {
    const language=interviewLanguage(text,previous)
    const questions=intakeQuestions(facts,language)
    const next=!facts.home && !facts.vehicle ? questions[1] : questions[0]
    if (next) return local(language,'Thanks for getting back to us.','Merci pour votre réponse.','Mersi pou ou repons.')+' '+next
  }
  // Remove only a complete introductory message, never a clause containing
  // another request. Salary and work-pattern questions may follow the ad.
  const linesIn=text.split('\n')
  while (linesIn.length>1 && /^(?:hello[!,. ]*)?can i get more info(?:rmation)? on this[?!. ]*$/i.test(linesIn[0].trim())) linesIn.shift()
  // A request about work patterns is not a declaration of availability.
  // Explain only established pay. A question about both schedules never sets a preference.
  const workContext=isIntakePrompt(previous) && /(?:full-time or part-time|valid driving licence)/i.test(previous)
  const withLicence = workContext && linesIn.length===2 && /^yes (?:private car and taxi|valid driving licen[cs]e)$/.test(normalize(linesIn[0])) &&
      !linesIn[0].includes('?')
  if (withLicence) linesIn.shift()
  const flexible=workContext && /^(?:(?:yess? i do )?(?:it|that) depends(?: on the offer)?|i m flexible)$/.test(s)
  const workPattern=/^(?:(?:is it |details of |info about )?(?:both )?(?:full ?time (?:or|and|n) part ?time|part ?time (?:or|and|n) full ?time)(?: plz| pls| please)?(?: thanks)?|how much for full ?time and part ?time)$/.test(normalize(linesIn.join(' ')))
  if ((workPattern || flexible) && !booked && !acknowledged && settings.collect) {
    const pay=workPattern ? payAnswer(settings.rate,facts.vehicle,'en') : ''
    if (pay===null) return null
    const answer=(pay ? pay+' ' : '')+'I don’t have confirmed details about available shifts yet.'
    if (facts.licence==='invalid') return answer
    if (flexible && !facts.availability) return answer+' Which hours or days would work for you?'
    // Skip the licence re-prompt after a separate answer, without inferring its validity.
    const next=intakeQuestions(facts,'en').find(q=>!withLicence || !q.includes('driving licence'))
    return next ? answer+' '+next : answer
  }
  const interviewPlace=/^(?:kindly |please )?let me (?:kwn|know) the place where the interview is being (?:carried out|held)(?: plz| please| pls)?$/.test(s)
  const pieces=linesIn.join('\n').split(/[?\n]+/u).map(v=>v.trim()).filter(Boolean)
  if (!pieces.length || pieces.length>3) return null
  const topics=new Set<Topic|null>(interviewPlace ? ['venue'] : pieces.map(directTopic))
  if (topics.has('applications')) return null
  // A free-form question can use only an approved topic. The model cannot
  // choose a date, supply an amount, change a stage or confirm an interview.
  const intent=reading?.intent
  if (topics.has(null) && pieces.length===1 && intent &&
      !/\b(?:cancel\w*|no|not|refus\w*|annul\w*|change|instead|another|book\w*|confirm\w*|attend\w*|hire\w*|contract|conditions?|shifts?|salary|pay|refund|order|delivery date|fuel|training|experience|age|bonus|fees?|insurance|zone|route|manager|human|weekends?|work hours|hours of work|salaire|horaire|commande|plainte|ignore|instructions?)\b/.test(normalize(text))) {
    const evidence={role:/\b(?:role|duties|job|responsibilit\w*|travail|travay)\b/,
      requirements:/\b(?:apply|application|postuler|aplik\w*)\b/,
      venue:/\b(?:office|interview|entretien|biro|bureau)\b/,
      time:/\b(?:interview|entretien)\b/}
    if ((intent==='role'||intent==='requirements'||intent==='venue'||intent==='time') && evidence[intent].test(normalize(text))) {
      topics.clear()
      topics.add(intent)
    }
  }
  if (topics.has(null)) return null
  const lang=interviewLanguage(text,previous,reading)
  const say=(en:string,fr:string,kr:string)=>local(lang,en,fr,kr)
  const place=settings.location.trim()
  const offer=offeredInterview(previous,diary,place)
  const schedule=topics.has('time')||topics.has('venue')
  const lines:string[]=[]
  if (topics.has('role')) lines.push(say('We’re recruiting riders to deliver parcels to customers. You can apply here in this chat.',
    'Nous recrutons des livreurs pour remettre les colis aux clients. Vous pouvez postuler ici.',
    'Nou pe rod livreur pou amenn parsel kot kliyan. Ou kapav aplik isi dan chat.'))
  if (topics.has('requirements')) lines.push(say('To apply here, tell us about your vehicle, home town, driving licence and full-time or part-time availability.',
    'Pour postuler ici, indiquez votre véhicule, votre localité, votre permis et vos disponibilités à plein temps ou à temps partiel.',
    'Pou aplik isi, dir nou pou ou veyikil, kot ou reste, ou permi ek si ou anvi travay full-time ouswa part-time.'))
  if (topics.has('pay')) {
    const pay=payAnswer(settings.rate,facts.vehicle,lang)
    if (!pay) return null
    lines.push(pay)
  }
  const needsDocuments=topics.has('documents')||topics.has('requirements')
  if (booked) {
    if (booked.paused || Date.parse(booked.end??booked.start)<=Date.now() || !place || (!schedule && !needsDocuments)) return null
    if (schedule) {
      const fmt=new Intl.DateTimeFormat(lang==='en'?'en-GB':'fr-FR',{timeZone:'Indian/Mauritius',weekday:'long',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
      const end=booked.end?new Intl.DateTimeFormat('en-GB',{timeZone:'Indian/Mauritius',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(booked.end)):''
      lines.push(say('Your rider interview','Votre entretien de livreur','Ou interview livreur')+' · '+fmt.format(new Date(booked.start))+(end?'–'+end:'')+'\n'+place)
    }
  } else if (offer && settings.collect) {
    // Preserve a single explicit consent target after a question interrupts an invitation.
    lines.push(say('Here are the details for your interview.', 'Voici les détails de votre entretien.', 'Ala bann detay pou ou interview.')+'\n\n'+invitation(offer.slot,place,lang))
    return lines.join('\n\n')
  } else if (schedule) {
    if (acknowledged || !place) return null
    const next=diary.find(d=>d.autoInvite && !d.paused && d.end && Date.parse(d.start)>Date.now()+3600000 && Date.parse(d.end)>Date.parse(d.start))
    if (!next) return null
    lines.push(say('The next interview window is','Le prochain créneau d’entretien est le','Prosenn interview pou le')+' '+windowText(next,lang)+'\n'+place+'\n'+
      say('We’ll ask you to confirm after we have your details.','Nous vous demanderons de confirmer après avoir reçu vos informations.','Nou pou demann ou konfirm apre ki nou gagn ou bann detay.'))
  }
  if (needsDocuments) lines.push(interviewDocuments[lang])
  if (!booked && !acknowledged && settings.collect && facts.licence!=='invalid') {
    const next=intakeQuestions(facts,lang)[0]
    if (next) lines.push(next)
  }
  return lines.length?lines.join('\n\n'):null
}
