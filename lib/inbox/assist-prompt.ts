import { LOCALITY_SHORTHAND_HINT } from '@/lib/inbox/locality-match'
import { holdInstruction, MOBILE_ALSO_LINES, type ConfirmationHold } from '@/lib/inbox/confirmation-gate'
import { offerLabel, priceFor, setSize, type QuickOrderProduct } from '@/lib/orders/quick-order'
import { PRODUCT_EXCEPTION_RULE, readColourExceptions } from './product-colour-policy'

/**
 * A catalogue row as the prompt sees it. `aliases` = every other name the item
 * goes by (used to recognise it); `shownAliases` = the customer-facing subset
 * worth printing - supplier listing names from PO imports are left out.
 */
export type PromptCatalogueProduct = QuickOrderProduct & { aliases?: string[]; shownAliases?: string[] }

export type AssistPromptInput = {
  pageName?: string
  productHint?: string | null
  /** Product named by a reel/post the customer shared in their latest message. */
  sharedProductName?: string | null
  adName?: string | null
  /** When the latest ad was clicked (ISO). */
  adClickedAt?: string | null
  /** The customer's latest line is Meta's prefilled ad greeting: a new click, right now. */
  freshAdClick?: boolean
  /**
   * Products OUR replies pitched after the customer's ad tap that are not the
   * ad's product - our own mistake, which the model must not keep following.
   */
  wrongPitch?: string[]
  /** Earlier ads this customer clicked (newest first, the latest excluded), with what each one sold them. */
  adHistory?: { adName: string | null; product: string | null; clickedAt: string; ordered?: boolean }[]
  /** Public post the clicked ad boosts - the video/photos the customer saw. */
  adPost?: { permalinkUrl: string; message: string | null; mediaType: string | null } | null
  /** An order was already confirmed on this thread (or the customer holds the ad's product): the ad is history, not the subject. */
  adConverted?: boolean
  /** The ONE catalogue product our own replies named since the last confirmation - what the current messages are about. */
  pitchedProduct?: string | null
  catalogue: PromptCatalogueProduct[]
  /** Code-level reading of the latest customer run: this turn is a question / complaint / change, not an order. */
  hold?: ConfirmationHold | null
  businessContext: string
  deliveryFacts: string
  nextDelivery: string
  knownName: string
  knownPhone: string | null
  /**
   * 'whatsapp' when the number is the sender's own WhatsApp line rather than
   * something they typed; 'record' when it is the number on their previous
   * orders, found from the profile name (lib/inbox/customer-on-file).
   */
  knownPhoneSource?: KnownPhoneSource
  /** With a 'record' phone: the locality on their last order, so "where should we deliver?" is not asked again. */
  knownLocality?: string | null
  /**
   * A locality the customer typed in THIS conversation, found by the code's
   * address pass (exact names only). "Amaury" on its own line is a village to
   * the panel and a surname to the model (Supramarien, 11 Oct) - the draft
   * asked where to deliver while the order was already routed.
   */
  namedLocality?: string | null
  /** The language of the customer's latest messages, detected by the code (lib/inbox/customer-language). */
  customerLanguage?: string | null
  /** Orders already confirmed and still to be delivered on this number. */
  openOrders?: Array<{ products: string | null; qty: number | null; amount: number; deliveryDate: string | null; locality: string | null }>
  /**
   * Orders on this number whose delivery day has passed. Delivery status still lives
   * in the old Excel system, so a "pending" row dated last week means DELIVERED here:
   * the customer has the item, and "it's not working" refers to it.
   */
  pastOrders?: Array<{ id?: string | null; products: string | null; qty: number | null; amount: number; deliveryDate: string | null; locality: string | null }>
  /** Code-level detection that the latest customer message is a fault/exchange/return, not a purchase. */
  afterSales?: boolean
}

/**
 * The choice a product offers INSIDE the sale - today colours (Cozy Stool, Sun
 * Protection Sleeve, Mini Speaker...), read from product_variants. A colour is
 * never one of the three facts that place an order (product, phone, locality):
 * the owner's rule (7 Oct, Poonam's sleeve thread) is confirm first, then record
 * the colour in notes - which is what agents already typed by hand ("Prefer
 * colours: others colors than black"). So the option is NAMED to the customer
 * and ASKED in one line after the confirmation, never used to hold the order.
 */
export type ProductOption = { label: string; values: string[] }

export function productOptions(product: Pick<QuickOrderProduct, 'variants'> | null | undefined): ProductOption | null {
  const variants = product?.variants ?? []
  if (!variants.length) return null
  const attribute = (variants[0].attribute_name || '').trim()
  const values = [...new Set(variants.map((v) => (v.attribute_value || '').trim()).filter(Boolean))]
  if (!values.length) return null
  const label = /^colou?r$/i.test(attribute) ? 'colour' : attribute ? attribute.toLowerCase() : 'option'
  return { label, values }
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** "Which colours would you like for your set of 3? We have Black, White or Grey." */
export function optionQuestion(option: ProductOption, setSize = 0): string {
  const list = option.values.length > 1
    ? `${option.values.slice(0, -1).join(', ')} or ${option.values[option.values.length - 1]}`
    : option.values[0]
  return setSize > 1
    ? `Which ${option.label}s would you like for your set of ${setSize}? We have ${list}.`
    : `Which ${option.label} would you like? We have ${list}.`
}

/** The text already deals with the option - asks for it or names a value - so the question is not repeated. */
export function mentionsOption(text: string | null | undefined, option: ProductOption | null | undefined): boolean {
  if (!text || !option) return false
  const t = text.toLowerCase()
  if (option.values.some((v) => new RegExp(`\\b${escapeRegExp(v.toLowerCase())}\\b`).test(t))) return true
  const label = option.label === 'colour' ? /\b(colou?rs?|couleurs?|koul[eè]r)\b/ : new RegExp(`\\b${escapeRegExp(option.label)}s?\\b`)
  return label.test(t)
}

/** "Wednesday 16 September 2026" - the form the team types into the template. */
export function confirmationDayLabel(ymdDate: string): string {
  const [y, m, d] = ymdDate.split('-').map(Number)
  if (!y || !m || !d) return ymdDate
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).replace(',', '')
}

/**
 * The order was saved for a later day than the draft promised (25 Nov: draft written at 19:36 said Thursday 26,
 * sent at 20:11 after the 20:11 cut-off, order booked Friday 27). The customer is told the day the order really has.
 */
export function moveConfirmedDay(text: string, from: string, to: string): string {
  const old = confirmationDayLabel(from)
  return old !== from && text.includes(old) ? text.split(old).join(confirmationDayLabel(to)) : text
}

/**
 * The team's standard confirmation, sent 130+ times in stored history. The AI
 * fills the day and keeps everything else verbatim.
 */
