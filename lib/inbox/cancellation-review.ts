import { declinesPurchase, fold } from './confirmation-gate'
export { declinesPurchase }

// Review signals only. Neither a request nor an outgoing sentence proves that
// the delivery was cancelled. In particular, never act on an order by name.
const words = (text: string) => fold(text).replace(/'/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

// Drop quoted examples in reported speech, while keeping a request sent
// entirely in quotes. Strip links before splitting on punctuation.
function statements(text: string) {
  const plain = text.replace(/https?:\/\/\S+/gi, ' ')
  const unquoted = plain.replace(/"[^"\n]+"|“[^”\n]+”|«[^»\n]+»|(?:^|\s)['‘][^'\n’]+['’](?=\s|[.,!?]|$)/g, ' ')
  return (words(unquoted) ? unquoted : plain).split(/[.!?;\n]+/).map(words)
}

const CANCEL = /\b(?:cancel|kansel|kennsel|anile|annul(?:e|er|ez))\b(?! (?:(?:my|the|a|mon|ma|le|la) )?(?:payment|transfer|subscription|membership|appointment|abonnement|virement|paiement|button|link)\b)/
const NEGATED = /\b(?:(?:do not|dont|did not|didnt|never) (?:(?:wish|want|ask)(?: you)? to |say )?|(?:not to|no need to|pa|pa oule|pa le|pa anvi|pa bizin|pas|ne veux pas|ne souhaite pas) )(?:please )?(?:cancel|kansel|kennsel|anile|annul(?:e|er|ez))\b|\b(?:n ?annul(?:e|ez)|annul(?:e|er|ez)) pas\b/g
// Cancelling one slot and naming its replacement is a date change.
const DAY = '(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|zordi|demin|lindi|merkredi|zedi|vandredi|samdi|dimans)'
const MOVE_DAY = new RegExp('\\b(?:cancel|annule[rz]?|kansel|anile) (?:the |la )?(?:delivery |livraison |livrezon )?(?:for |de |pou )?' + DAY + ' (?:and |et |ek )?(?:please )?(?:deliver|move|reschedule|send|come|livrez|livrer|livre|vinn) (?:it )?(?:to |for |on |le |pou )?' + DAY + '\\b', 'g')
const DECLINES_ORDER = /\b(?:(?:i )?(?:dont|do not) (?:want|need) (?:it|the order|my order|this order)(?: any ?more)?|no longer (?:want|need) (?:it|this|the order|my order)|ne (?:veux|souhaite) plus (?:ma|la|cette) commande|mo (?:nepli|pa) (?:bizin|le|oule) (?:sa|li|mo komann)(?: pli)?)(?: (?:please|pl[sz]|thanks|thank you|svp|merci))?$/
// An unqualified stop is a handoff. "Don't deliver before 3", "don't
// deliver to my office" and "you don't deliver?" are different requests.
const STOP_DELIVERY = /^(?:(?:hey|hi|hello|sorry|please|pl[sz]|svp|kindly|bonjour|merci|silvouple|can you|could you) )*(?:(?:dont|do not) (?:deliver|send|ship)|stop (?:the |my )?delivery|ne pas (?:me )?livrer|ne (?:me )?livrez pas|pa (?:livre|livrer|livray))(?: (?:it|this|this order|my order|the order|sa|li|mo komann|ma commande|la commande|to me|any ?more|again|please|pl[sz]|thanks|thank you|svp|merci|silvouple))*$/

export function isCancellationRequest(text: string | null | undefined): boolean {
  if (!text) return false
  return statements(text).some(line => {
    return CANCEL.test(line.replace(NEGATED, ' ').replace(MOVE_DAY, ' ')) || STOP_DELIVERY.test(line) || DECLINES_ORDER.test(line)
  })
}

// The automated sender has no cancellation operation. A draft can promise
// cancellation even if the latest inbound only says "ok" or is an attachment.
const CANCELLED = /\b(?:order|delivery|booking|parcel|it|its) (?:\d+ )?(?:(?:is|was|has|will|already|now|been|be|successfully) ){0,4}cancell?ed\b|^(?:ok |okay |yes )?cancell?ed\b|\bcancell?ed as requested\b/
const PROMISE = /\b(?:we|i)(?:ve| have|ll| will| can now| are going to)? (?:now |already |successfully )?cancel(?:l?ed)?(?:$| (?:it|(?:(?:your|this|the) )?(?:\w+ ){0,2}(?:order|delivery|booking|parcel))\b)|\b(?:confirm|confirmed|processed) (?:the |your )?cancellation\b|\bcancellation (?:is |has been )?(?:confirmed|complete|completed|processed|successful)\b/
const STOPPED = /\b(?:(?:we|i) (?:will not|wont) (?:deliver|send|ship)(?: (?:it|your order))?|no delivery will be made)(?: (?:any ?more|as requested))?$/
const FRENCH_CREOLE = /\b(?:(?:commande|livraison) (?:a ete |est |sera |bien |est bien |a bien ete )?annulee?|(?:nous avons|on a|jai|cest) annule|(?:nous allons|on va|je vais) annuler (?:la |votre )?(?:commande|livraison)|annulee? comme demande|annulation (?:est )?(?:confirmee|effectuee)|(?:finn|fin|inn|pou) (?:anile|kansel|cancel|annule)|(?:komann|livrezon) (?:anile|kansel|cancel))\b/
const NOT_CANCELLED = /\bno (?:order|booking|delivery|parcel) (?:was |is |has been )?cancell?ed\b|\b(?:not|never|isnt|wasnt|havent|hasnt|pas|pa) (?:been |yet |ete |encore |finn |inn ){0,2}(?:cancell?ed|annulee?|anile|kansel|cancel)\b/g
const QUESTION = /^(?:(?:was|is|has) (?:your|the) (?:order|delivery|booking)|(?:if|whether|si) )/

export function hasCancellationClaim(text: string | null | undefined): boolean {
  if (!text) return false
  return statements(text).some(part => {
    const line = part.replace(NOT_CANCELLED, ' ')
    return !QUESTION.test(line) && (CANCELLED.test(line) || PROMISE.test(line) || STOPPED.test(line) || FRENCH_CREOLE.test(line))
  })
}

type Message = { text: string | null } & ({ direction: 'in' | 'out' } | { fromBusiness: boolean })

// A second bubble ("please", a number, a photo) must not hide the request.
// Stop at the preceding business response so an older order stays in the past.
export function latestRunRequestsCancellation(messages: readonly Message[]): boolean {
  let foundCustomer = false
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if ('direction' in m ? m.direction === 'out' : m.fromBusiness) {
      if (foundCustomer) break
      continue
    }
    foundCustomer = true
    if (isCancellationRequest(m.text) || declinesPurchase(m.text)) return true
  }
  return false
}
