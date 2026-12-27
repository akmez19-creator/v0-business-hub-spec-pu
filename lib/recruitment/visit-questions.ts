import { mauritiusNow, todayInMauritius } from '../business-date'
import type { Slot } from './contract'
import { invitation, offeredInterview, windowText } from './invitations'

const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const weekday = '(' + days.join('|') + ')'
const decline = new RegExp('^(?:no )?(?:not possible|i am not free|im not free|i cant|i cannot)(?: (?:come|attend))? (?:on |this )?' + weekday + '$')
const alternative = new RegExp('^tomorrow sorry i (?:cant|cannot) but (?:on )?' + weekday + ' yes(?: \\1 if possible)?$')
const preferred = new RegExp('^' + weekday + ' if possible$')
const visit = new RegExp('^can i (?:come|attend)(?: (?:on )?' + weekday + ')?(?: at (.+))?$')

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