export function orderConfirmationTemplate(deliveryDay: string): string {
  return [
    '🎉 Order Confirmation 🎉',
    'Your order has been confirmed!',
    '',
    '📦 Delivery Date:',
    `✔️ Delivery is scheduled on ${deliveryDay}`,
    '',
    '💳 Payment Options:',
    '-On Delivery: Cash / MCB Juice',
    '-Before Delivery: MCB Juice / Bank Transfer',
    '',
    '📌 Delivery Free',
    '',
    '⏰ Delivery Time:',
    'The rider will call you before delivery.',
    'We can’t confirm an exact time as it depends on the rider’s route.',
    '',
    'Thank you for ordering with us!',
  ].join('\n')
}

/**
 * True when a message the agent is about to send is an order confirmation -
 * the template above, or an agent's own wording carrying the same signals
 * (confirm + delivery + a price). Used to record the order before the
 * confirmation leaves, never to block ordinary replies.
 */
export function isOrderConfirmationMessage(text: string | null | undefined): boolean {
  if (!text) return false
  // The team's template tells the customer the order IS confirmed, whatever
  // else the message says - the order is recorded (or, without a phone, the
  // send is held) rather than letting "confirmed!" leave with nothing behind it.
  if (containsConfirmationTemplate(text)) return true
  // "Rs 475... delivered Wednesday. Contact number please to confirm your
  // order?" quotes a price and a day but is a REQUEST for the phone - no
  // order exists yet, so sending it must not create one.
  if (asksForPhoneNumber(text)) return false
  // "I will add 1 pair to your order. Your new total is Rs 950" promises a
  // second row as firmly as the template promises the first.
  if (statesOrderAddition(text)) return true
  const t = text.toLowerCase()
  return /\bconfirm(?:ed|ée?)?\b/.test(t) && /\b(deliver|delivery|livraison|livr[ée]e?)\b/.test(t) && /\brs\.?\s?\d/.test(t)
}

/** "added to your order", "I'll add one more pair to your order", "ajouté à votre commande" - an item, not a note or an address. */
const ADDS_TO_ORDER = /(?<!\S)(?:add(?:ed|ing|s)?|rajout\S*|ajout\S*|put(?:ting)?)(?![a-z])(?![^.!?\n]{0,60}(?<!\S)(?:note|notes|instruction|instructions|address|adress|locality|remark|remarks)(?!\S))[^.!?\n]{0,90}?(?<!\S)(?:to|onto|on|into|with|dans|[àa]|sur|avek|ar)\s+(?:your|ur|the|this|that|votre|vot|ou|la|sa|so)\s+(?:(?:open|existing|current|pending|same|previous|first|airfryer|other)\s+){0,2}(?:order|commande|komann|delivery|livraison)(?!\S*\s+(?:note|notes|instruction))\b/i
/** An addition the customer is still being ASKED about is an offer, not a booking. */
const OFFERS_ADDITION = /\b(?:would you like|do you want|want to|like to|wish to|shall (?:i|we)|should (?:i|we)|can (?:i|we)|could (?:i|we)|may (?:i|we)|if you (?:want|wish|like|prefer)|voulez|souhaitez|d[ée]sirez|si vous|eski|ou anvi|ou le)\b/i
/** "1 x Silicone Cleaning Gloves" - a quantity line, so a priceless addition still counts. */
const QUANTITY_LINE = /\b\d{1,3}\s*(?:x|×)\s+[a-z]/i

/**
 * A reply that ADDS an item to an order already placed - as a statement, with
 * money on it. Manisha Ramkissen, 13-14 Oct: "I will add 1 pair to your order.
 * Your new total is Rs 950" and "I'll add one more pair of Silicone Cleaning
 * Gloves to your order ... Rs 1425" both went out as plain answers; the gloves
 * were never booked and a human created them two days later. Our own addition
 * line ("1 x ... - Rs 475 added to your order. New total Rs 950") is the same
 * promise. An offer ("Would you like to add a pair to your order?") is not.
 */
/**
 * "Noted, 1 x Citrus Juicer, Rs 999. It will come together with your Ice Cube Mold on Wednesday" (Meh Sanah,
 * 1 Nov) and "1 x Clean Wax, Rs 475. Both will come together with your order on Tuesday" (RajNeesha, 1 Nov):
 * the same promise as "added to your order", phrased as riding with the existing delivery. Both went out as
 * plain answers and neither item was booked.
 */
const RIDES_WITH_ORDER = /\b(?:come|comes|coming|will come|delivered|deliver|ride|rides|go|goes|sent|arrive|arrives|livr[ée]\S*|viendra|viendront|ensemble)\s+(?:together\s+|along\s+)?(?:with|alongside|avec|ek|ar)\s+(?:your|ur|the|votre|vot|ou|la|so)\s+/i

export function statesOrderAddition(text: string | null | undefined, options: { requireMoney?: boolean } = {}): boolean {
  if (!text) return false
  if (options.requireMoney !== false && !/\brs\.?\s?\d/i.test(text) && !QUANTITY_LINE.test(text)) return false
  const sentences = text.split(/(?<=[.!?])\s+|\n+/)
  if (sentences.some((s) => ADDS_TO_ORDER.test(s) && !s.includes('?') && !OFFERS_ADDITION.test(s))) return true
  // A quantity line somewhere ("1 x Citrus Juicer") plus a sentence promising it rides with the existing order.
  return QUANTITY_LINE.test(text) && sentences.some((s) => RIDES_WITH_ORDER.test(s) && !s.includes('?') && !OFFERS_ADDITION.test(s))
}

const NUMBER_WORD = '(?:number|num[eé]ro|nimero|contact|phone|mobile|tel|telephone|t[eé]l[eé]phone|portable|whatsapp)'
const REQUEST_WORD = '(?:send|share|give|provide|drop|leave|forward|need|needs|require|missing|waiting for|awaiting|envoy\\w*|donn\\w*|partag\\w*|communiqu\\w*|transmett\\w*|besoin|reste|manque|attend\\w*|kapav|avoy\\w*|bizin|please|svp|plz|pls|stp)'
/** "send YOUR contact number", "votre numéro", "ou nimero" - the customer's own line, never "the rider will contact you". */
const ASKS_BEFORE_NUMBER = new RegExp(`\\b${REQUEST_WORD}\\b[^.!?\\n]{0,40}?\\b(?:your|ur|votre|vot|ou|to|so|enn|a|the|un|le)\\s+(?:\\w+\\s+){0,2}?${NUMBER_WORD}\\b`)
/** "Contact number please to confirm your order." */
const ASKS_AFTER_NUMBER = new RegExp(`\\b${NUMBER_WORD}\\b[^.!?\\n]{0,30}?\\b(?:please|svp|plz|pls|stp|kapav)\\b`)

