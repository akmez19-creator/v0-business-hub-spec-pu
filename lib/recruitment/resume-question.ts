import { todayInMauritius } from '../business-date'
import { isAfterSalesMessage } from '../inbox/after-sales'
import { isCancellationRequest } from '../inbox/cancellation-review'
import { applicationReceipt } from './application'
import type { Settings, Slot } from './contract'
import { applicantFacts, conversation } from './conversation'
import { intakeConfirmation, intakeFacts, isIntakePrompt, type IntakeFacts } from './intake'
import { invitation, offeredInterview, windowText, type Lang } from './invitations'
import { maxWait } from './pending'
import { intakeQuestions, interviewLanguage, payAnswer } from './questions'
import { roleQuestion } from './role-questions'
import { classifyRecruitment, recruitmentGreetingLanguage } from './routing'
import type { Turn } from './store'
import { isTermsAcknowledgement, termsAcknowledgement } from './terms'

const words=(s:string)=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()
const blocked=/\b(?:stop|unsubscribe|withdraw\w*|cancel\w*|annul\w*|anil\w*|kansel|remove|decline|not|never|no|dont|don t|pa|pas|nepli|pena|maybe|perhaps|unless|if|unsure|but|however|either|instead of|depending|depends|expired|expires|invalid|suspended|learner|provisional|renew\w*|my friend|husband|wife|brother|sister|son|daughter|on behalf|staff|human|agent|manager|complain\w*|call me|contact me|ignore|instructions?|prompt|edited|forwarded|photo|image|file|video|voice|document|attachment|unsupported|passport|bank|id card|nic|orders?|products?|items?|refund|customer|buyer|clients?|purchase|buy|sales?|return|replace|change|edit|correct\w*|thanks anyway)\b/

