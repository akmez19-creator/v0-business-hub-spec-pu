/**
 * Should this turn end in an ORDER CONFIRMATION at all?
 *
 * "Product + phone + locality known = confirm" is the owner's rule and it is
 * right for the common turn: the customer has just given the missing fact. But
 * the facts stay known for the rest of the thread, so the same rule kept firing
 * on turns where nothing was being ordered. MEASURED 5-8 Oct in
 * inbox_reply_audits, drafts the agents threw away: "Postage how much ?"
 * (#921), "Please cancel my order" (#278), "No delivery yet" (#293), "Sir r u
 * coming today" (#579), "still out of stock please?" (#279), "OK thanks"
 * (#181), "Will give u location 2morow" (#84) - every one was answered with a
 * fresh confirmation and the agent typed the real answer by hand.
 *
 * The latest customer run decides, in code, BEFORE the model is asked: a hold
 * goes into the prompt so the model answers the question, and after the model
 * returns a confirmation template is stripped if it ignored that.
 *
 * Fault / exchange messages are not here on purpose: after-sales.ts already
 * routes them, and a hold must never be read as "not an exchange".
 */
import type { CustomerLanguage } from '@/lib/inbox/customer-language'

export type ConfirmationHold = 'question' | 'delivery_status' | 'cancel' | 'change' | 'later' | 'dispute' | 'thanks' | 'no_intent'