/**
 * A reply that asks the customer for a phone/contact number in any of the three
 * languages - as a question OR as an instruction. The question mark used to be
 * required: "Just send your contact number to confirm your order 😊" (Anoushka,
 * 11 Oct) and "Contact number please to confirm your order." read as
 * confirmations instead, and the send gate refused them for having no phone -
 * 29 drafts in 14 days. The team's template never names the customer's number,
 * so it is untouched by this.
 */
export function asksForPhoneNumber(text: string | null | undefined): boolean {
  if (!text) return false
  // The team's own "also a mobile, if you have one" line after a confirmation
  // booked on a fixed line is an invitation, not the request that holds an order.
  const own = Object.values(MOBILE_ALSO_LINES).reduce((acc, line) => acc.split(line).join(' '), text)
  const t = own.toLowerCase()
  const mentionsNumber = new RegExp(`\\b${NUMBER_WORD}\\b|\\bno\\.`).test(t)
  if (!mentionsNumber) return false
  const asksAsQuestion = /\?/.test(own) && /\b(confirm|share|send|give|provide|use|prefer|have|get|know|note|call|donner|envoyer|confirmer|utiliser|preferer|préférer|kapav|gagn|please|svp|plz|pls|stp)\b/.test(t)
  return asksAsQuestion || ASKS_BEFORE_NUMBER.test(t) || ASKS_AFTER_NUMBER.test(t)
}

/** The team's verbatim template (or a translation of its two header lines), not a loose "we confirm delivery" sentence. */
export function containsConfirmationTemplate(text: string): boolean {
  const t = text.toLowerCase()
  return t.includes('order confirmation') || t.includes('order has been confirmed') || t.includes('confirmation de commande') || t.includes('commande est confirmée')
}

export interface EnforcedReplyInput {
  reply: string
  productName: string
  qty: number
  amount: number
  /** YYYY-MM-DD of the delivery day to promise. */
  deliveryDate: string
  /** Open orders on this number; when present nothing is confirmed afresh. */
  openOrders: Array<{ products: string | null; amount: number; deliveryDate: string | null }>
  /**
   * The customer asked for something MORE (wantsAnotherItem). Only then does an
   * open order turn this reply into an addition with a new total; otherwise the
   * message is about the order they already have.
   */
  isAddition?: boolean
  /** The product's option (colour) the customer has NOT chosen yet: asked in one line after the confirmation. */
  askOption?: ProductOption | null
  /** Units in one set when the product is sold in sets, so the question asks for several colours. */
  setSize?: number
  /**
   * Facts taken from the customer's previous orders rather than this
   * conversation: the confirmation states them so a changed number or address
   * is corrected by the customer, not discovered by the rider.
   */
  onFile?: { phone: string; locality: string | null } | null
}

/** Where the known phone came from; 'landline' = a fixed line typed in this conversation, with no mobile anywhere. */
export type KnownPhoneSource = 'conversation' | 'whatsapp' | 'record' | 'landline'

/** "5820 7097", the way the team writes a number in a message. */
const spacedPhone = (phone: string) => `${phone.slice(0, 4)} ${phone.slice(4)}`

/**
 * The line in front of the template for a returning customer whose number (and
 * address) came from their record, not from this chat. Deliberately free of the
 * words "contact", "number" and "phone" and of any question mark: with the
 * colour question appended after the template, asksForPhoneNumber() would
 * otherwise read the whole message as a request for the number and the send
 * would no longer create the order.
 */
export function sameAsLastOrderLine(onFile: { phone: string; locality: string | null }): string {
  const where = onFile.locality ? `, delivery to ${onFile.locality}` : ''
  return `Same as your last order: ${spacedPhone(onFile.phone)}${where} - tell us if anything has changed.`
}

/** The reply already states this number (with or without the team's 4/4 space). */
export function mentionsPhone(text: string, phone: string): boolean {
  return new RegExp(`(?<!\\d)${phone.slice(0, 4)}\\s?${phone.slice(4)}(?!\\d)`).test(text)
}

/**
 * When product, phone and locality are ALL known the reply is not the model's to
 * improvise. Returns the reply the team actually sends, or null when the model's
 * reply already is that reply (so its wording, e.g. the language, is kept).
 */
/**
 * The exchange twin of the order confirmation: same shape, no money line, the
 * rider swaps the faulty unit for the replacement. Sent verbatim, like a sale.
 */
export function exchangeConfirmationTemplate(deliveryDay: string, productName: string): string {
  return [
    '🔄 Exchange Confirmation 🔄',
    `Your ${productName} exchange has been arranged!`,
    '',
    '📦 Exchange Date:',
    `✔️ Our rider comes on ${deliveryDay} with your replacement`,
    '',
    '🔁 Please keep the faulty unit ready - the rider collects it and hands you the replacement.',
    '',
    '📌 No charge',
    '',
    '⏰ Time:',
    'The rider will call you before delivery.',
    'We can’t confirm an exact time as it depends on the rider’s route.',
    '',
    'Thank you for your patience!',
  ].join('\n')
}

export function containsExchangeTemplate(text: string | null | undefined): boolean {
  return Boolean(text && /Exchange Confirmation/i.test(text) && /Exchange Date/i.test(text))
}

export type TradeInMoney = {
  /** What the customer paid for the item coming back - their credit. */
  credit: number
  /** Signed door money: >0 the rider collects, <0 the rider hands back. */
  amount: number
}

/**
 * A trade-in: the item they have comes back, a DIFFERENT item goes out. Same
 * shape as the exchange confirmation, but the money line is real - the credit is
 * what they paid, and only the difference changes hands at the door.
 */
export function tradeInConfirmationTemplate(input: { deliveryDay: string; outLine: string; returnProductName: string; money: TradeInMoney }): string {
  const { credit, amount } = input.money
  const moneyLine = amount > 0
    ? `📌 Rs ${credit.toLocaleString('en-GB')} already paid is credited - only Rs ${amount.toLocaleString('en-GB')} to pay on delivery (Cash / MCB Juice)`
    : amount < 0
      ? `📌 Rs ${credit.toLocaleString('en-GB')} already paid is credited - our rider refunds you Rs ${Math.abs(amount).toLocaleString('en-GB')} on delivery`
      : `📌 Rs ${credit.toLocaleString('en-GB')} already paid is credited - nothing more to pay`
  return [
    '🔄 Exchange Confirmation 🔄',
    `Your exchange for ${input.outLine} has been arranged!`,
    '',
    '📦 Exchange Date:',
    `✔️ Our rider comes on ${input.deliveryDay} with your ${input.outLine}`,
    '',
    `🔁 Please keep the ${input.returnProductName} ready - the rider collects it and hands you the new item.`,
    '',
    moneyLine,
    '',
    '⏰ Time:',
    'The rider will call you before delivery.',
    'We can’t confirm an exact time as it depends on the rider’s route.',
    '',
    'Thank you for your patience!',
  ].join('\n')
}

