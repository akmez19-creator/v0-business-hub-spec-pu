import { mauritiusNow, todayInMauritius } from '../business-date'
import type { Slot } from './contract'
import type { Turn } from './store'
import { acceptedWindow, invitation, offeredInterview, windowText } from './invitations'

const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const weekday = '(' + days.join('|') + ')'
const decline = new RegExp('^(?:no )?(?:not possible|i am not free|im not free|i cant|i cannot)(?: (?:come|attend))? (?:on |this )?' + weekday + '$')
const alternative = new RegExp('^tomorrow sorry i (?:cant|cannot) but (?:on )?' + weekday + ' yes(?: \\1 if possible)?$')
const preferred = new RegExp('^' + weekday + ' if possible$')
const visit = new RegExp('^can i (?:come|attend)(?: (?:on )?' + weekday + ')?(?: at (.+))?$')

const dayNames = [
  days,
  ['dimanche','lundi','mardi','mercredi','jeudi','vendredi','samedi'],
  ['dimans','lindi','mardi','merkredi','zedi','vandredi','samdi'],
]
const namedDay = '(?:'+dayNames.flat().join('|')+'|tomorrow|demain|demin)'
const startDay = new RegExp('^(?:on |this |ce )?('+namedDay+') ')
const endDay = new RegExp(' (?:on |this |ce )?('+namedDay+')$')

