import { areaQuestion } from '@/lib/inbox/address-review'
import { customerLanguage, type CustomerLanguage } from '@/lib/inbox/customer-language'
import { AMBIGUOUS_LOCALITIES } from '@/lib/inbox/locality-match'
import { normalise } from '@/lib/inbox/name-match'
import { isAdClickGreeting } from '@/lib/inbox/thread-subject'

type Input = {
  reason: string
  texts: string[]
  prior: string | null
  product: string | null
  attachment: boolean
}

const productQuestion = {
  English: 'Which product are you asking about?',
  French: 'Quel produit vous intéresse ?',
  'Mauritian Kreol': 'Ki prodwi ki interes ou ?',
}
const topicQuestion = {
  English: 'Are you asking about a product or about working as a delivery rider?',
  French: 'Votre question concerne un produit ou un emploi de livreur ?',
  'Mauritian Kreol': 'Ou pe demann lor enn prodwi ouswa lor travay kouma livreur ?',
}
const interestQuestion = {
  English: 'What would you like to know about this product?',
  French: 'Que souhaitez-vous savoir sur ce produit ?',
  'Mauritian Kreol': 'Ki ou ti pou kontan kone lor sa prodwi-la ?',
}
const itemInText = {
  English: 'Could you type the name of the product you mean?',
  French: 'Pourriez-vous écrire le nom du produit qui vous intéresse ?',
  'Mauritian Kreol': 'Eski ou kapav ekrir nom prodwi ki interes ou ?',
}
const textQuestion = {
  English: 'Could you type the product name or your question?',
  French: 'Pourriez-vous écrire le nom du produit ou votre question ?',
  'Mauritian Kreol': 'Eski ou kapav ekrir nom prodwi-la ouswa ou kestion ?',
}