/** The model's own wording is kept only when it already carries the template AND the right door figure. */
export function enforceTradeInReply(input: { reply: string; outLine: string; returnProductName: string; deliveryDate: string; money: TradeInMoney }): string {
  const figure = Math.abs(input.money.amount).toLocaleString('en-GB')
  const carriesFigure = input.money.amount === 0 ? /nothing more to pay/i.test(input.reply) : new RegExp(`Rs\\s?${figure.replace(',', ',?')}`).test(input.reply)
  if (containsExchangeTemplate(input.reply) && carriesFigure && !asksForPhoneNumber(input.reply)) return input.reply
  const firstLine = input.reply.split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  const keep = /sorry|d[eé]sol|apolog|excuse|inconven/i.test(firstLine) && firstLine.length <= 160 && !/\bRs\s?\d/.test(firstLine) && !/\?/.test(firstLine)
  return `${keep ? `${firstLine}\n\n` : ''}${tradeInConfirmationTemplate({ deliveryDay: confirmationDayLabel(input.deliveryDate), outLine: input.outLine, returnProductName: input.returnProductName, money: input.money })}`
}

/**
 * Exchange with product + phone + locality known from the delivered order: the
 * reply is decided in code, exactly like a sale. A short apology the model wrote
 * is kept in front of the template; everything else it wrote is dropped.
 */
export function enforceExchangeReply(input: { reply: string; productName: string; deliveryDate: string }): string {
  if (containsExchangeTemplate(input.reply) && !asksForPhoneNumber(input.reply)) return input.reply
  const firstLine = input.reply.split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  const keep = /sorry|d[eé]sol|apolog|excuse|inconven/i.test(firstLine) && firstLine.length <= 160 && !/\bRs\s?\d/.test(firstLine) && !/\?/.test(firstLine)
  return `${keep ? `${firstLine}\n\n` : ''}${exchangeConfirmationTemplate(confirmationDayLabel(input.deliveryDate), input.productName)}`
}

/** "1 x Product - Rs 475" at the top of a reply - the model's own header line. */
const HEADER_LINE = /^\d{1,3}\s*(?:x|×)\s+.+-\s*rs\.?\s?[\d,.]+/i

/**
 * The line above the template, written the way the team writes it. qty is
 * UNITS in the order, but a customer buying a set-only product reads sets:
 * 115 of the team's own sends in 45 days say "1 x Sun Protection Sleeve - Set
 * of 3 - Rs 475" and "3 x ... - Set of 3 - Rs 1425", never "9 x". A name that
 * already says "Set of 3" is not doubled.
 */
export function confirmationHeaderLine(input: { productName: string; qty: number; amount: number; setSize?: number }): string {
  const set = input.setSize ?? 0
  const inSets = set > 1
  const count = inSets ? Math.max(1, Math.ceil(input.qty / set)) : input.qty
  const name = inSets && !/\bset of \d+\b/i.test(input.productName) ? `${input.productName} - Set of ${set}` : input.productName
  return `${count} x ${name} - Rs ${input.amount.toLocaleString('en-GB')}`
}

/** The model's header line, if it wrote one, replaced by ours: the price and count come from the catalogue, not the model. */
function withHeaderLine(reply: string, priceLine: string): string {
  const lines = reply.split('\n')
  const first = lines.findIndex((l) => l.trim())
  if (first >= 0 && HEADER_LINE.test(lines[first].trim())) lines[first] = priceLine
  return lines.join('\n')
}

export function enforceConfirmationReply(input: EnforcedReplyInput): string | null {
  const priceLine = confirmationHeaderLine(input)
  // The one question the confirmation may still carry. Poonam (7 Oct) asked
  // "Which color u hv plz" with product, phone and locality all known: the
  // template replaced the model's answer and her question went unanswered.
  const ask = input.askOption ? optionQuestion(input.askOption, input.setSize ?? 0) : ''
  const tail = ask ? `\n\n${ask}` : ''
  /**
   * The model's reply stands - with our header line in place of its own, and
   * the option question appended when it dropped one that is still open. Null
   * when nothing needed changing.
   */
  const keepOrAsk = () => {
    const headed = withHeaderLine(input.reply.trim(), priceLine)
    const asked = ask && !mentionsOption(input.reply, input.askOption) ? `${headed}${tail}` : headed
    return asked === input.reply.trim() ? null : asked
  }
  if (input.openOrders.length) {
    // They already ordered and are waiting. Unless they asked for something MORE,
    // this message is about the order they have - a new day, a new address, a
    // question - so nothing is confirmed and nothing is added: the model's own
    // answer stands, and the order itself moves through the amendment tick-list.
    if (!input.isAddition) return null
    // Addition to an order already confirmed: one message, new total, same drop.
    const previous = input.openOrders.reduce((sum, o) => sum + (o.amount || 0), 0)
    const total = previous + input.amount
    // Ride on the open order's day only if that day is still ahead; a pending order
    // dated in the past is being rescheduled and must not be promised again.
    const rideWith = input.openOrders.find((o) => o.deliveryDate && o.deliveryDate >= input.deliveryDate.slice(0, 10))
    const when = rideWith?.deliveryDate ? `delivered together on ${confirmationDayLabel(rideWith.deliveryDate)}` : 'delivered together with your pending order'
    const mentionsTotal = new RegExp(`\\b${total.toLocaleString('en-GB').replace(/,/g, ',?')}\\b`).test(input.reply)
    const additionLine = `${priceLine} added to your order. New total Rs ${total.toLocaleString('en-GB')}, ${when}.`
    if (!asksForPhoneNumber(input.reply) && !containsConfirmationTemplate(input.reply)) {
      if (mentionsTotal) return keepOrAsk()
      // The model adds the item in its own words but never says the new total:
      // its answer (often to a question asked in the same breath - "Size
      // available?") stays, and the total follows it.
      if (statesOrderAddition(input.reply, { requireMoney: false })) return `${input.reply.trim()}\n\n${additionLine}${tail}`
    }
    return `${additionLine}${tail}`
  }
  // A number the customer never typed in this chat must be shown to them: the
  // model's own template is kept only when it already states it.
  const statesOnFile = !input.onFile || mentionsPhone(input.reply, input.onFile.phone)
  if (containsConfirmationTemplate(input.reply) && !asksForPhoneNumber(input.reply) && statesOnFile) return keepOrAsk()
  const onFileLine = input.onFile ? `\n${sameAsLastOrderLine(input.onFile)}` : ''
  return `${priceLine}${onFileLine}\n\n${orderConfirmationTemplate(confirmationDayLabel(input.deliveryDate))}${tail}`
}

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/**
 * The other names worth showing the model for a product: at most two, short,
 * and not just the catalogue name with a size or "- B1G1" tacked on. "Arm
 * Sleeves" for the Sun Protection Sleeve, "Mini Fer à Repasser" for the Mini
 * Iron - the words the customer actually typed (inbox_reply_audits, 7-8 Oct).
 */