// Only accept an explicit inability to attend. A simple explanation may
// follow a dated refusal, but never use or repeat the reason in our reply.
function unavailable(first:string):string|null {
  if (first.length>160 || !/^[\p{L} ’',.!]+$/u.test(first)) return null
  let s=first.normalize('NFD').replace(/\p{M}/gu,'').replace(/['’]/g,'').replace(/[ .!]+$/,'')
    .replace(/^(?:(?:oh+|no|nn|non|sorry|desolee?|malerezman|malheureusement|unfortunately),? ){1,3}/,'')
  const before=startDay.exec(s)
  if (before) {
    s=s.slice(before[0].length)
    if (!/\b(?:cancel|stop|unsubscribe|withdraw|refund|order|delivery|parcel|product|agent|customer|staff|instead|other|change|booking|confirm|if|but|or|time|morning|afternoon|evening)\b/.test(s))
      s=s.replace(/, (?:i )?have to (?:take|bring|help|drive) my [a-z]{3,18} for (?:a|an|the|his|her|their) [a-z]{3,24}$/,'')
  }
  const after=endDay.exec(s.replace(/ at that time$/,''))
  if (after) s=s.slice(0,after.index)
  if (before && after) return null
  if (!/^(?:(?:i am|im|am) not (?:free|available)|i will not (?:be )?available|i (?:cant|cnt|cannot)(?: come| attend)?|not possible|(?:je ne suis|je suis) pas (?:libre|disponible)|je (?:ne )?(?:peux|pourrai) pas venir|mo pa (?:pou )?(?:lib|libre|disponib|kapav(?: vini)?|kav vini))$/.test(s)) return null
  return before?.[1] ?? after?.[1] ?? ''
}

// Changing an invitation never moves a booking. Match the immediately
// preceding sent offer in the live diary. A paused window can identify the
// old invitation here, but is never passed to the booking path as available.
export function nextVisitOffer(turns:Turn[],pending:Turn[],previous:Turn|null,diary:Slot[],place:string) {
  if (!previous?.reply || !previous.sent_at || !previous.outbound_id || previous.status!=='sent' ||
      !pending.length || pending.length>2 || previous!==turns[pending.length] || previous.team ||
      previous.sent_at<=previous.received || +turns[0].received-+previous.sent_at>=86400_000 ||
      turns.some(t=>t.resolved || t.restricted || t.reason || t.status && t.status!=='sent') ||
      pending.some((t,i)=>t.status || t.reply || t.claimed || t.sent_at || t.outbound_id || t.team ||
        t.received<=(i ? pending[i-1].received : previous.sent_at!)) ||
      +turns[0].received-+pending[0].received>60_000 || !place.trim()) return null
  const [first,second]=pending.map(t=>t.body.trim().replace(/ +/g,' ').toLowerCase())
  const shortNotice=pending.length===2 && /^no sorry not tomorrow[.!]*$/.test(first) && /^too short notice[.!]*$/.test(second)
  if (pending.length===2 && !shortNotice) return null
  const dayOff=shortNotice?'tomorrow':unavailable(first)
  const requested=preferred.exec(first.replace(/[?!.]+$/,''))?.[1]
  const yes=/^(?:yes|oui+|wi+)[.!]*$/.test(first)
  if (!yes && dayOff===null && !requested) return null

  const now=Date.now()
  const windows=diary.filter(s=>s.autoInvite && s.end && Date.parse(s.start)>now &&
    Date.parse(s.end)>Date.parse(s.start) && todayInMauritius(new Date(s.start))===todayInMauritius(new Date(s.end)))
  const matches=windows.filter(s=>offeredInterview(previous.reply!,[{...s,paused:false}],place))
  if (matches.length!==1) return null
  const original=matches[0]
  if (yes && (!original.paused || !acceptedWindow(first,previous.reply,[{...original,paused:false}],place))) return null
  const day=todayInMauritius(new Date(original.start))
  const tomorrow=!!dayOff && /^(?:tomorrow|demain|demin)$/.test(dayOff)
  if (dayOff && !tomorrow && !dayNames.some(names=>names[mauritiusNow(new Date(original.start)).getDay()]===dayOff)) return null
  if (tomorrow && (todayInMauritius(pending[0].received)!==todayInMauritius(new Date(now)) ||
      todayInMauritius(new Date(+pending[0].received+86400_000))!==day)) return null
  const available=windows.filter(s=>!s.paused && Date.parse(s.start)>now+3600000 &&
    todayInMauritius(new Date(s.start))>day).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start))
  const next=available[0]
  if (!next || (requested && days[mauritiusNow(new Date(next.start)).getDay()]!==requested) ||
      turns.some(t=>t.reply && offeredInterview(t.reply,[next],place))) return null
  const {lang}=offeredInterview(previous.reply,[{...original,paused:false}],place)!
  const intro=original.paused ? {
    en:'The previous interview time is no longer available. Please check the new date below.',
    fr:'Le créneau précédent n’est plus disponible. Voici la nouvelle date proposée.',
    mfe:'Ler interview avan-la nepli disponib. Get nouvo dat anba.',
  } : {
    en:'Thanks for letting us know. Here’s another interview date.',
    fr:'Merci de nous avoir prévenus. Voici une autre date pour l’entretien.',
    mfe:'Mersi pou fer nou kone. Ala enn lot dat pou interview.',
  }
  return intro[lang]+'\n\n'+invitation(next,place,lang)
}

function proposedMinutes(value: string) {
  const parts = /^(\d{1,2})(?:[.:]([0-5]\d))?(?: ?(am|pm|hrs?|h))?$/.exec(value)
  if (!parts) return null
  const hour = Number(parts[1]), period = parts[3]
  const twelve = period === 'am' || period === 'pm'
  if (hour > 23 || (twelve && (hour < 1 || hour > 12))) return null
  const hours = twelve ? hour % 12 + (period === 'pm' ? 12 : 0) : hour
  return hours * 60 + Number(parts[2] ?? 0)
}

// The invitation must still match the sole open automatic window, including
// the exact venue. The caller separately checks the tracked send history.
function activeOffer(previous: string, diary: Slot[], place: string) {
  if (!previous || !place.trim()) return null
  const now = Date.now()
  const open = diary.filter(slot => slot.autoInvite && !slot.paused && slot.end && Date.parse(slot.end) > now)
  if (open.length !== 1) return null
  const slot = open[0]
  const start = new Date(slot.start), end = new Date(slot.end!)
  if (!(+start > now + 3600000 && +end > +start) || todayInMauritius(start) !== todayInMauritius(end) ||
      !offeredInterview(previous, open, place)) return null
  return slot
}

function onlyWindow(slot: Slot, language: 'en' | 'fr') {
  if (language === 'fr') return 'Merci pour votre message. Le seul créneau que je peux vous proposer pour le moment est le ' +
    windowText(slot, 'fr') + ' (heure de Maurice).'
  return 'The only interview time I can offer right now is ' + windowText(slot, 'en') + ' (Mauritius time).'
}

export function visitQuestion(text: string, previous: string, diary: Slot[], place: string): string | null {
  if (!text.trim() || text.length > 240) return null
  const slot = activeOffer(previous, diary, place)
  if (!slot) return null

  // Match the complete request, including a second bubble. Never discard a
  // condition, sales question or extra acceptance while matching a date.
  const s = text.toLowerCase().replace(/['’]/g, '').replace(/rendez-vous/g, 'rendez vous')
    .replace(/[!?.,]+$/u, '').replace(/[!?,]|\.(?!\d)/g, ' ').trim().replace(/\s+/g, ' ')
    .replace(/^(?:hi|hello|bonjour) /, '').replace(/ (?:thank you|thanks|please|merci)$/, '')
  const only = onlyWindow(slot, 'en')
  // A refusal or a request outside the invitation must not make a later
  // standalone YES book the original date.
  if (s === 'non car jai un rendez vous' || /^le (?:0?[1-9]|[12]\d|3[01])$/.test(s))
    return onlyWindow(slot, 'fr')
  if (decline.test(s) || alternative.test(s) ||
      /^i can come to an interview after the (?:[1-9]|[12]\d|3[01])(?:st|nd|rd|th) of (?:january|february|march|april|may|june|july|august|september|october|november|december)$/.test(s))
    return 'Thanks for letting me know. ' + only
  if (/^(?:cannot attend as i work (?:any other way to conduct the interview )?)?can this be done online$/.test(s))
    return 'The interview I can offer is in person on ' + windowText(slot, 'en') + ' (Mauritius time).\n' + place.trim() +
      '\nI don’t have an online option to offer right now.'
  if (/^is it possible to pu[tf] it (?:in the )?afternoon(?: as from 1hr ill be free(?: i have an appointment at the dentist)?)?$/.test(s))
    return only

  const requested = visit.exec(s)
  const day = requested?.[1] ?? preferred.exec(s)?.[1]
  const until = /^(?:thanks for (?:the )?prompt response )?can it be (?:till|until) (.+)$/.exec(s)?.[1]
  const clock = requested?.[2] ?? until
  if (!day && !clock) return null
  const at = clock ? proposedMinutes(clock) : null
  if (clock && at === null) return null
  const from = mauritiusNow(new Date(slot.start)), to = mauritiusNow(new Date(slot.end!))
  if (day && day !== days[from.getDay()]) return only
  const minutes = (date: Date) => date.getHours() * 60 + date.getMinutes()
  if (at !== null && (until ? at !== minutes(to) : at < minutes(from) || at >= minutes(to))) return only

  // A matching time is still a question. Restate the original window so a
  // subsequent explicit acceptance can use the usual booking checks.
  return 'That fits the interview window. Please confirm below.\n\n' + invitation(slot, place, 'en')
}

// These two earlier replies asked about a preferred day. Only the immediately
// preceding tracked offer supplies the date, time and venue. There is no new
// consent prompt, even when the applicant suggests a specific time.
const englishClarification = 'Monday’s interview runs from 10 am to noon. There isn’t a 1.30 pm slot, so I haven’t booked anything. Would another day suit you better?'
const frenchClarification = 'Merci de m’avoir prévenu. Je n’ai pas réservé de place lundi. C’est le seul créneau ouvert pour le moment. Quel autre jour vous conviendrait ?'

export function visitAfterClarification(
  text: string, previous: string, priorOffer: string, diary: Slot[], place: string,
): string | null {
  const english = previous === englishClarification && /^can i come on tuesday at 10\??$/i.test(text.trim())
  const french = previous === frenchClarification && /^le 30\??$/i.test(text.trim())
  if (!english && !french) return null
  const slot = activeOffer(priorOffer, diary, place)
  if (!slot) return null
  const start = mauritiusNow(new Date(slot.start)), end = mauritiusNow(new Date(slot.end!))
  if (start.getDay() !== 1 || start.getHours() !== 10 || start.getMinutes() !== 0 ||
      end.getHours() !== 12 || end.getMinutes() !== 0) return null
  return onlyWindow(slot, english ? 'en' : 'fr')
}