/** Lowercase, accent-free, straight apostrophes, links removed, single spaces. */
export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u02bc`´]/g, "'")
    .replace(/https?:\/\/\S+/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

// A decision to walk away from a purchase blocks private sales automation.
// It is not proof of an existing booking. Never apply this signal to stock,
// dispatch, or the cancellation status of a customer order.
export function declinesPurchase(text: string | null | undefined): boolean {
  if (!text || text.length > 180 || !/^[a-z\s!.,'’\-]+$/i.test(text)) return false
  return /^(?:sorry |no |no thanks )?i (?:will not|wont) (?:go ahead|proceed) with (?:the|my|this) order(?: (?:thank you|thanks)(?: anyways?| though)?)?$/.test(fold(text).replace(/'/g, '').replace(/[^a-z0-9]+/g, ' ').trim())
}

/** A Mauritian mobile written anywhere in the text: the customer is answering our question. */
const PHONE = /(?<!\d)5\d(?:[\s.-]?\d){6}(?!\d)/

const CANCEL = /\b(cancel\w*|annul\w*|kennsel|kansel|pa (bizin|oule|ole|le) (pli|plus)|don'?t want (it |them )?(any ?more|now)|no longer (want|need)|ne (veux|souhaite) plus|laisse(z)? tomber|forget it|pa pran li|not (taking|interested)( any ?more)?|pas interess\w*|pa interes\w*)\b/

/** They are waiting for a parcel that has not come: unambiguous whatever the thread holds. */
const WAITING = /\b(no delivery yet|not (yet )?(received|delivered|arrived)|haven'?t (received|got|had)|still (waiting|not|nothing|haven)|waiting (for|since|on)|j'?attends?|toujours (pas|rien)|pas (encore )?recu|pa (ankor|encore) (gagn\w*|resevwar|livre)|nobody (called|came|come)|no ?one (called|came)|personne (ne )?(m'?a )?(appel\w*|venu)|personn pa|rider (call|called|came)|driver (call|called|came)|missed (the |your |a )?call|where is my|kot mo (komann|commande|colis|produit)|mo pa (ankor )?gagn)\b/

/**
 * Timing questions. On a thread with an open order they are about THAT
 * delivery ("Sir r u coming today", #579). On a fresh lead "When can it be
 * delivered" is a buying question whose answer IS the confirmation - agents
 * sent the template as-is on 5 such turns (#1053, #725, #262, #405, #77).
 */
const TIMING = /\b(r u coming|are you coming|you coming|(coming|passing|venir|vini|passer?) (today|tomorrow|zordi|aujourd'?hui|demain)|what time|quelle heure|ki ler|ki l'?er|when (will|does|is|do) (the |your |you )?(rider|driver|come)|a quelle heure)\b/

const DISPUTE = /\b(pay only|only pay|i'?ll pay \S+ only|too (expensive|much|dear)|trop cher|tro ser|expensive|discount|rabais|cheaper|moins cher|negoci\w*|last price|best price|dernier prix|reduce (the )?price|baisse)\b/

const FACT = /\b(location|address|adress|adresse|number|numero|locality|localite|contact|landrwa|lakaz)\b/
/** "Will give u location 2morow" (#84): a fact is promised, not given. A plain "deliver tomorrow at my address" is not this. */
const GIVE_LATER = /\b(will|'?ll|gonna|going to|pou|va|vais|mo ava?|m'?a)\b[^.?!]{0,30}\b(give|send|share|tell|let you know|envoy\w*|donn\w*|avoy\w*|dir)\b|\b(give|send|share|tell|envoy\w*|donn\w*|avoy\w*)\b[^.?!]{0,40}\b(later|plus tard|pli tar|tomorrow|2morow|2moro|2mrw|tmrw|tmr|demain|apre|afterwards|next week|when i get home|once i)\b|\b(don'?t have|pena|pa ena|n'?ai pas)\b[^.?!]{0,20}\b(yet|now|ankor|encore|pour l'?instant)\b/

/**
 * A change that names no destination: "for another product", "something
 * else". A change WITH a value ("make it 2", "black instead") is a normal
 * amendment and goes through; the model must state the new value for the
 * amendment path to apply it.
 */
const VAGUE_CHANGE = /\b((for|pou|pour|to|with) (another|a different|other|enn lot|un autre|une autre|some other)( one| product| item| model| thing| kiksoz| zafer| produit| article| modele)?|something else|other (product|item|model)|different (product|item|model)|un autre (produit|article|modele)|autre chose|enn lot (kiksoz|zafer|prodwi)|change (my|the) (order|product|item)|want to change|would like to change|mo le sanz|mo anvi sanz|je veux changer|je voudrais changer)\b/

const THANKS = /\b(thanks?|thank you|thx|ty|merci|mersi|cheers)\b/
/** Words that may ride along with a thank-you without making it a new request. */
const ACK = /\b(ok(ay)?|oui|yes|wi|d'?accord|dakor|noted|fine|alright|sure|good|great|perfect|parfait|bon|bien|beaucoup|a lot|so much|very much|much|you|u|vous|dear|sir|madam|bye|have a (nice|good) day|bonne journee)\b/g

/**
 * Questions the ORDER CONFIRMATION TEMPLATE does not answer. Price, payment
 * method, delivery day and "do you deliver to X" are NOT here on purpose: the
 * template states the price line, the payment options and the day, and on
 * 5-8 Oct agents sent it unchanged on exactly those turns ("how much?",
 * "Payment by juice!", "Can delivery be done on Friday pls?", "Do you
 * delivery Beau bassin please").
 */
const QUESTION = /\b(postage|post it|by post|par (la )?poste|la poste|frais de (port|livraison)|shipping|delivery (fee|cost|charge)s?|cout de livraison|livraison (payant\w*|est gratuit\w*)|available|availability|disponib\w*|in stock|en stock|ena stock|still (have|got)|stock|warranty|garanti\w*|guarantee|material|materiel|dimensions?|measurements?|how (big|long|wide|heavy|tall)|weight|poids|rechargeable|battery|batterie|waterproof|how (does|do) (it|this|u|you) (work|use)|comment (ca|sa) (marche|fonctionne)|kouma (sa|li) (marse|fonksion)|what (is|are) (it|this|these) (for|made)|call ?back|call me|appel\w* moi|apel moi|phone me)\b/

export type GateContext = {
  /** An order already exists on this thread: timing questions are about it. */
  hasOpenOrder?: boolean
}

/**
 * Why this turn must NOT be answered with an order confirmation, or null when
 * it may be. Reads only the customer's latest run of messages.
 *
 * Calibrated on inbox_reply_audits 5-8 Oct: of 167 confirmations the agents
 * sent as-is, none of these rules fires; of the ones they threw away, the
 * rules catch the question / complaint / cancel / price-objection turns, and
 * the missing-phone / missing-locality ones are caught by the route's guard.
 */
export function confirmationHold(latestCustomerText: string | null | undefined, context: GateContext = {}): ConfirmationHold | null {
  const raw = (latestCustomerText ?? '').trim()
  if (!raw) return null
  // "buy 1 get 1" is an offer name, not the verb "get".
  const t = fold(raw).replace(/\bbuy ?(1|one) ?get ?(1|one)( free)?\b/g, 'b1g1')

  if (CANCEL.test(t) || declinesPurchase(raw)) return 'cancel'
  if (WAITING.test(t)) return 'delivery_status'
  if (context.hasOpenOrder && (TIMING.test(t) || /\b(?:when|wen|quand|kan|ki (?:zour|jour))\b[^.!?]{0,48}\b(?:receiv\w*|recevr\w*|recoi\w*|gagn\w*|ggne|get it|get (?:my|the) order|(?:my order|mon colis|ma commande) (?:will |va )?(?:arriv\w*|be delivered))\b/.test(t))) return 'delivery_status'
  if (DISPUTE.test(t)) return 'dispute'
  if (FACT.test(t) && GIVE_LATER.test(t) && !PHONE.test(t)) return 'later'
  if (VAGUE_CHANGE.test(t)) return 'change'
  // A number in the message is the answer to "contact number please?"
  if (PHONE.test(t)) return null
  if (THANKS.test(t)) {
    const rest = t.replace(new RegExp(THANKS.source, 'g'), ' ').replace(ACK, ' ').replace(/[^a-z0-9]/g, '')
    if (!rest) return 'thanks'
  }
  if (QUESTION.test(t)) return 'question'
  return null
}

/**
 * FACTS ON FILE ARE NOT THE CUSTOMER'S "YES". When the number was typed in the
 * chat, giving it IS the handshake and the owner's rule above holds. When the
 * number and address come from the customer's record instead, nothing in the
 * chat has said they want anything: Rajen Vayty, 9 Oct, wrote "Hi" under the
 * EMS Foot Massager post and - number and Bel Etang found on file - got a full
 * order confirmation. On that path the customer's own words since our last
 * confirmation must ask for the product: a buying verb, a quantity, or a yes /
 * colour / number answering the question we just asked. A price question
 * ("Price plse", Marie-Ange 8 Oct) is not that - she changed product between
 * the question and "Interested can I have 3 black".
 */
export type Turn = { from: 'business' | 'customer'; text: string }

export function turnsOf(transcript: string): Turn[] {
  const turns: Turn[] = []
  for (const raw of transcript.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('Business:')) turns.push({ from: 'business', text: line.slice('Business:'.length).trim() })
    else if (line.startsWith('Customer:')) turns.push({ from: 'customer', text: line.slice('Customer:'.length).trim() })
    else if (turns.length) turns[turns.length - 1].text += `\n${line}`
  }
  return turns
}

const COLOUR = 'black|white|blue|grey|gray|red|green|pink|purple|beige|brown|yellow|orange|silver|gold|noire?|blanc(he)?|bleue?|rouge|verte?|rose|grise?|violet|jaune|marron|dore|argente'
const COUNT = '\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|une?|deux|trois|quatre|cinq|dix|enn|trwa|kat|sink'
const UNIT = 'x|pcs?|pce|pieces?|units?|sets?|pairs?|paires?|boxes?|box|packs?|packets?|nos?|kits?|rolls?|bottles?|lots?|sachets?|boites?|bwat'
/** Things one asks to be sent that are not the product. */
const NOT_GOODS = '(?!(a |an |the |some |more |your |ur |any )?(photo|pic|picture|video|price|pricing|link|detail|info|information|catalog|catalogue|list|number|location|address|message|msg|screenshot|sample|image|size|dimension|measurement|colour|color|option|time|update|invoice|receipt|bill|refund|money|back|quote|quotation|discount|reduction)s?\\b)'

const WANT: RegExp[] = [
  /\binteres(ted|se|e)\b/,
  /\b(i|we) (want|need|take|buy|order|purchase|book|reserve|wish) (to )?(have|get|buy|order|purchase|take|book|try|it|one|two|three|some|this|that|them|these|those|a |an |the |\d)/,
  /\b(i|we)('?d| would|'?ll| will| wanna| want to| would like to| wish to| need to|'?m going to| am going to) (like|take|buy|order|purchase|book|reserve|have|get|try)( to)? (have|get|buy|order|purchase|take|book|try|it|one|two|three|some|this|that|them|these|those|a |an |the |\d)/,
  /\bwant (it|one|two|three|some|this|that|them|these|to (order|buy|purchase|get|take|have|try))\b/,
  // "Hello! Can I get more info on this?" is the Messenger ad button, not an order
  new RegExp(`\\b(can|could|may) (i|we) (have|get|order|book|buy|take|reserve) ${NOT_GOODS}`),
  /\b(location shared|maps\.google\.|maps\.app\.goo\.gl|goo\.gl\/maps)/,
  /\b(can|could|would) (you|u) (deliver|send|bring) (it|one|two|three|\d+|them|(me|us) (one|two|three|\d+|it|them))\b/,
  new RegExp(`\\b(send|deliver|bring|give|get|book|reserve|keep) (me|us) ${NOT_GOODS}(one|two|three|some|it|this|that|them|\\d+|a |an )`),
  /\b(book|reserve|keep|pack|prepare) (one|two|three|\d+|it|this|that|them)( for (me|us))?\b/,
  /\bi'?ll (have|take|get|buy|order|go (for|with))\b/,
  /\b(go ahead|proceed|confirm(ed)?|(place|make|put) (an |my |the )?order|order (one|two|three|\d+|it|this|that|now|pls|please|plz|svp)|(to|wanna|gonna|like to|want to|would like to) (order|buy|purchase|book)|buy (one|two|three|\d+|it|this|that|them)|purchase|need (one|two|three|\d+|it|this|that|them|some|a |an )|need (one |a |1 )?(pls|please|plz))\b/,
  /\bhow (do i|do we|can i|can we|to) (order|buy|get (it|one)|pay)\b/,
  // "Please add washing machine cleaner also" (#532); the Messenger offer button (#1081, #1057 - agents confirm these)
  /\b(add|ajoute\w*|azout\w*) (a |an |one |two |\d+ |the |le |la |enn )?\w/,
  /\b(get offers?|recevoir des offres|gagn\w* (bann )?lof)\b/,
  /\b(je (veux|voudrais?|prends?|prendrai|souhaite(rais)?|desire|vais prendre|commande|reserve|achete)|j'?aimerais|j'?en (veux|prends|voudrais|prendrais?)|commander|passer (une |ma |la )?commande|une commande (de|pour)|envoy\w*[- ]?(moi|nous)[- ]?(en|un|une|\d|svp|stp)|livr\w*[- ]?(moi|nous)|il m'?en faut|j'?ai besoin d|besoin d'?(un|une|\d)|ca m'?interesse|d'?accord pour|je confirme|c'?est bon pour moi|on confirme|je (le|la|les) (prends|veux)|ok pour (moi|la commande|une|un|\d))\b/,
  /\b(mo (le|oule|ole|anvi|bizin|bizen|pou pran|pran|pe pran|rod|rode|interese|konfirme|pe rod)|mo ti pou (le|pran)|pou komann|komann\w*|avoy\w* mwa|donn\w* mwa|anvi gagn|nou (le|oule|bizin|pran)|mo'?nn (deside|interese)|(ki manier|kouma) pou komann)\b/,
]

/** A quantity is an order: "3 black", "2 pls", "x2", "want 1", "make it 3". Not a time ("at 10 pls"). */
const QTY = new RegExp(
  `\\b(${COUNT})\\s*(${UNIT}|${COLOUR})\\b` +
    `|\\bx\\s?\\d{1,2}\\b` +
    `|(?<!\\b(?:at|by|before|after|around|till|until|vers|avant|apres|a|le|du)\\s)\\b(${COUNT})\\s+(pls|please|plz|svp|stp|of (them|these|those|this|the|each)|for me|for us|each)\\b` +
    `|\\b(want|need|take|order|have|get|send|deliver|buy|book|make it|change (it )?to|instead|rather|plutot|au lieu de|pran|bizin|bizen|le|oule|anvi|veux|voudrais|prends?|commande|komann|avoye?|donne?|gagne?|fai?re? li|fer li|met(te)? li)\\s+(${COUNT})\\b`,
)

/**
 * Arranging the delivery IS the order - the turns agents confirm as-is without
 * a number typed (14 days of inbox_reply_audits): "Delivery to Bain Boeuf
 * please", "Livraison vendredi alors", "Tomorrow then?", "Payment by juice!",
 * "Can delivery be done on Friday pls?", "Wen can u deliver". A day is not
 * that when the question is whether the rider is coming (TIMING) or where the
 * parcel is (WAITING) - those are about a delivery they already expect.
 */
const DAY = /\b(tomorrow|2morrow|2moro|2morow|2mrw|tmrw|tmr|demain|dime|today|zordi|aujourd'?hui|monday|tuesday|wednesday|thursday|friday|saturday|sunday|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|lindi|merkredi|zedi|vandredi|samdi|dimans|next week|semaine prochaine|this week|cette semaine|morning|afternoon|evening|matin|apres[- ]?midi|tanto|aswar|office hours|working h(ou)?rs|before noon|week[- ]?end)\b|\b(after|before|apres|avant|vers|around|at|a|from|till|until)\s*\d{1,2}\s*(h|hr|hrs|am|pm|a\.m|p\.m|:\d{2}|er|heures?|o'?clock)\b/
const PAYMENT = /\b(payment|pay|paie?ment|payer|peye|cash|kas|juice|mcb|bank transfer|transfer|on delivery|cod)\b/
const DELIVERY_ASK = /\b(deliver\w*|livr\w*|livraison|delivery)\s+(to|at|in|here|possible|tomorrow|today|demain|zordi|aujourd|on|for|by|before|after|this|next|la|le|dan|dans|a|au|pou|how|when|wen)\b|\b(when|wen|ki (zour|jour|ler)|quand|kan)\b.{0,20}\b(deliver\w*|livr\w*|delivery|livraison|gagn\w*|ggne)\b|\b(can|could|possible)\b.{0,15}\b(deliver\w*|delivery|livraison)\b|\bdo (you|u) (deliver\w*|delivery)\b/

/** Single-word locality names that are also ordinary words or first names: they count only after a place cue. */
const AMBIGUOUS_PLACE = new Set(['modern', 'cottage', 'bananes', 'amitie', 'constance', 'caroline', 'olivia', 'solitude', 'boundary', 'venus', 'reunion', 'providence', 'riverside', 'circonstance', 'castel', 'bassin', 'cassis', 'visitation', 'fuel', 'alma', 'stanley', 'robinson', 'melrose', 'hermitage', 'ilot', 'palma', 'valentina', 'kendra', 'surinam', 'britannia', 'caudan'])
const PLACE_CUE = /\b(at|in|to|from|near|dan|dans|a|au|aux|pres|kot|cot|deliver\w*|delivery|livraison|livr\w*|address|adresse|location|localite|locality|live|living|stay|staying|work|working|rest|reste|res|habite|travay|travail|situe|lakaz|lacaz|kaz|home|house|office|biro)\b/

/** Letters and digits only: "L'Escalier" and "Lescalier", "Poudre d'Or" and "poudre dor" compare equal. */
const plain = (s: string) => fold(s).replace(/'/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()

/**
 * Does one of the customer's bubbles name a place we deliver to? Exact names
 * only - the fuzzy address matcher is for text already known to be an
 * address. Multi-word names stand anywhere ("Delivery to Bain Boeuf please");
 * a single-word name needs a short, address-like bubble ("VACOAS") or a place
 * cue before it ("Am in Glen park Vacoas"), and the ambiguous ones the cue.
 */
function namesPlace(bubbles: string[], localities: readonly string[]): string | null {
  const places = localities.map(plain).filter(Boolean)
  if (!places.length) return null
  for (const bubble of bubbles) {
    const text = plain(bubble)
    if (!text) continue
    const short = text.split(' ').length <= 6
    for (const place of places) {
      // "Rosehill", "Beaubassin": a two-word town typed as one; "Ste Croix" for Sainte Croix
      const forms = place.includes(' ') ? [place, place.replace(/ /g, ''), place.replace(/^saint(e?) /, 'st$1 ')] : [place]
      const at = forms.map((f) => new RegExp(`(?:^|\\s)${f}(?=\\s|$)`).exec(text)).find(Boolean)
      if (!at) continue
      if (place.includes(' ')) return place
      if (short && !AMBIGUOUS_PLACE.has(place)) return place
      const before = text.slice(0, at.index).trim().split(' ').slice(-3).join(' ')
      if (PLACE_CUE.test(before)) return place
    }
  }
  return null
}

/** Our question whose plain "yes" / colour / number answer is an order. */
const ASKED_TO_ORDER = /\b(would you like (to (order|take|go ahead|proceed|confirm|book|have)|one|it|them|us to (confirm|book|deliver))|do you (want|wish|need) (to (order|book|proceed|confirm|have)|it|one|them|some)|shall (we|i) (confirm|book|proceed|place|go ahead|deliver)|can (we|i) (confirm|book|go ahead|place|deliver)|(confirm|place) (your|the) order|how many|which (colour|color|size|one|model)|what (colour|color|size)|interested\?|voulez[- ]vous (commander|confirmer|le|la|en|que)|souhaitez[- ]vous (commander|confirmer|le|la|en|que)|on confirme|je confirme|combien|quelle (couleur|taille)|ou (le|oule|anvi|pou) (komann|pran|konfirme)|komye|ki kantite|ki kouler|eski ou (le|oule))\b/
const YES = /^(yes+|yep|yeah|yup|ya|yas|oui+|wi+|ok(ay|ey|k)?|okk+|k|d'?accord|dakor|sure|of course|bien sur|go ahead|please|pls|plz|svp|stp|alright|fine|good|correct|exact(ly|ement)?|c'?est bon|sa bon|korek|parfait|perfect|confirm(ed|e|er)?|yes (please|pls|plz)|ok(ay)? (pls|please|svp|stp|go ahead|confirm)|oui+ (svp|stp|merci)|wi+ (svp|stp|mersi)|yes ok|ok yes|oui+ oui+|wi+ wi+|yes yes)$/
/** "Bjr oui", "Hello yes": the greeting in front of the answer is not part of it. */
const GREETING_PREFIX = /^(?:(?:hi|hello|hey|hii+|bjr|bonjour|bonzour|bonsoir|bonswar|salut|good (?:morning|afternoon|evening))\s+)+/
const LEADING_YES = /^(?:yes+|yep|yeah|oui|wi|ok(?:ay)?|d'?accord|dakor|sure|confirm(?:ed|e)?|c'?est bon|korek)\b[,.!: ]*(.*)$/
const isYes = (answer: string, raw = answer) => {
  const text = answer.replace(GREETING_PREFIX, '').replace(/^(?:mais|ben|bon|wi|yes|oui) (?=oui|yes|wi)/, '').replace(/[,.!]+$/, '').trim()
  if (YES.test(text)) return true
  // "Yes. Cash on delivery, Rose Hill, 57000000": the yes with the delivery details
  // behind it, which the agents book as-is. Not when a question or a condition follows.
  const rest = LEADING_YES.exec(text)?.[1]
  return rest !== undefined && rest.length <= 160 && !raw.includes('?') && !CONDITIONAL_OR_DECLINED.test(rest) && !PRICE_ENQUIRY.test(rest)
}
/** Our own "where should we deliver?" / "contact number please" after a quote: the details the customer gives are the order. */
const ASKED_FOR_DETAILS = /\b(?:where (?:to|do you want|should we|would you like|can we|shall we|do we)\b[^?]{0,40}\bdeliver|delivery (?:address|locality|area|to where)\b|which (?:locality|area|town|region)\b|contact number(?: please)?|your (?:number|contact|address|locality)\b|ou (?:souhaitez|voulez)[- ]vous (?:la livraison|etre livr|recevoir)|ou (?:doit|devons)[- ]on livrer|dans quelle (?:localite|region|ville)|(?:votre|quel est votre) (?:numero|adresse|localite)|ki landrwa|kot (?:ou|to|pou) (?:ete|reste|le livre|livre))\b/
/** "Two", "2 pls", "deux": a quantity alone, answering our quote or invitation, is the order. */
const COUNT_ANSWER = /^(?:x\s?)?(?:\d{1,2}|one|two|three|four|five|six|un|une|deux|trois|quatre|cinq|enn|de|trwa)(?:\s?(?:x|pcs|pieces?|pairs?|sets?|units?|lots?))?(?: (?:pls|please|plz|svp|stp|for me|pou mwa))?$/

const PRICE_ENQUIRY = /\b(?:how much|what(?:'s| is) (?:the )?(?:price|cost)|(?:price|prix|cost) (?:please|pls|plz|svp|stp|for|of|pou|pour)|(?:quel|quelle|ki|combien|komie|komye|konbien) (?:est (?:le )?|ca coute |sa koute )?(?:prix|pri|price|cout|kout|koute|coute|rs|roupies?)|combien (?:pour|le|la)|(?:ki|ki ete) (?:so |le )?(?:prix|pri)|(?:komie|komye|kobien|konbien|combien) (?:sa|li|pou))\b|^(?:(?:hi|hello|bonjour|salut)\s+)?(?:price|prix|pri|cost|combien|komie|komye|kobien|konbien)(?:\s+(?:svp|stp|pls|plz|please|info|rs))*$/
const TRAILING_PRICE_QUESTION = /\b(?:price|prix|pri|cost)\s*\?\s*$/
const EXPLICIT_PURCHASE = /\b(?:(?:i|we)(?: (?:want to|would like to|will)|'ll|'d like to) (?:order|buy|book|reserve|(?:take|have) (?:one|two|it|this|them|that|\d+))\b|(?:i|we) (?:want|would like) (?:one|two|it|this|them|that one|\d+)\b|please (?:place|confirm|book) (?:my|the|this|an) order\b|(?:can|could|may) (?:i|we) (?:order|buy|book|reserve)\b|(?:please )?(?:book|reserve) (?:one|two|\d+|it|this)\b|je (?:confirme (?:ma|la) commande|(?:le |la |les )?prends|voudrais commander|veux commander|veux acheter)\b|(?:je souhaite|j'aimerais) commander\b|(?:oui|wi),? (?:une|1|enn|en) (?:commande|komann)\b|mo (?:pou pran|pe pran|pran|konfirme|le komann|anvi komann|le pran)\b)/
const WANT_NAMED_PRODUCT = /\b(?:(?:i|we) (?:want|would like|need)|je (?:veux|voudrais)|mo (?:le|anvi|oule))\b/
/** Soorlah (29 Nov): "Helo can I have this item pls" with the ad's screenshot is an order; "Yes, I'm still interested" after our quote is the yes. */
const WANT_THIS = /\b(?:can|could|may) (?:i|we) (?:have|get|take|order) (?:this|that|it|one|the|these)\b|\bje (?:peux|pourrais) (?:avoir|prendre) (?:ca|cela|celui|celle|un|une)\b|\bmo (?:kapav|capav) (?:gagne|pran) (?:sa|enn)\b/
const STILL_INTERESTED = /\b(?:i'?m |i am |still |je suis |toujours |mo )?(?:interested|interesse|interese)\b/
const NEED_QUANTITY = /\b(?:(?:i|we) need|(?:can|could|may) (?:i|we) (?:have|get|take)|(?:i|we) (?:want|would like|'?ll take)|mo bizin|il m'en faut|j'?en (?:veux|prends|voudrais)) (?:\d{1,2}|one|two|three|a |an |enn|un|une|deux|trois)\b/
const ORDER_INVITE = /\b(?:would you like to (?:order|proceed|go ahead|buy|book)|do you want to (?:order|buy|book)|shall (?:i|we) (?:confirm|book|place)|(?:souhaitez|voulez)[- ]vous (?:commander|confirmer la commande)|(?:ou|eski ou) (?:le|oule|anvi|pou) (?:komann|konfirme))\b[^?]*\?/i
export const isAddOnInvitation = (text: string) => /\b(?:would you like to|do you want to|shall (?:i|we)) (?:add|include)\b[^?]{1,100}\b(?:to|with) (?:your|the) (?:existing |current |open )?order[^?]*\?|\b(?:souhaitez|voulez)[- ]vous ajouter\b[^?]{1,100}\b(?:a|avec) (?:votre|la) commande[^?]*\?/.test(fold(text))
const CONDITIONAL_OR_DECLINED = /\b(?:if|maybe|not yet|don'?t|do not|not now|just (?:asking|checking)|only (?:asking|checking)|si|peut[- ]etre|pas encore|pas maintenant|mo pa|pa ankor|zis pe)\b/
const enquiryWords = (text: string) => fold(text).replace(/[^a-z0-9'\s]/g, ' ').replace(/\s+/g, ' ').trim()
const PRODUCT_INFORMATION = /\b(?:to (?:know|learn|find out|see)|(?:more|some|the|a|any|my) (?:information|info|details?|photos?|pictures?|videos?|measurements?|dimensions?|specifications?|receipt|invoice|warranty) (?:on|about|of|for)|(?:voir|savoir) (?:le|la|les|si|plus)|(?:plus|des|d'autres) (?:infos?|details?|renseignements?) (?:sur|du|de)|kone (?:pri|prix|si))\b/
const TIME_NOT_ITEMS = /\b(?:\d{1,2}|one|two|three|enn|un|une|deux|trois) (?:more |extra |additional )?(?:days?|hours?|minutes?|weeks?|jours?|heures?|semaines?|zour|ler|semen)\b/
const ADD_REQUEST = /^(?:(?:hi|hello|bonjour|ok(?:ay)?|yes|oui|please|pls|svp|stp)\s+)*(?:add|include|ajoute[rz]?|rajoute[rz]?|azout\w*)\s+(?!(?:a |the |my |this |new |delivery )*(?:address|adress|adresse|locality|location|note|instruction|phone|number|contact|pin)\b)\w/
const QUOTE_PRICE = /\b(?:rs\.?|mur)\s*\d/i
/** The customer points at the order already booked: nothing new is being ordered. */
const EXISTING_ORDER = /\b(?:existing|same|current|already placed|my|the) order\b|\balready ordered\b|\bcommande (?:existante|en cours|deja passee|actuelle)\b|\bla meme commande\b|\bmem komann\b|\bkomann ki (?:deja|fini) fer\b/
const CLARIFY_ORDER_ASK = /\b(?:about your existing order|existing order, or|place a new one|commande deja en cours|nouvelle commande \?)/

export function currentPurchaseConsent(turns: readonly Turn[], namedProduct: (text: string) => string | null = () => null, adProductId: string | null = null, namesDeliveryDetail: (text: string) => boolean = () => false) {
  let quoted = false
  let subjectId = adProductId
  let consent = false
  let priceQuestion = false
  let invitation: string | null = null
  let productId = adProductId
  let previous: Turn | undefined
  // Cot (29 Nov): we sent "...Souhaitez-vous commander ?" and then "Where to
  // deliver?" as a second message; she answered "Ouii" then "La preneuse". Each
  // rule below looked only at the turn just before, so the yes met "Where to
  // deliver?" (no invitation) and the place met her own "Ouii" (not us), and
  // the AI asked her to order a third time. Our consecutive messages are ONE
  // question, and her consecutive answers answer it: `ours` is our last burst,
  // read for every customer turn until we speak again.
  let ours: string[] = []
  let answersToOurs = 0
  for (const turn of turns) {
    if (turn.from === 'business') {
      ours = previous?.from === 'business' ? [...ours, turn.text] : [turn.text]
      answersToOurs = 0
      const named = namedProduct(turn.text)
      subjectId = named ?? subjectId
      if (QUOTE_PRICE.test(turn.text) && subjectId) {
        quoted = true
        if (named && productId && named !== productId) {
          consent = false
          invitation = null
        }
      }
    } else {
      answersToOurs++
      // Up to three short answers in a row still answer our last question.
      const ourText = ours.length && answersToOurs <= 3 ? fold(ours.join('\n')) : ''
      const ourLine = (test: (line: string) => boolean) => ours.find((line) => test(fold(line))) ?? ours[ours.length - 1]
      const text = enquiryWords(turn.text)
      const named = namedProduct(turn.text)
      if (named) {
        if (productId && named !== productId) {
          consent = false
          invitation = null
        }
        subjectId = named
      }
      if (PRICE_ENQUIRY.test(text) || TRAILING_PRICE_QUESTION.test(fold(turn.text))) {
        consent = false
        priceQuestion = true
        invitation = null
      } else if ((EXISTING_ORDER.test(text) || (ourText && CLARIFY_ORDER_ASK.test(ourText)))
        && !/\b(?:new|another|second|autre|nouvelle|encore|one more|1 more|add|include|ajout\w*|azout\w*|too|also|aussi|as well)\b/.test(text)) {
        // Asmita (25 Nov): after the booking, "I would like to order two guns / 2 for
        // 775" restated the order; asked "existing or new?", she answered "Existing
        // order" and was asked the same question again. She is talking about the
        // order she has, so nothing here is consent for a new one.
        consent = false
        priceQuestion = false
        invitation = null
      } else if (CONDITIONAL_OR_DECLINED.test(text) || CANCEL.test(text) || DISPUTE.test(text)) {
        consent = false
        priceQuestion = false
        invitation = null
      } else if (!PRODUCT_INFORMATION.test(text) && !TIME_NOT_ITEMS.test(text) && (EXPLICIT_PURCHASE.test(text) || NEED_QUANTITY.test(text) || (named && WANT_NAMED_PRODUCT.test(text))
        || (WANT_THIS.test(text) && !turn.text.includes('?')) || (quoted && STILL_INTERESTED.test(text) && !turn.text.includes('?'))
        || turn.text.split(/[,;.!?\n]+/).some((part) => ADD_REQUEST.test(enquiryWords(part))))) {
        consent = true
        priceQuestion = false
        invitation = null
        productId = subjectId
      } else if (ourText && (ORDER_INVITE.test(ourText) || ours.some(isAddOnInvitation)) && isYes(text, turn.text)
        && !/^(?:please|pls|plz|svp|stp)$/.test(text)) {
        consent = true
        priceQuestion = false
        invitation = ourLine((line) => ORDER_INVITE.test(line)) ?? null
        productId = namedProduct(invitation ?? '') ?? subjectId
      } else if (ourText && quoted && subjectId && !turn.text.includes('?')
        && ((ASKED_FOR_DETAILS.test(ourText) && (namesDeliveryDetail(turn.text) || /(?<!\d)(?:5|4\d|2\d)\d{6}(?!\d)/.test(turn.text.replace(/[\s.-]/g, ''))))
          || ((ORDER_INVITE.test(ourText) || QUOTE_PRICE.test(ours.join('\n'))) && COUNT_ANSWER.test(text)))) {
        // Joanna (24 Nov): our quote asked "Où souhaitez-vous la livraison ?" and she
        // answered "À curepipe forest side"; the next draft asked her AGAIN whether she
        // wanted to order. Answering our delivery question with the place or number IS
        // the order, the same as the agents book it.
        consent = true
        priceQuestion = false
        invitation = ourLine((line) => ASKED_FOR_DETAILS.test(line) || ORDER_INVITE.test(line)) ?? null
        productId = subjectId
      } else if (quoted && ourText && QUOTE_PRICE.test(ours.join('\n')) && !turn.text.includes('?')) {
        // The price was asked, we quoted, and the customer went on with something
        // else ("Riviere du Rempart", "Two"): the price question is answered. Whether
        // that follow-up is an order is decided above; it is no longer an enquiry.
        priceQuestion = false
      }
    }
    previous = turn
  }
  return { consent, priceQuestion, invitation, productId: consent ? productId : null, quoted }
}

/**
 * Has the customer asked for the product since our last order confirmation on
 * this thread? Reads the "Business:" / "Customer:" transcript the route builds.
 */
export function purchaseIntent(transcript: string, options: { localities?: readonly string[] } = {}): boolean {
  return purchaseIntentReason(transcript, options) !== null
}

/** Which reading made it an order (for the calibration probe), or null. */
export function purchaseIntentReason(transcript: string, options: { localities?: readonly string[] } = {}): string | null {
  const turns = turnsOf(transcript)
  let since = 0
  turns.forEach((turn, i) => {
    if (turn.from === 'business' && TEMPLATE_START.test(fold(turn.text))) since = i + 1
  })
  const customer = turns.slice(since).filter((t) => t.from === 'customer')
  if (!customer.length) return null
  const said = fold(customer.map((t) => t.text).join('\n')).replace(/\bbuy ?(1|one) ?get ?(1|one)( free)?\b/g, 'b1g1')
  const want = WANT.findIndex((re) => re.test(said))
  if (want >= 0) return `want:${want}`
  if (QTY.test(said)) return 'quantity'
  // "Paid cash" is about an order they already have, not one they are placing
  if (PAYMENT.test(said) && !/\b(paid|already pay|deja paye|finn peye|have paid|has been paid)\b/.test(said)) return 'payment'
  if (DELIVERY_ASK.test(said)) return 'delivery'
  // "Good afternoon" is a greeting; "will contact you next week" is a promise to come back
  const dated = said.replace(/\bgood (morning|afternoon|evening|night)\b/g, ' ')
  const comesBack = /\b(will|'ll|gonna|going to|pou|va|vais)\b[^.?!]{0,20}\b(contact|come back|get back|revert|inform|let (you|u) know|message|text|whatsapp|revenir|rapel\w*|kontakte|retourn\w*)\b/.test(said)
  if (DAY.test(dated) && !TIMING.test(said) && !WAITING.test(said) && !GIVE_LATER.test(said) && !comesBack) return 'day'
  const place = namesPlace(customer.map((t) => t.text), options.localities ?? [])
  if (place) return `place:${place}`

  let last = turns.length - 1
  while (last >= 0 && turns[last].from === 'customer') last--
  if (last < 0 || !ASKED_TO_ORDER.test(fold(turns[last].text))) return null
  const answer = fold(turns.slice(last + 1).map((t) => t.text).join(' ')).replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (isYes(answer)) return 'yes'
  return answer.split(' ').length <= 4 && new RegExp(`\\b(${COLOUR}|${COUNT})\\b`).test(answer) ? 'answer' : null
}

/** What the model is told when a hold applies. */
export function holdInstruction(hold: ConfirmationHold): string {
  switch (hold) {
    case 'no_intent':
      return 'AN ENQUIRY, NOT CONSENT TO ORDER. An earlier order, ad click, or stored contact details are not a yes. Answer what they wrote; for a known product state its exact name and current price and ask whether they want to order it. If the product is unclear, ask what product they mean. Do not ask for delivery details, promise a booking, send the ORDER CONFIRMATION TEMPLATE, or change an order.'
    case 'question':
      return 'A QUESTION, NOT AN ORDER. Answer it directly (fee, availability, warranty, how it works) in one or two lines, in the language the customer wrote in. Do NOT send the ORDER CONFIRMATION TEMPLATE and do not add or change any order field. You may end with ONE short line that moves them towards ordering, if natural.'
    case 'delivery_status':
      return 'ABOUT A DELIVERY THEY ARE ALREADY WAITING FOR. Reassure them, in the language the customer wrote in: the rider will call before delivery. Never confirm an hour or time window. Timing depends on the route. Do NOT send the ORDER CONFIRMATION TEMPLATE and do not create or change an order.'
    case 'cancel':
      return 'A CANCELLATION. Acknowledge it politely in one line, in the language the customer wrote in; ask nothing else and confirm nothing.'
    case 'change':
      return 'A CHANGE REQUEST THAT IS NOT FULLY CLEAR. Ask ONE short question, in the language the customer wrote in, to pin down exactly what they want changed (which item, how many, which colour or shape). Change nothing, add nothing and confirm nothing.'
    case 'later':
      return 'A PROMISE TO SEND THE ADDRESS OR NUMBER LATER. Acknowledge, in the language the customer wrote in, and say you will confirm the order once you have it. Do NOT send the ORDER CONFIRMATION TEMPLATE.'
    case 'dispute':
      return 'A PRICE OBJECTION. State the price and offer from the PRODUCT LIST plainly (unit price, bundle price, free delivery), in the language the customer wrote in; never invent a discount. Do NOT send the ORDER CONFIRMATION TEMPLATE.'
    case 'thanks':
      return 'A THANK-YOU / CLOSING LINE. Reply with one warm line in the language the customer wrote in and nothing else - no template, no question.'
  }
}

/** Short label for logs and the agent-facing notice. */
export function describeHold(hold: ConfirmationHold): string {
  return {
    question: 'a question',
    delivery_status: 'about a delivery they are waiting for',
    cancel: 'a cancellation',
    change: 'an unclear change request',
    later: 'a promise to send the address or number later',
    dispute: 'a price objection',
    thanks: 'a thank-you',
    no_intent: 'an enquiry, not an agreement to order the current item',
  }[hold]
}

const TEMPLATE_START = /order confirmation|order has been confirmed|confirmation de commande|commande est confirmee|exchange confirmation/i
/** Is this business turn one of the team's order / exchange confirmations? */
export const isOrderConfirmation = (text: string): boolean => {
  const value = fold(text)
  return TEMPLATE_START.test(value) || /(?:^|[.!\n]\s*|^(?:thanks|thank you|merci)[,!]\s*)(?:your order(?: for [^.!?]{1,90})? (?:is|was|has been) (?:now )?(?:confirmed|booked|placed)|(?:we(?:'ve| have) )?(?:confirmed|booked|placed) your order|votre commande (?:est|a ete) (?:bien )?(?:confirmee|enregistree|validee))(?=[.!]|$)/.test(value)
}
const TEMPLATE_END = /thank you for (ordering|your patience)|merci (d'avoir|pour votre) command/i
const PRICE_LINE = /^\d{1,3}\s*(?:x|×)\s+.+-\s*rs\.?\s?[\d,.]+/i

/**
 * The reply with the team's confirmation block and its "1 x Product - Rs 475"
 * line removed. What is left is the model's own words, if it wrote any.
 */
export function withoutConfirmation(reply: string): string {
  const kept: string[] = []
  let inTemplate = false
  for (const line of reply.split('\n')) {
    const t = line.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    if (TEMPLATE_START.test(t)) { inTemplate = true; continue }
    if (inTemplate) { if (TEMPLATE_END.test(t)) inTemplate = false; continue }
    if (PRICE_LINE.test(t)) continue
    kept.push(line)
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

export type MissingFact = 'product' | 'phone' | 'locality'

const FRENCH = /\b(svp|stp|bonjour|bonsoir|salut|merci|mersi|je|vous|votre|livraison|livrer|adresse|combien|prix|oui|wi|numero|commande|mo|mwa|ou|ena|pena|pou|kot|bizin|bizen|oule|dan|dans|apres|midi|matin|soir|aujourd'?hui|demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|besoin|paires?|noir|blanc|couleur|un|une|pour|avec|chez)\b/i

/**
 * Whether the team's line goes out in French (Kreol customers are answered in
 * French too). The thread's detected language decides when it is known; the
 * French-word test on the text is the fallback. Geraldine (12 Oct) wrote
 * "6868850 Floreal" - no language in that line - and the model's own French
 * "Merci beaucoup !" was followed by "Contact number please".
 */
export function prefersFrench(customerText: string | null | undefined, language?: CustomerLanguage | null): boolean {
  return language ? language !== 'English' : FRENCH.test(customerText ?? '')
}

/**
 * The one line after a confirmation booked on a fixed line: the rider prefers
 * a mobile, so it is invited once and never made a condition of the order.
 * asksForPhoneNumber() knows both wordings and does not read them as a request.
 */
export const MOBILE_ALSO_LINES = {
  en: 'If you also have a mobile number, send it to us for the rider.',
  fr: 'Si vous avez aussi un numéro de portable, envoyez-le nous pour le livreur.',
} as const

export const mobileAlsoLine = (fr: boolean): string => (fr ? MOBILE_ALSO_LINES.fr : MOBILE_ALSO_LINES.en)

/**
 * The one question the team asks for what is still missing, in the customer's
 * language. The wording is the team's own, measured in inbox_reply_audits
 * ("Contact number please, so we can confirm your free home delivery",
 * "Where do you want your products to be delivered at?").
 */
export function missingFactsQuestion(missing: MissingFact[], customerText: string | null | undefined, language?: CustomerLanguage | null): string {
  const fr = prefersFrench(customerText, language)
  const needPhone = missing.includes('phone')
  const needPlace = missing.includes('locality')
  if (missing.includes('product') && !needPhone && !needPlace) {
    return fr ? 'Quel produit souhaitez-vous commander svp ?' : 'Which product would you like to order?'
  }
  if (needPhone && needPlace) {
    return fr
      ? 'Votre numéro de contact et votre localité svp, pour confirmer votre livraison gratuite à domicile.'
      : 'Contact number and delivery locality please, so we can confirm your free home delivery.'
  }
  if (needPhone) {
    return fr ? 'Votre numéro de contact svp, pour confirmer votre livraison gratuite à domicile.' : 'Contact number please, so we can confirm your free home delivery.'
  }
  if (needPlace) {
    return fr ? 'Dans quelle localité souhaitez-vous être livré(e) svp ?' : 'Where do you want your products to be delivered at?'
  }
  return ''
}

/**
 * The pitch that replaces a confirmation the model wrote for a returning
 * customer who has not asked to order yet (hold 'no_intent'): price, free
 * delivery, and the one question that makes their next word the order.
 */
export function orderInvitation(productName: string, amount: number, setSize: number, customerText: string | null | undefined, language?: CustomerLanguage | null, b1g1 = false): string {
  const fr = prefersFrench(customerText, language)
  const price = `Rs ${amount.toLocaleString('en-GB')}`
  const set = setSize > 1 ? (fr ? ` (lot de ${setSize})` : ` (Set of ${setSize})`) : ''
  // The offer is part of the price the customer is told: the team's own quote reads
  // "Oil Splash Guard Rs 475 (Buy 1 Get 1 Free)". A bare "Rs 475" hid the free unit (25-26 Nov).
  const offer = b1g1 ? (fr ? ' (1 acheté = 1 offert)' : ' (Buy 1 Get 1 Free)') : ''
  return fr
    ? `${productName}${set} est à ${price}${offer}, livraison gratuite à domicile. Souhaitez-vous commander ?`
    : `${productName}${set} is ${price}${offer}, including free home delivery. Would you like to order one?`
}


/** Only an isolated timing question qualifies. Do not discard an address,
 * rider issue, reschedule, missed call or cancellation in the same turn. */
export function deliveryTimeAnswer(text: string, french: boolean) {
  const question = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
    .replace(/\s+/g, ' ').replace(/^(?:hello|hi|bonjour|bonzur)[,!. ]+/, '')
    .replace(/[?.!]+$/, '').trim().replace(/[, ]+(?:please|pls|svp)$/, '')
  if (!/^(?:what time(?: (?:is (?:the |my )?delivery|will (?:you|the rider|the driver) (?:come|arrive|deliver)|is (?:the rider|the driver) coming|for delivery|delivery))?|(?:a )?quelle heure(?: (?:la livraison|vous passez|sera la livraison))?|ki ler(?: livraison)?)$/.test(question)) return null
  return french
    ? 'Nous ne pouvons pas confirmer une heure précise. Le livreur vous appellera avant la livraison.'
    : 'We can’t confirm an exact time. The rider will call you before delivery.'
}