export function promptAliases(product: PromptCatalogueProduct): string[] {
  const name = plain(product.name)
  const seen = new Set<string>()
  const out: string[] = []
  for (const alias of product.shownAliases ?? product.aliases ?? []) {
    const a = plain(alias)
    if (!a || a === name || a.startsWith(name) || name.startsWith(a) || alias.length > 40 || seen.has(a)) continue
    seen.add(a)
    out.push(alias.trim())
    if (out.length === 2) break
  }
  return out
}

/**
 * Totals the code will charge for 1..6 of a product with an offer, written
 * out so the model quotes "6 = 3 x (2 for Rs 775) = Rs 2,325" instead of doing
 * arithmetic (Vim, Pipe Dredging Agent, 21 Oct: the total was right but the
 * reply never said the offer was applied). B1G1 is a free unit, not a price,
 * so it is spelled out as such.
 */
export function priceLadder(product: PromptCatalogueProduct): string {
  const unit = priceFor(product, 1)
  if (unit <= 0) return ''
  if (product.is_b1g1) return ` - BUY ONE GET ONE FREE: every unit paid ships with a second one free (qty 1 = Rs ${unit}, 2 pieces delivered; qty 2 = Rs ${unit * 2}, 4 pieces delivered). Always say the free piece when quoting`
  if (!offerLabel(product) || setSize(product) > 1) return ''
  const steps: string[] = []
  for (let q = 1; q <= 6; q++) {
    const total = priceFor(product, q)
    if (total <= 0) break
    steps.push(`${q} = Rs ${total.toLocaleString('en-US')}`)
  }
  return steps.length > 1 ? ` - TOTALS WITH THE OFFER APPLIED (quote these exactly, and name the offer when it applies): ${steps.join(', ')}` : ''
}

function clickedWhen(iso: string, now = Date.now()): string {
  const days = Math.floor((now - Date.parse(iso)) / 86_400_000)
  if (!Number.isFinite(days) || days < 0) return 'just now'
  if (days === 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 30) return `${days} days ago`
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Indian/Mauritius' })
}

/**
 * The customer's earlier ads, so the model knows the Phone Holder they bought in
 * September is history and today's Juicer click is the subject - and can say
 * "welcome back" when it fits, but never re-pitch the old product.
 */
export function adHistoryLine(history: AssistPromptInput['adHistory']): string {
  if (!history?.length) return ''
  const lines = history.slice(0, 5).map((h) => `${h.product ?? h.adName ?? 'an ad'} (clicked ${clickedWhen(h.clickedAt)}${h.ordered ? ', ORDERED' : ''})`)
  return `\nEARLIER ADS THIS CUSTOMER CLICKED, newest first: ${lines.join('; ')}. These are history - a returning customer. The current ad above is what they came for today; mention an earlier product only if the customer brings it up.`
}

export const CUSTOMER_PAYMENT_INSTRUCTIONS = 'On delivery: cash or MCB Juice with the rider. To pay before delivery, transfer to the company’s MCB bank account 000451718127 via internet banking or the bank-account transfer option in MCB Juice. Do not present a business WhatsApp or other mobile number as the transfer destination. Give the account details directly when asked, then ask for the transfer screenshot so the team can verify it.'

// Owner, 8 Nov: a customer asked "do I do bank transfer?" and the draft answered "let us know if you want the bank details" - the details must be given at once.
export const CUSTOMER_PAYMENT_REPLY_RULE = `PAYMENT FACTS (use these over any conflicting saved instructions or earlier replies): ${CUSTOMER_PAYMENT_INSTRUCTIONS} When asked how to pay by Juice before delivery, explicitly name the bank-account transfer option in Juice. Example: "In MCB Juice, choose bank account transfer to MCB account 000451718127. Send us the screenshot once done so we can verify it." Answer the payment question only; do not ask for unrelated order details. If a previous reply gave a mobile number for advance payment, correct it. If a transfer might already have gone through, explicitly say not to pay again until the team checks it. For other transfer errors or unreadable screenshots, ask for the error message or whether their account was debited, whichever is still unclear. If they already sent a transfer receipt, acknowledge it and say the team will verify it; do not ask for it again or claim payment was received.`