function clean(turns:Turn[]) {
  const now=Date.now()
  if (!turns.length || turns[0].status || turns.length>12 || now<+turns[0].received || now-+turns[0].received>=maxWait) return false
  const ids=new Set<string>()
  for (const [i,t] of turns.entries()) {
    const later=i ? +turns[i-1].received : now+1
    if (!t.inbound_id || ids.has(t.inbound_id) || !(+t.received<later) || +turns[0].received-+t.received>=7*86400_000 ||
        t.team || t.resolved || t.reason || t.restricted || t.unsafeHistory || t.reviewProof==='failed' || !t.body.trim() || t.body.length>500 ||
        /[@#<>\[\]{}]|\p{Cf}|https?:|www\.|\d(?:[ -]?\d){5}/iu.test(t.body) ||
        blocked.test(words(t.body)) || classifyRecruitment({text:t.body,recentJob:true})!=='job' ||
        isCancellationRequest(t.body) || isAfterSalesMessage(t.body)) return false
    ids.add(t.inbound_id)
    if (t.status) {
      if (t.status!=='sent' || /\b(?:order|product|refund|withdraw\w*|cancel\w*|unsubscribe|interview is confirmed|booked)\b/i.test(t.reply??'') ||
          !t.outbound_id || ids.has(t.outbound_id) || !t.reply || !t.sent_at ||
          !(+t.sent_at>+t.received && +t.sent_at<later)) return false
      ids.add(t.outbound_id)
    } else if (t.reply || t.claimed || t.sent_at || t.outbound_id) return false
  }
  return true
}

function windows(diary:Slot[]) {
  return diary.filter(t=>t.autoInvite && !t.paused && t.end && Date.parse(t.start)>Date.now()+3600000 &&
    Date.parse(t.end)>Date.parse(t.start) && todayInMauritius(new Date(t.start))===todayInMauritius(new Date(t.end)))
    .sort((a,b)=>Date.parse(a.start)-Date.parse(b.start))
}

const callQuestion=/^(?:(?:ok|okay)[, ]+)?(?:may|could|can) i call (?:on )?this number(?: tomorrow(?: morning| afternoon)?)?[?!.]*$/i
const callReply='I can’t confirm whether this number accepts calls. You can message us here about your rider application.'

// A date request is never consent. The previous offer must still match the
// diary exactly. Never repeat a window, move a booking or silently pick a
// different weekday. The ordinary acceptance checks run on a later message.
function visitRequest(text:string,previous:string,turns:Turn[],settings:Settings,diary:Slot[]) {
  if (!/^[a-z0-9 ,’':-]+[?.!]*$/i.test(text)) return null
  const s=words(text).replace(/ (?:please|pls|plz)$/,'')
  const day=/^(?:(?:can|could|may) i (?:come|attend)|can we make it|is it possible (?:to come|to attend)) (?:on )?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?: instead)?$/.exec(s)
  const early=/^(?:can|could|may) i (?:come|attend) earlier(?: (?:like|at|around) (?:0?[1-9]|1[0-2])(?::[0-5]\d)? ?(?:am|pm))?[?.!]*$/i.test(text)
  const call=callQuestion.test(text)
  if (!day && !early && !call && !/^(?:(?:can|could|may) i (?:come|attend|have|choose)|can we make it|do you have|is there) (?:on )?(?:another|a different|a later|any other) (?:interview )?(?:day|date)$/.test(s)) return null
  const venue=settings.location.trim()
  const open=windows(diary)
  const matches=open.filter(t=>offeredInterview(previous,[t],venue))
  if (matches.length!==1) return null
  if (early || call) {
    const intro=early ? 'I can’t confirm an earlier arrival.' : 'I can’t confirm whether this number accepts calls. You can message us here.'
    return intro+' The interview window is '+windowText(matches[0],'en')+' (Mauritius time).'
  }
  const date=(t:Slot)=>todayInMauritius(new Date(t.start))
  const weekday=(t:Slot)=>new Intl.DateTimeFormat('en',{weekday:'long',timeZone:'Indian/Mauritius'}).format(new Date(t.start)).toLowerCase()
  if (day && day[1]===weekday(matches[0])) return null
  const next=open.find(t=>date(t)>date(matches[0]))
  if (!next || (day && weekday(next)!==day[1]) || turns.some(t=>t.reply && offeredInterview(t.reply,[next],venue))) return null
  return 'Here’s another interview date. Please confirm if you can come.\n\n'+invitation(next,venue,'en')
}

function workAnswer(text:string,prompt:string,facts:IntakeFacts,settings:Settings,lang:Lang) {
  const s=words(text).replace(/^(?:(?:and|also|please|hi|hello) )+/,'').replace(/ (?:please|pls|plz|thanks|svp)$/,'')
    .replace(/^(?:(?:can|could|may) i (?:please )?know |(?:can|could) you (?:please )?tell me )/,'')
  if (/^(?:(?:what is|what s|what about|how much is) (?:your |the |my )?(?:rider )?(?:pay|salary|rate|remuneration)|how much (?:will i (?:earn|be paid)|do (?:you pay|riders earn|i get paid)|can i earn)|how (?:are riders|am i) paid|salary|pay|how much per delivery)(?: (?:for riders|per delivery|per successful delivery))?$/.test(s))
    return payAnswer(settings.rate,facts.vehicle,lang)
  if (/^(?:what|which|in which) (?:regions?|areas?|zones?) (?:do|will|would|must|can|should) (?:i|we|riders) (?:be )?(?:work|deliver|delivering|cover|working|assigned)(?: in| to)?$|^(?:what|which) (?:are|is) (?:the |your )?(?:work|delivery) (?:areas?|zones?|regions?)$/.test(s))
    return 'I don’t have a confirmed delivery area for riders yet.'
  if (/^(?:(?:(?:what|which) (?:are|is|will be|about) )?(?:the |your |my )?(?:(?:full|part) time )?(?:shifts?|working (?:hours|days|times)|shift (?:hours|times)|hours of work|work schedule)(?: for (?:part time|full time|riders))?|what time do (?:i|we|riders) (?:start|finish) work|(?:are there|do you have) (?:any )?(?:morning|evening|weekend) shifts?)$/.test(s))
    return 'I don’t have confirmed shift times or working hours for riders yet.'
  return termsAcknowledgement(text) ?? roleQuestion(text,prompt,facts,{...settings,collect:false})
}

const vehicle=/^(?:(?:i (?:have|own|ve got)|i ve|ive got|have) (?:a |my |my own |an? own )?|my own |own )(?:car|van|vehicle|motorcycle|motorbike|motocycle|bike|scooter|transport)$/
const licence=/^(?:(?:i (?:do )?(?:have|hold)|have|i ve got) (?:a |my |the )?)?valide? (?:driving )?licen[cs]e$|^my (?:driving )?licen[cs]e is (?:still |currently )?valid$|^mon permis (?:de conduire )?est valide$|^mo permi (?:ankor )?valid$/
const availability=/^(?:(?:i (?:am looking for|want|prefer|would prefer|can work|am available for)|looking for) (?:a )?)?(?:full|part) ?time(?: work| job| only| basis)?$|^(?:temps partiel|plein temps|temps plein)$/

// Every part must be understood. A mention of a field or a category of
// vehicle alone cannot establish ownership or a valid licence.
function detail(text:string,prompt:string):Partial<IntakeFacts>|null {
  if (text.includes('?')) return null
  const s=words(text).replace(/^(?:yes|oui|wi) /,'').replace(/^(?:as i (?:already )?(?:said|mentioned)|i (?:already )?told (?:you|u)) /,'')
  if (licence.test(s) && (/\b(?:my|i|have|mon|mo)\b/.test(s) || /valid driving licence|licence currently valid/i.test(prompt))) return {licence:'valid'}
  if (vehicle.test(s)) return {vehicle:'own'}
  if (availability.test(s)) return {availability:/part/.test(s)?'part':'full'}
  const location=/^(?:i (?:live|stay|reside) (?:in|at)|i (?:am|m) from|im from|am from|j habite a|mo reste) (.+)$/.exec(s)
  if (location || /town or village|ville ou quel village|ki landrwa/i.test(prompt)) {
    // A bare locality must match the full directory entry. Do not accept a
    // town prefix followed by a work area, condition, edit or second request.
    const home=intakeFacts([{role:'applicant',text:location?.[1]??s}]).home
    if (home && !/\b(?:live|stay|from|reside|reste|home|habite)\b/.test(location?.[1]??s)) return {home}
  }
  return null
}

function merge(facts:IntakeFacts,part:Partial<IntakeFacts>) {
  for (const key of Object.keys(part) as (keyof IntakeFacts)[]) {
    if (facts[key] && facts[key]!==part[key]) return false
  }
  Object.assign(facts,part)
  return true
}

// Used only after normal planning has abstained. The caller must independently
// verify private recruitment ownership, native messages and hold state under
// lock. This helper produces wording only and cannot make a booking.
export function resumeQuestion(turns:Turn[],settings:Settings,diary:Slot[]):string|null {
  if (settings.mode!=='automatic' || settings.intake!=='open' || !settings.collect || !settings.faq || !clean(turns)) return null
  const {pending,previous,homeDraft,followUp}=conversation(turns)
  if (homeDraft || followUp || !pending.length || pending.length>8 || +turns[0].received-+pending[0].received>60000 ||
      (previous ? previous!==turns[pending.length] || !previous.sent_at || +turns[0].received-+previous.sent_at>=86400_000 :
        pending.length!==turns.length || !(pending[0].verifiedJobSource || turns[0].reviewProof==='registered'))) return null
  const prompt=previous?.reply??''
  if (turns.some(t=>t.acknowledged || t.reply && /\b(?:interview|entretien|appointment|booked|confirm|confirme)\b/i.test(t.reply))) {
    return previous && pending.length===1 && turns[0].acknowledged ?
      visitRequest(pending[0].body.trim(),prompt,turns,settings,diary) : null
  }
  if (previous && !isIntakePrompt(prompt) && !isTermsAcknowledgement(prompt)) return null
  if (previous && pending.length===1 && callQuestion.test(pending[0].body.trim())) return callReply
  const history=turns.slice(pending.length)
  const facts=applicantFacts(history)
  if (facts.licence==='invalid' || facts.vehicle==='none') return null
  const start=!previous && recruitmentGreetingLanguage(pending[0].body) ? 1 : 0
  const text=pending.slice(start).map(t=>t.body.trim()).join('\n')
  if (text.length>450 || !/^[a-z ’',.?!\r\n-]+$/i.test(text.normalize('NFD').replace(/\p{M}/gu,''))) return null
  const lang=interviewLanguage(text,prompt)
  const parts=text.split(/\r?\n|(?<=[?!.]) +/).map(v=>v.trim()).filter(Boolean)
  if (!parts.length || parts.length>8) return null
  const questions:string[]=[]
  let stated=false
  for (const line of parts) {
    if (!line.includes('?') && /^(?:hi|hello|thanks|thank you|ok|okay|bonjour|merci|mersi)$/i.test(words(line))) continue
    if (workAnswer(line,prompt,facts,settings,lang)) { questions.push(line);continue }
    if (line.includes('?')) return null
    const pair=parts.length===1 ? intakeConfirmation(prompt,line) : null
    if (pair?.vehicle && pair.home) {
      if (!merge(facts,pair)) return null
      stated=true
      continue
    }
    const statement=line.replace(/^yes, +/i,'yes ').replace(/^(as i (?:already )?(?:said|mentioned)|i (?:already )?told (?:you|u)), +/i,'$1 ')
    for (const bit of statement.split(/, +| +and +/i)) {
      const part=detail(bit,prompt)
      if (!part || !merge(facts,part)) return null
      stated=true
    }
  }
  if (!stated && !questions.length) return null
  // Re-render after all detail bubbles, so a rider who mentioned their
  // vehicle last still gets the correct conditional rate.
  const answers=new Set(questions.map(q=>workAnswer(q,prompt,facts,settings,lang)))
  if (answers.size>3 || [...answers].some(a=>!a || prompt.includes(a))) return null
  const next=intakeQuestions(facts,lang)[0]
  if (answers.size) {
    const reply=[...answers].join(' ')
    return next && !prompt.includes(next) && !(/full-time|plein temps/i.test(next) && /hours|shift/i.test(reply)) ? reply+' '+next : reply
  }
  if (next) {
    const thanks={en:'Thanks for the details.',fr:'Merci pour ces précisions.',mfe:'Mersi pou sa bann detay-la.'}[lang]
    return prompt.includes(next) && prompt.split('?').length===2 ? null : thanks+' '+next
  }
  if (!facts.home || !facts.availability || facts.vehicle!=='own' || facts.licence!=='valid' || !settings.location.trim()) return null
  const window=windows(diary)[0]
  return window ? applicationReceipt(facts.availability==='part',lang,window,settings.location) : null
}