// Match the whole burst, including any message before a short follow-up.
// Check the original alphabet before folding. An emoji, number, link or
// unsupported script must never disappear and leave an eligible fragment.
function request(texts: string[], media: boolean) {
  if (!texts.length || texts.length > 4 || texts.some(t => typeof t !== 'string' || t.length > 160)) return null
  const words = texts.map(t => t.normalize('NFC'))
  if (words.some(t => /[^a-zàâäçéèêëîïôöùûüÿ '’.,?!\u00a0\u202f-]/i.test(t) || (t !== '' && !normalise(t)))) return null
  if (words.filter(t => t === '').length > (media ? 1 : 0)) return null
  const line = normalise(words.join(' '))
  if (!line) return ''
  return line.replace(/^(?:hello|hi|good morning|good afternoon|bonjour|salut|bonsoir|bonzur|bonzour) /, '')
    .replace(/^(?:please|pls|plz|svp) /, '')
    .replace(/ (?:please|pls|plz|svp|stp|s il vous plait|merci|thanks|thank you|mersi)$/, '')
}

function information(line: string) {
  return isAdClickGreeting(line) ||
    /^(?:can i (?:get|have) )?more (?:info|information|details)(?: (?:on|about) (?:this|this product|the offer))?$/.test(line) ||
    /^i (?:am|m) interested in this(?: one| product)?$/.test(line) ||
    /^(?:plus d infos?(?: sur ce produit)?|puis je en savoir plus a ce sujet|(?:est ce que je peux|puis je) avoir plus d informations? a ce sujet)$/.test(line) ||
    /^(?:mo interese ar sa prodwi|mo kapav gagn plis (?:linformasion|info) lor sa)$/.test(line)
}

function price(line: string) {
  return /^(?:price|what price|what s the price|what is the price)(?: (?:of|for) (?:it|this|that|this one|this product))?$/.test(line) ||
    /^how much(?: (?:is |for )?(?:it|this|that|this one|this product))?$/.test(line) ||
    /^(?:prix|quel (?:est le )?prix|combien|c est combien|quel est le prix de ce produit|combien ca coute)$/.test(line) ||
    /^(?:ki (?:so )?prix?(?: sa)?|(?:sa (?:fer |kout )?)?(?:komien?|konbien))$/.test(line)
}

// Intent only. The caller still has to verify one linked ad, its exact
// catalogue item and the offer total before it can answer this question.
export function directPriceRequest(texts: string[]): boolean {
  const line = request(texts, false)
  return line !== null && (price(line) || line === 'can you check the price of a product')
}

// Only the first text of an independently verified product ad. Do not
// treat greetings, availability, orders or the same text on a job ad as
// a quote request in the general conversation or on a later turn.
export function openingAdQuestion(texts: string[]): boolean {
  if (texts.length !== 1) return false
  const line = request(texts, false)
  return line !== null && (
    /^(?:can i (?:get|have) )?more (?:info|information|details) (?:on|about) (?:this|this product)(?: and (?:the )?price)?$/.test(line) ||
    /^(?:what (?:is|s) the offer|can (?:i get|you (?:give|tell) me) the price(?: of this product)?|price and (?:info|details))$/.test(line)
  )
}

function productEnquiry(line: string) {
  return price(line) ||
    /^(?:(?:is )?(?:it |this |this product )?(?:still )?available|in stock|what s the offer|what is the offer)$/.test(line) ||
    /^(?:(?:c est |encore )?disponible|quelle est l offre|(?:zot |ou )?ena (?:sa|ankor))$/.test(line)
}

function language(line: string, texts: string[], prior: string | null): CustomerLanguage {
  if (/\b(?:mo|zot|ki|sa|ena|komie|komien|konbien|eski|livrezon)\b/.test(line)) return 'Mauritian Kreol'
  if (/\b(?:prix|combien|disponible|livraison|livrez|produit|vous|puis je|j aimerais|je suis|offre|plus d info|plus d infos|je peux)\b/.test(line)) return 'French'
  if (/\b(?:price|available|info|details|offer|stock)\b/.test(line)) return 'English'
  return customerLanguage(texts) ?? customerLanguage([prior ?? '']) ?? 'English'
}

// A verified label alone cannot tell us whether the last message was a
// quote, a support reply, a request for an address or a booking. Accept
// only a short, complete quote or availability statement for that item.
export function discussed(product: string | null, prior: string | null) {
  if (!product || !prior || prior.length > 300 ||
      /[^a-z0-9àâäçéèêëîïôöùûüÿ '’.,!:–—\u00a0\u202f\r\n-]/i.test(prior.normalize('NFC'))) return false
  const name = normalise(product)
  if (!name || !/[a-z]/.test(name)) return false
  const line = normalise(prior).replace(/^(?:hi|hello|bonjour|bonzour) /, '').replace(/^(?:the|le|la) /, '')
  if (!line.startsWith(name + ' ')) return false
  return /^(?:(?:(?:is|costs|is available for|est a|est|kout|fer) )?(?:rs|mur) ?[1-9]\d{0,4}|is available|available|est disponible|disponible)(?: (?:free delivery|delivery free|livraison gratuite|livrezon gratis))?$/.test(line.slice(name.length + 1))
}

// The caller verifies the source, private thread, order history and
// one-time claim. "attachment" means a verified current photo or voice
// note, never a missing turn, pin, file, edit or unsupported message.
export function heldClarification({ reason, texts, prior, product, attachment }: Input): { kind: string; text: string } | null {
  if (attachment !== (reason === 'attachment_unread')) return null
  if (product !== null && (typeof product !== 'string' || !/[a-z]/i.test(product))) return null
  const line = request(texts, attachment)
  if (line === null) return null
  const lang = language(line, texts, prior)
  switch (reason) {
    case 'no_draft':
    case 'reply_rejected':
    case 'sales_offer_unverified':
    case 'product_unmatched':
      // A known product with unverified price or availability needs the
      // team. Quantity requests have their own, separately approved path.
      if (prior !== null) return null
      if (product !== null) {
        if (reason === 'product_unmatched') return null
        if (!information(line) && !/^(?:i (?:m|am) interested|je suis interessee?|mo interese)$/.test(line)) return null
        return { kind: 'interest', text: interestQuestion[lang] }
      }
      if (information(line)) {
        // Ad greetings occur on both the shop and hiring campaigns.
        if (!/\b(?:product|produit|prodwi)\b/.test(line)) return { kind: 'topic', text: topicQuestion[lang] }
      } else if (!productEnquiry(line)) return null
      return { kind: 'product', text: productQuestion[lang] }
    case 'locality_unmatched': {
      if (!discussed(product, prior)) return null
      const options = Object.hasOwn(AMBIGUOUS_LOCALITIES, line) ? AMBIGUOUS_LOCALITIES[line].options : []
      if (!options.length && !/^(?:do you deliver(?: to my area)?|is delivery available(?: in my area)?|where do you deliver|vous livrez|livrez vous|livraison possible|eski (?:ou|zot) (?:livre|fer livrezon)|zot fer livrezon)$/.test(line)) return null
      return { kind: 'locality', text: areaQuestion(options, lang) }
    }
    case 'attachment_unread':
      if (line && !information(line) && !productEnquiry(line)) return null
      // Without a caption, a first turn requires a verified product ad.
      // This identifies the conversation, never the contents of the file.
      if (prior === null ? !line && !product : !discussed(product, prior)) return null
      if (!product && information(line)) return { kind: 'attachment', text: textQuestion[lang] }
      return { kind: 'attachment', text: line ? itemInText[lang] : textQuestion[lang] }
    default:
      return null
  }
}