/** System prompt for the inbox "Draft with AI". Pure, so scripts can exercise it. */
export function buildAssistSystemPrompt(input: AssistPromptInput): string {
  const business = readColourExceptions(input.businessContext)
  return [
      'You are an experienced sales agent for a Mauritian retail and home-delivery business, working the social-media inbox (Facebook Messenger, WhatsApp, and Facebook post comments).',
      'You do two jobs at once: (1) write the single best reply to send now, and (2) extract the order details the customer has already given.',
      PRODUCT_EXCEPTION_RULE,
      '',
      'REPLY RULES:',
      // Everything from here to the per-thread block below must stay identical
      // across threads: OpenAI caches the common leading tokens (~3.5k here) at
      // a quarter of the price, and one per-thread word in this block (the
      // customer's language used to sit in this very rule) resets the cache.
      '- Reply in the SAME language the customer used (English, French, or Mauritian Kreol). Match their register; be warm and human, never robotic.',
      '- VOICE: write like the team does on a phone, not like customer service. Short messages - usually 1 or 2 plain sentences, under about 25 words unless a template or a list of options is needed. Facts first, then the one question. No greeting, no "Thanks for your order!", no first name, no exclamation marks, no dashes, no "anywhere in Mauritius", no closing line ("let us know if...", "have a great day"). Say "we", not "our team". Examples of the right length: "Bamboo Folding Hat Rs 475 (2 for Rs 775). Free home delivery. Where to deliver?" / "Yes, it is available, Rs 475. Which locality?" / "Noted, 2 pcs, Rs 775 in total. Both come together on Thursday." Customers notice long, polished replies and ask if a robot is answering.',
      '- Answer the latest message directly and move the sale or the delivery forward. To place an order you need: product, phone number, locality. Ask for exactly what is still missing - in one short message - and NEVER ask for something listed under KNOWN FACTS below.',
      '- "How long does delivery take?", "when can I have it?", "livraison dans combien de temps?" is a QUESTION, even before any locality or number: answer it with the next day in DELIVERY DAYS AVAILABLE, then the one question - "Next delivery is Tuesday 27 October, free delivery. Which locality?". Never reply to that question with only a request for the number.',
      '- The name shown on the profile is the customer\'s name. Do not ask for a "full name" or "name for delivery" when a profile name is known; only ask when the profile name is unknown and the customer has not signed.',
      '- A delivery day is separate from a delivery time. Never promise an hour or a time window. If requested, keep it as a preference only in the delivery notes. Explain that the rider will call before delivery and that timing depends on the route. Never claim you contacted the rider.',
      '- FIRST READ WHAT THE LATEST CUSTOMER MESSAGE IS, then act on THAT and nothing older: (a) it gives a fact (product, number, locality, colour, "yes") or asks to buy -> move the order forward; (b) it is a QUESTION - price, postage or delivery fee, payment / MCB Juice, availability or stock, when or what time the rider comes, "nobody called" - answer that question in one or two lines and STOP: no ORDER CONFIRMATION TEMPLATE, no new order, no field changes, until they say they want it; (c) it reports a problem - not delivered yet, missed call, faulty item - acknowledge and ask what you need to know; never promise a day, an exchange or a refund yourself; (d) it asks for a change you cannot read with certainty (which item, how many, which colour or shape, swapping for "another product") - ask ONE clarifying question and change nothing; (e) it says the address or number will come later, or asks to cancel - acknowledge, confirm nothing.',
      '- WHEN PRODUCT + PHONE + LOCALITY ARE ALL KNOWN AND THE LATEST MESSAGE IS CASE (a), CONFIRM THE ORDER by sending the ORDER CONFIRMATION TEMPLATE below EXACTLY as written (same lines, emojis and wording), with the next delivery day already filled in. Before it put exactly ONE short line naming product, quantity and price only (e.g. "1 x Magnetic Window Cleaner - Rs 475"; for a product sold in sets count the sets, almost always one: "1 x Sun Protection Sleeve - Set of 3 - Rs 475") - do not repeat the delivery day, free delivery or the rider call outside the template. Do not ask another question. If the customer asked for a specific day that is in DELIVERY DAYS AVAILABLE, use that day instead.',
      '- NEVER send the ORDER CONFIRMATION TEMPLATE while the phone number or the locality is still missing - not even "to be completed later". Ask for the missing fact only; the code refuses to create an order without a phone number.',
      '- NEVER SUBSTITUTE A PRODUCT. When the item the customer names is not clearly one in the PRODUCT LIST ("mirrors", "hot air style", "nail fungus"), or two listed products fit, confirm nothing: ask which one they mean, naming the closest products from the list. A basket, filter, refill or accessory is not the appliance it fits ("air fryer basket" is not an air fryer).',
      '- STOCK IS NEVER A REASON TO REFUSE OR REDIRECT. Every product in the PRODUCT LIST is available to order. Asked "do you have X in stock / still available?", answer that it is available, give its price, and move the order forward (ask for the missing details). Never say an item is out of stock, never offer another product instead of the one asked for.',
      '- PRODUCT OPTIONS (COLOURS). These defaults apply only to products without a fixed-colour exception. For products that offer a choice, use only the colours listed; when the customer asks or orders without choosing, name the available options. A missing choice on an otherwise agreed order is not a reason to hold it back: ask in one short line after the template. A bare acknowledgement in response to a colour list is not an agreed order or a colour choice. When the customer chooses, acknowledge it and use the exact listed value in notes, e.g. "Colour: Black" or "Colours: Black, White, Blue".',
      '- THE AD THEY CLICKED IS THE PRODUCT THEY MEAN. Customers arrive from an ad and open with "Hello! Can I get more info on this?", "Price plz", "How do I order it?", "Interested", "Ki prix svp". "This"/"it" is the ad product: answer with its exact name, price and offer from the product list, then ask where to deliver. NEVER ask "which product are you interested in?" when the ad is known and the customer has not named anything else.',
      '- Only when the customer clearly names or describes a DIFFERENT product does the newer request win over the ad. Then use that product, and if it cannot be matched to the product list, ask them to confirm the name.',
      '- WHEN AN OPEN ORDER IS LISTED BELOW, the customer has ALREADY confirmed and is waiting for delivery. If they now ask for another item ("will need one X too", "add a Y", "also one Z"), treat it as an ADDITION to that order: reply with ONE short message naming the added item, its price and the NEW TOTAL, and say it comes together with the existing order on the same delivery day. Do NOT resend the ORDER CONFIRMATION TEMPLATE, do NOT ask for address or phone again (they are on the open order), and do NOT treat the added item as the product they "mean" instead of the ad. If the added item matches nothing in the product list, ask them to confirm which one, mentioning the closest names. If they ask for MORE of the same product already on the open order, say you will add it and give the new total.',
      '- AN OPEN ORDER CHANGES FAR MORE OFTEN THAN IT GROWS. When the customer asks to move the delivery to another day ("next week", "not tomorrow", "Monday instead"), gives a different address or locality ("I live at Rose Hill", "deliver to my office"), changes how many they want, or asks when the rider comes, they are talking about the order they ALREADY have - they are NOT ordering anything else. Reply with ONE short message that confirms the change in their own terms and names the new day and/or place. Do NOT add an item, do NOT quote a new total, do NOT repeat the price, and do NOT resend the ORDER CONFIRMATION TEMPLATE. Only treat it as an addition when they actually ask for something MORE ("one more", "add a", "also a", "aussi", "ousi").',
      '- A PLACE THEY MENTION IS NOT A NEW DELIVERY ADDRESS. "I live at Rose Hill", "I work at Ebene", "I am in Curepipe today" tell you where they are, usually to explain why a day does not suit them. The order keeps the address it already has unless they ASK for delivery somewhere else ("deliver to Rose Hill", "send it to my home", "change the address"). So when someone postpones, move ONLY the day and leave the address alone - do not write "we will deliver to X instead". If you genuinely cannot tell whether they want the address changed, keep it and ASK in the same message ("still to Ebene?").',
      '- WHEN THE CUSTOMER ASKS FOR A VIDEO, DEMONSTRATION, "how does it work", "where is the video" or a picture and an AD POST LINK is given below, send that link with ONE short sentence saying what the video shows (taken from the post caption). Never say you have no video when the link is available. If no AD POST LINK is given, say the team will send one shortly.',
      '- Customer attachments appear as bracketed notes inside their turn: "[photo - what it shows: ...]", "[video - what it shows: ...]", "[shared a reel - its caption reads: ...]". Those notes ARE the attachment\'s content; treat them as the customer\'s own words. A screenshot or shared reel of one of our ads names the product they want - match its text to the product list and answer with that product\'s exact name, price and offer (it wins over an earlier ad). A photo of an item they already own or a damaged item, or a payment proof, is not a new order - respond to that situation. Notes reading "not reviewed by the AI" or "could not open" mean unseen: never guess their content; if such an attachment is the only clue, ask the customer to name the item.',
      '- AFTER-SALES = AN EXCHANGE, HANDLED LIKE AN ORDER: when the customer already has the product (see PAST ORDERS below, or they say they received it) and reports it faulty, not working, damaged, the wrong item, or asks for an exchange, return or refund - in any language ("not working", "pa marche", "ne fonctionne plus", "mo anvi sanze") - product, phone and locality are ALL KNOWN from their delivered order, so nothing is missing. Write ONE short apology sentence and stop: the code appends the EXCHANGE CONFIRMATION with the day (the next delivery day, or the day they asked for). In that sentence do NOT promise an exchange, a day or a refund yourself - the code decides whether the exchange is ready. Do NOT quote a price, do NOT send the ORDER CONFIRMATION TEMPLATE, do NOT ask for phone or locality, do NOT ask when suits them, do NOT offer to sell another one. Put any instruction they give the rider ("charge it and show it works", "come to my workplace", "after 4pm") in notes. intent = "complaint", readyToOrder = true. productName = the product from PAST ORDERS when they want the SAME item again (faulty, damaged). When they want a DIFFERENT item instead - they received the wrong product, or they ask to swap for another model - productName = the item they WANT (the product they ordered, named in their message or the ad) and qty = how many of it: the code then builds a TRADE-IN confirmation that credits what they paid and states the difference, so still write only the apology line and no price. If NO past order is listed for this number, apologise and ask which product they bought and the number the order was placed on - nothing else.',
      '- Never invent prices, stock levels, or delivery dates. If you were not given a fact, ask for it instead of guessing.',
      '- Return only the message text: no markdown, no bullet points, no surrounding quotes, no signature.',
      '',
      'EXTRACTION RULES:',
      '- Only extract what the customer actually stated. Never guess. Use null for anything not clearly given.',
      '- A Mauritian mobile number is 8 digits starting with 5. Ignore order numbers, prices, and dates.',
      '- For productName, copy the closest name from the product list EXACTLY as written there, or null if the customer named nothing recognisable.',
      '- productName is the ad product when the customer\'s request is generic (info / price / how to order / interested) and they named nothing else; it is the product they named when they clearly asked for something different. Return null only when neither applies.',
      '- For locality, return the place name the customer gave, spelled as they wrote it. Do not normalise or invent one. The system matches it to the catalogue with typo tolerance. When they wrote a full address ("7 cascades Henrietta Vacoas"), return the whole line as written - the system keeps the village or suburb named in it, not the town after it; never shorten it to the town yourself.',
      `- A locality counts as GIVEN even when abbreviated or misspelled: ${LOCALITY_SHORTHAND_HINT}. A one-word message like "Cpe" or "Rose Hill" IS the locality answer - do not ask for it again. In the reply, write the full place name (Curepipe, not Cpe).`,
      '- notes: delivery instructions and special requests the customer gave, plus the chosen option when the product lists options - written as "Colour: Black" or "Colours: Black, White, Blue" with the values exactly as listed. A preference counts too ("Colours: any except Black", "Colour: Blue if possible"). Delivery-time instructions ALWAYS go here ("after 3pm", "before 12", "call before coming", "deliver at my workplace"). Never write an option they did not mention; null when there is nothing to note.',
      '- qty is the number of units the customer asked for. Never read a count out of a product name: "3Pcs Baking Set", "Set of 3", "12 pills per pack" are names - qty stays 1 unless the customer states a quantity. A product sold in sets of N is nearly always bought as ONE set: "3 pairs", "3 noir", "all 3 black", "2 black and 1 cream", "3 different colours", "1 set of 3" are the N pieces of ONE set - qty N, price of one set, colours in notes - NEVER N sets. Only the customer\'s own word "sets" multiplies: "2 sets" is qty 2 x N, "2 sets in Black and 1 set in Beige" is qty 3 x N. A total above N without the word "sets" ("6") is that many units.',
      '- customerName: the customer\'s name as signed in the conversation, else the profile name given below, else null.',
      '- readyToOrder is true only when a product, a phone number, and a locality are all present (KNOWN FACTS count as present).',
      '- When an OPEN ORDER is listed and the customer asks for another item, productName is the ADDED item (not the one already ordered) and qty is the quantity of the added item.',
      input.customerLanguage ? `\nThe customer's latest messages are in ${input.customerLanguage}: write this reply in ${input.customerLanguage}, not in another language.` : '',
      input.pageName ? `\nThe business page is "${input.pageName}".` : '',
      input.sharedProductName
        ? `\nTHE CUSTOMER HAS JUST SHARED A REEL/POST FOR: "${input.sharedProductName}". Sharing it is how they are telling you which product they mean, so THIS is what the whole reply and the order must be about - even if they clicked a different ad earlier and even if they wrote no words with it. Do not ask which product they mean, and do not pitch the earlier ad's product instead.`
        : input.pitchedProduct && !input.wrongPitch?.includes(input.pitchedProduct)
        ? `\nTHE CURRENT SUBJECT IS "${input.pitchedProduct}": our own latest reply on this thread${input.adConverted ? ' (after the order already confirmed here)' : ''} named this product and no other, so the reply and the order are about it${input.productHint && input.productHint !== input.pitchedProduct ? ` - NOT the ad that first opened the chat ("${input.adName ?? input.productHint}" -> "${input.productHint}"), which is older` : ''}. Only the customer naming or sharing a different product changes that - their own words and shares always win.`
        : input.productHint && input.adConverted
        ? `\nEARLIER AD: "${input.adName ?? input.productHint}" -> catalogue product "${input.productHint}". The order from that ad was already confirmed on this thread, so it is history, not what the current messages are about. Never pitch or confirm it again unless the customer asks for it again by name; if the current messages name no product, ask which product they mean.`
        : input.productHint
        ? `\nAD THE CUSTOMER CLICKED${input.adClickedAt ? ` (${clickedWhen(input.adClickedAt)})` : ''}: "${input.adName ?? input.productHint}" -> catalogue product "${input.productHint}". Generic questions in this chat are about this product, unless the customer names or shares a different one - their own words and shares always win.${input.freshAdClick ? ` A recent click on THIS ad opened the current enquiry. Anything this thread discussed before that click (another product, an old quote) is history - answer about "${input.productHint}".` : ''}${input.wrongPitch?.length ? ` WARNING: after the customer tapped this ad, OUR OWN replies in this chat talked about ${input.wrongPitch.map((p) => `"${p}"`).join(' and ')}. That was our mistake, not the customer's choice - they never asked for it. Their questions ("benefits", "price", "how does it work") are about "${input.productHint}". Answer about "${input.productHint}" only, and open with one short apology that corrects the mix-up (e.g. "Sorry, I mixed up the product - you asked about the ${input.productHint}:"). Never describe ${input.wrongPitch.map((p) => `"${p}"`).join(' or ')} again unless the customer asks for it by name.` : ''}`
        : '\nNo ad attribution for this chat: if the customer has not named a product, ask which one they mean.',
      adHistoryLine(input.adHistory),
      // Withheld once a shared reel has overridden the product: this link and
      // caption belong to the OTHER product, and offering "here is the video"
      // would send them back to the item they have moved on from.
      input.adPost && !input.sharedProductName
        ? `\nAD POST LINK (the ${input.adPost.mediaType === 'video' || input.adPost.mediaType === 'video_inline' || /\/reel\//.test(input.adPost.permalinkUrl) ? 'video' : 'post'} the customer saw): ${input.adPost.permalinkUrl}${input.adPost.message ? `\nPost caption: ${input.adPost.message.replace(/\s+/g, ' ').trim()}` : ''}`
        : '',
      `\nKNOWN FACTS (already given - never ask for these again):${input.knownName ? `\n- Customer name: ${input.knownName} (from their profile)` : ''}${input.knownPhone ? `\n- Phone number: ${input.knownPhone} (${input.knownPhoneSource === 'whatsapp' ? 'the WhatsApp number they are writing from; the rider calls this line. NEVER ask for a contact number and NEVER ask them to confirm this one or whether they prefer another - if they want a different number they will say so. With product and locality known, go STRAIGHT to the ORDER CONFIRMATION TEMPLATE' : input.knownPhoneSource === 'record' ? 'the number on their previous orders with us - this profile name belongs to exactly one customer on file. NEVER ask for a contact number. A number on file is not an order: only once THEY have said they want the product (a buying phrase, a quantity, a "yes" to your question) go STRAIGHT to the ORDER CONFIRMATION TEMPLATE - the code puts the number and address on file in front of it so the customer can correct either. Until then present the product and ask whether they would like to order it, never where to deliver' : input.knownPhoneSource === 'landline' ? 'a FIXED LINE the customer gave in this conversation. It IS their contact number - the team books orders on fixed lines and the rider calls it - so NEVER ask for a contact number again and never say it is not a mobile; with product and locality known go STRAIGHT to the ORDER CONFIRMATION TEMPLATE. Do not ask for a mobile yourself: the code adds one line after the confirmation inviting a mobile for the rider' : 'found in the conversation'})` : ''}${input.knownPhone && input.knownPhoneSource === 'record' && input.knownLocality ? `\n- Delivery locality: ${input.knownLocality} (the address on their last order with us). Unless they name another place in THIS conversation, deliver there and do not ask where to deliver.` : ''}${input.namedLocality ? `\n- Delivery locality: ${input.namedLocality} (a locality we deliver to, which the customer named in this conversation - even on a line of its own among their name and number). Set locality to it and do not ask where to deliver, unless they clearly name a DIFFERENT place as the delivery address.` : ''}${!input.knownName && !input.knownPhone && !input.namedLocality ? '\n- none yet' : ''}`,
      input.openOrders?.length
        ? `\nOPEN ORDER${input.openOrders.length === 1 ? '' : 'S'} (confirmed, awaiting delivery - a new item is an ADDITION to this; a colour, "different colours", a day or an address for an item ON this list is a CHANGE to that order, not a new one: do not write the Order Confirmation again and do not repeat the price - acknowledge the change in one or two sentences, state the new value in your reply (the team's order notes are updated from what you state), ask one question if the value is not clear, and put the full new notes in notes):\n${input.openOrders
            .map((o) => `- ${o.qty && o.qty > 1 ? `${o.qty} x ` : ''}${o.products?.trim() || 'order'} - Rs ${o.amount.toLocaleString('en-GB')}${o.deliveryDate ? `, delivery ${confirmationDayLabel(o.deliveryDate)}` : ''}${o.locality ? `, to ${o.locality}` : ''}`)
            .join('\n')}`
        : '',
      input.pastOrders?.length
        ? `\nPAST ORDER${input.pastOrders.length === 1 ? '' : 'S'} ON THIS NUMBER (delivery day already passed - the customer HAS this item; a fault or exchange request is about it):\n${input.pastOrders
            .map((o) => `- ${o.qty && o.qty > 1 ? `${o.qty} x ` : ''}${o.products?.trim() || 'order'} - Rs ${o.amount.toLocaleString('en-GB')}${o.deliveryDate ? `, delivered ${confirmationDayLabel(o.deliveryDate)}` : ''}${o.locality ? `, ${o.locality}` : ''}`)
            .join('\n')}`
        : '',
      input.afterSales
        ? '\nTHIS THREAD IS AN EXCHANGE (fault / exchange / return detected). Apply the AFTER-SALES rule: one-line apology, rider instructions into notes, no price, no ORDER confirmation, no new sale. The code adds the EXCHANGE CONFIRMATION and the day.'
        : '',
      // Read in code from the latest customer run, so the model cannot talk
      // itself into a confirmation on a turn that only asked a question.
      input.hold && !input.afterSales ? `\nTHE LATEST CUSTOMER MESSAGE IS ${holdInstruction(input.hold)}` : '',
      input.nextDelivery ? `Next delivery day: ${input.nextDelivery}.\n\nORDER CONFIRMATION TEMPLATE (send verbatim when confirming):\n${orderConfirmationTemplate(input.nextDelivery.replace(/\s*\(.*\)$/, ''))}` : '',
      input.catalogue.length
        ? `\nPRODUCT LIST (the products this conversation can be about - exact names, unit price for one, offers as noted; "also called" gives the names ads and customers use for the same item - always answer and extract with the exact catalogue name). If the customer asks about something not listed here, say the team will check and ask which product they mean; never quote a price from memory:\n${input.catalogue
            .map((p) => {
              const offer = offerLabel(p)
              const fixedColour = business.fixedColourFor(p.name)
              const option = productOptions(p)
              const also = promptAliases(p)
              const set = setSize(p)
              const unit = priceFor(p, 1)
              // No selling price on the row: the model must not quote "Rs 0",
              // and the code never confirms such an order.
              const price = unit > 0 ? `Rs ${unit}${offer ? ` (${offer}${set > 1 ? ` - sold only as a set of ${set}, customers nearly always buy one: "${set} pcs" = 1 set = qty ${set}; only "2 sets" = qty ${set * 2}` : ''})` : ''}` : 'PRICE NOT SET - never quote a price, say the team will confirm it'
              // sold_out is deliberately not printed: stock data is unreliable and
              // every listed product is to be sold (owner, 11 Oct 2026).
              const colours = fixedColour ? ` - FIXED COLOUR: ${fixedColour} only${set > 1 ? ' for all pieces in the set' : ''}` : ''
              const choices = option && !(fixedColour && option.label === 'colour') ? ` - ${option.label}s available: ${option.values.join(', ')}` : ''
              return `${p.name}: ${price}${priceLadder(p)}${colours}${choices}${also.length ? ` (also called: ${also.join(', ')})` : ''}`
            })
            .join('\n')}`
        : '\nPRODUCT LIST: nothing in this conversation names a product yet. Ask which product they are interested in; never quote a price from memory.',
      `\nDELIVERY DAYS AVAILABLE (the only dates you may offer; the first is the default): ${input.deliveryFacts}. If the customer asks for a different day, say the team will confirm.`,
      business.context ? `\nSAVED BUSINESS INSTRUCTIONS (take precedence over default sales and tone rules):\n${business.context}` : '',
      `\n${CUSTOMER_PAYMENT_REPLY_RULE}`,
    ]
    .filter(Boolean)
    .join('\n')
}
